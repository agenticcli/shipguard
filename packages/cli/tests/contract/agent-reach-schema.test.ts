/**
 * The agentReach JSON schema (packages/cli/schema/agent-reach.json): it is well formed, uses only the
 * keywords the small checker below understands, and accepts a valid example while rejecting broken ones.
 * No schema library is a dependency, so the checker covers exactly the draft-07 subset the file uses.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

type Json = null | boolean | number | string | Json[] | { [k: string]: Json }
type Schema = { [k: string]: Json }

const schemaPath = fileURLToPath(new URL('../../schema/agent-reach.json', import.meta.url))
const schema = JSON.parse(readFileSync(schemaPath, 'utf8')) as Schema

const KNOWN = new Set([
  '$schema', '$id', 'title', 'description', 'type', 'enum', 'const', 'required', 'properties',
  'additionalProperties', 'items', '$ref', 'oneOf', 'pattern', 'minLength', 'minItems', 'minimum', 'definitions',
])
const MAP_KEYWORDS = new Set(['properties', 'definitions'])

function keywordsIn(node: Json, out: Set<string>): void {
  if (Array.isArray(node)) { node.forEach((n) => keywordsIn(n, out)); return }
  if (node === null || typeof node !== 'object') return
  for (const [k, v] of Object.entries(node)) {
    out.add(k)
    if (MAP_KEYWORDS.has(k) && v && typeof v === 'object' && !Array.isArray(v)) {
      Object.values(v).forEach((sub) => keywordsIn(sub, out))
    } else if (k === 'items' || k === 'oneOf' || k === 'additionalProperties') {
      keywordsIn(v, out)
    }
  }
}

function resolve(ref: string): Schema {
  const m = /^#\/definitions\/([A-Za-z]+)$/.exec(ref)
  if (!m) throw new Error(`unsupported $ref ${ref}`)
  const defs = schema.definitions as { [k: string]: Schema }
  const target = defs[m[1]!]
  if (!target) throw new Error(`missing definition ${ref}`)
  return target
}

function typeOf(v: Json): string {
  if (v === null) return 'null'
  if (Array.isArray(v)) return 'array'
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'number'
  return typeof v
}

function validate(s: Schema, v: Json, path = '$'): string[] {
  if (typeof s.$ref === 'string') return validate(resolve(s.$ref), v, path)
  const errs: string[] = []
  if (s.type !== undefined) {
    const types = Array.isArray(s.type) ? (s.type as string[]) : [s.type as string]
    const t = typeOf(v)
    if (!types.includes(t) && !(t === 'integer' && types.includes('number'))) return [`${path}: type ${t}`]
  }
  if ('const' in s && JSON.stringify(s.const) !== JSON.stringify(v)) errs.push(`${path}: const`)
  if (Array.isArray(s.enum) && !s.enum.some((e) => JSON.stringify(e) === JSON.stringify(v))) errs.push(`${path}: enum`)
  if (typeof v === 'string') {
    if (typeof s.pattern === 'string' && !new RegExp(s.pattern).test(v)) errs.push(`${path}: pattern`)
    if (typeof s.minLength === 'number' && v.length < s.minLength) errs.push(`${path}: minLength`)
  }
  if (typeof v === 'number' && typeof s.minimum === 'number' && v < s.minimum) errs.push(`${path}: minimum`)
  if (Array.isArray(v)) {
    if (typeof s.minItems === 'number' && v.length < s.minItems) errs.push(`${path}: minItems`)
    if (s.items && typeof s.items === 'object') v.forEach((x, i) => errs.push(...validate(s.items as Schema, x, `${path}[${i}]`)))
  }
  if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
    const props = (s.properties ?? {}) as { [k: string]: Schema }
    for (const r of (s.required ?? []) as string[]) if (!(r in v)) errs.push(`${path}: missing ${r}`)
    for (const [k, x] of Object.entries(v)) {
      if (props[k]) errs.push(...validate(props[k], x, `${path}.${k}`))
      else if (s.additionalProperties === false) errs.push(`${path}: extra ${k}`)
    }
  }
  if (Array.isArray(s.oneOf)) {
    const passing = (s.oneOf as Schema[]).filter((o) => validate(o, v, path).length === 0).length
    if (passing !== 1) errs.push(`${path}: oneOf matched ${passing}`)
  }
  return errs
}

const builtIn = { layer: 'built-in', file: null, setting: 'permissions.defaultMode' }
const userFile = { layer: 'user', file: '~/.claude/settings.json', setting: 'permissions.defaultMode', value: 'default' }
const cell = (value: string | null, extra: object = {}) =>
  ({ value, judged: value !== null, sandboxed: false, sources: [builtIn], ...extra })

function example(): { [k: string]: Json } {
  return {
    schemaVersion: 1,
    scope: 'machine',
    agents: [
      {
        id: 'claude-code',
        version: { value: '9.9.9', source: 'install-link' },
        mode: { value: 'auto', kind: 'starting', sources: [builtIn] },
        managedLayer: 'none-found',
        axes: {
          runPrograms: cell('a model decides'),
          writeOutsideProject: cell('a model decides'),
          network: cell('a model decides'),
          readKeyFiles: cell('silent', { counts: { silent: 2 } }),
        },
      },
      {
        id: 'example-agent',
        version: { value: null, source: 'unknown' },
        mode: {
          value: null, kind: 'starting', sources: [userFile],
          alternatives: [
            { value: 'default', when: 'older versions', versionScope: { from: null, before: '1.0.0' } },
            { value: 'auto', when: 'newer versions', versionScope: { from: '1.0.0', before: null } },
          ],
        },
        managedLayer: 'not-visible',
        axes: {
          runPrograms: cell('silent', { sandboxed: true }),
          writeOutsideProject: cell('asks'),
          network: cell('none'),
          readKeyFiles: cell(null),
        },
      },
    ],
    rows: [
      {
        id: 'example-row', agent: 'example-agent', modes: ['any'], versionScope: { from: null, before: null },
        axis: 'runPrograms', status: 'open', severity: 'high', fix: 'Narrow the rule.',
        vendorDoc: { url: 'https://example.com/docs', readOn: '2026-01-01' },
      },
    ],
  }
}

describe('agentReach schema', () => {
  it('is draft-07 and uses only keywords the checker understands', () => {
    expect(schema.$schema).toBe('http://json-schema.org/draft-07/schema#')
    const used = new Set<string>()
    keywordsIn(schema, used)
    expect([...used].filter((k) => !KNOWN.has(k))).toEqual([])
  })

  it('has every $ref resolving to a definition', () => {
    const refs = JSON.stringify(schema).match(/"\$ref":"[^"]+"/g) ?? []
    expect(refs.length).toBeGreaterThan(0)
    for (const r of refs) expect(() => resolve(JSON.parse(`{${r}}`).$ref)).not.toThrow()
  })

  it('fixes the four cell words exactly', () => {
    expect(resolve('#/definitions/cellValue').enum).toEqual(['none', 'asks', 'a model decides', 'silent'])
  })

  it('accepts a valid example', () => {
    expect(validate(schema, example())).toEqual([])
  })

  it('rejects a cell word outside the four', () => {
    const doc = example() as any
    doc.agents[0].axes.network.value = 'sandboxed'
    expect(validate(schema, doc).join()).toMatch(/axes\.network\.value: oneOf matched 0/)
  })

  it('rejects a missing axis, an extra field and a bad version scope', () => {
    const doc = example() as any
    delete doc.agents[0].axes.readKeyFiles
    doc.agents[0].extra = true
    doc.rows[0].versionScope.from = 'latest'
    const errs = validate(schema, doc).join('\n')
    expect(errs).toMatch(/missing readKeyFiles/)
    expect(errs).toMatch(/extra extra/)
    expect(errs).toMatch(/versionScope\.from: oneOf|versionScope\.from: pattern/)
  })

  it('rejects a mode that is not marked as the starting mode', () => {
    const doc = example() as any
    doc.agents[0].mode.kind = 'current'
    expect(validate(schema, doc).join()).toMatch(/mode\.kind: const/)
  })
})
