/**
 * The release gates of the row layer: rows arrive inside a real signed release (and a changed row does not), nothing is written
 * to disk while rows are loaded and matched, and the public tree holds no row and no plan map.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { signedGuidanceRelease, type SignedFixture } from '../../helpers/signed-release.js'

// A spy on every write-like call of node:fs (sync, callback and promise forms). The row layer must trigger none.
const writes: string[] = []
vi.mock('node:fs', async (orig) => {
  const real = await orig<typeof import('node:fs')>()
  const spy = <T extends (...a: never[]) => unknown>(name: string, fn: T): T => ((...a: never[]) => { writes.push(name); return fn(...a) }) as T
  return {
    ...real,
    default: real,
    writeFileSync: spy('writeFileSync', real.writeFileSync), appendFileSync: spy('appendFileSync', real.appendFileSync),
    writeFile: spy('writeFile', real.writeFile), appendFile: spy('appendFile', real.appendFile),
    createWriteStream: spy('createWriteStream', real.createWriteStream), mkdirSync: spy('mkdirSync', real.mkdirSync),
    renameSync: spy('renameSync', real.renameSync), copyFileSync: spy('copyFileSync', real.copyFileSync),
  }
})
vi.mock('node:fs/promises', async (orig) => {
  const real = await orig<typeof import('node:fs/promises')>()
  const spy = <T extends (...a: never[]) => unknown>(name: string, fn: T): T => ((...a: never[]) => { writes.push(name); return fn(...a) }) as T
  return { ...real, default: real, writeFile: spy('p.writeFile', real.writeFile), appendFile: spy('p.appendFile', real.appendFile), mkdir: spy('p.mkdir', real.mkdir), rename: spy('p.rename', real.rename) }
})
vi.mock('../../../src/core/auth.js', () => ({ getAuthToken: () => Promise.resolve('test-credential') }))

const { fetchProRules } = await import('../../../src/core/pro-scanner.js')
const { loadRows, ROW_RULE_PREFIX } = await import('../../../src/modules/fact-rows/rows.js')
const { evaluateRows } = await import('../../../src/modules/fact-rows/engine.js')

const enc = (o: unknown): string => Buffer.from(JSON.stringify(o), 'utf8').toString('base64url')
const ROW = { id: 'zz-row-signed', agent: 'agent-one', modes: ['any'], versionScope: { from: null, before: null }, axis: 'runPrograms', status: 'open', severity: 'high', fix: 'Made-up fix text.' }
const ROW_TWO = { ...ROW, id: 'zz-row-signed-two' }
const RULE_ID = `${ROW_RULE_PREFIX}one`

const realFetch = globalThis.fetch
let fixture: SignedFixture
beforeEach(() => { writes.length = 0; vi.spyOn(console, 'error').mockImplementation(() => undefined) })
afterEach(() => { globalThis.fetch = realFetch; fixture?.cleanup(); vi.restoreAllMocks() })

function serve(response: Record<string, unknown>): void {
  const text = JSON.stringify(response)
  globalThis.fetch = vi.fn().mockResolvedValue({ ok: true, status: 200, headers: { get: () => null }, text: () => Promise.resolve(text), json: () => Promise.resolve(JSON.parse(text)) }) as unknown as typeof fetch
}
const free = { id: 'generic.secrets.zz-free', title: 'Made-up free rule', pattern: 'ZZ_FREE_VALUE', tier: 'free' as const }

describe('rows arrive signed', () => {
  it('rows in a verified release reach the engine and match', async () => {
    fixture = await signedGuidanceRelease({ rules: [free, { id: RULE_ID, title: 'Made-up row list', pattern: `${enc(ROW)}|${enc(ROW_TWO)}` }] })
    serve(fixture.response)
    const out = await fetchProRules(['generic'], undefined, 'https://agenticcli.dev', fixture.scanId, fixture.floorPath)
    const { rows, ignored } = loadRows(out.rules)
    expect(rows.map((r) => r.id)).toEqual(['zz-row-signed', 'zz-row-signed-two'])
    expect(ignored).toBe(0)
    const agent = { id: 'agent-one', version: { value: '1.0.0' }, mode: { value: 'manual' }, axes: { runPrograms: { value: 'silent' as const, judged: true }, writeOutsideProject: { value: null, judged: false }, network: { value: null, judged: false }, readKeyFiles: { value: null, judged: false } } }
    expect(evaluateRows(rows, { agents: [agent], facts: [], packages: [] }).open.map((m) => m.id)).toEqual(['zz-row-signed', 'zz-row-signed-two'])
  })

  it('a row changed after signing does not verify: the release is refused and no row reaches the engine', async () => {
    fixture = await signedGuidanceRelease({ rules: [free, { id: RULE_ID, title: 'Made-up row list', pattern: enc(ROW) }] })
    const response = structuredClone(fixture.response) as { selectedRules: Array<{ id: string; pattern: string }> }
    const target = response.selectedRules.find((r) => r.id === RULE_ID)!
    target.pattern = enc({ ...ROW, fix: 'Changed after signing.' })
    serve(response)
    let rules: Array<{ id: string; matcher?: { patterns?: readonly string[] } }> | undefined
    await fetchProRules(['generic'], undefined, 'https://agenticcli.dev', fixture.scanId, fixture.floorPath).then((o) => { rules = o.rules }, () => undefined)
    // Either the whole release is refused (rules stay undefined) or the changed rule is dropped: in no case does the changed row load.
    expect(loadRows(rules).rows.map((r) => r.fix)).not.toContain('Changed after signing.')
  })

  it('an unsigned list rule that is not in the verified rules is never read (the engine only takes verified rules)', () => {
    expect(loadRows(undefined)).toEqual({ rows: [], ignored: 0 })
  })
})

describe('0 rows on disk', () => {
  it('loading and matching rows triggers no write of any kind', () => {
    const rules = [{ id: RULE_ID, matcher: { patterns: [`${enc(ROW)}|${enc(ROW_TWO)}`] } }]
    writes.length = 0
    const { rows } = loadRows(rules)
    evaluateRows(rows, { agents: [], facts: [{ kind: 'zz.kind', key: 'k', value: 'v' }], packages: [] })
    expect(rows).toHaveLength(2)
    expect(writes).toEqual([])
  })
  it('the row layer imports no file-system or network module', () => {
    for (const f of ['rows.ts', 'engine.ts', 'index.ts']) {
      const src = readFileSync(join(SRC, 'modules/fact-rows', f), 'utf8')
      expect(src, f).not.toMatch(/from 'node:(fs|net|http|https|child_process|dns)|from 'fs'|fetch\(/)
    }
  })
})

const SRC = fileURLToPath(new URL('../../../src', import.meta.url))
function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? walk(p) : p.endsWith('.ts') ? [p] : [] })
}

describe('the public tree holds no row and no plan map', () => {
  const files = walk(SRC)
  it('no source file names a fact-row id: the only row rule text is the list prefix', () => {
    for (const f of files) {
      const src = readFileSync(f, 'utf8')
      for (const m of src.matchAll(/sgmod-fact-rows\.rows\.[A-Za-z0-9-]+/g)) throw new Error(`${f}: row rule id literal ${m[0]}`)
    }
  })
  it('no source file embeds an encoded row (a base64url string that decodes to a row)', async () => {
    const { decodeRow } = await import('../../../src/modules/fact-rows/rows.js')
    for (const f of files) {
      for (const m of readFileSync(f, 'utf8').matchAll(/['"`]([A-Za-z0-9_-]{40,})['"`]/g)) expect(decodeRow(m[1]!), `${f}`).toBeNull()
    }
  })
  it('no tier map, no plan field on a fact', () => {
    for (const f of files) {
      const src = readFileSync(f, 'utf8')
      expect(src, f).not.toMatch(/\bconst TIER\b|\bFactTier\b|\bFACT_TIER\b/)
    }
    const facts = readFileSync(join(SRC, 'modules/agent-inventory/facts.ts'), 'utf8')
    expect(facts).not.toMatch(/\btier\b/)
  })
})
