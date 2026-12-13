/**
 * A small draft-07 checker for the agent reach schema (the subset the schema file uses; no library).
 * Used by the resolver tests to prove an entry has exactly the published shape.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

type Json = null | boolean | number | string | Json[] | { [k: string]: Json }
type Schema = { [k: string]: Json }

const schemaPath = fileURLToPath(new URL('../../../schema/agent-reach.json', import.meta.url))
const schema = JSON.parse(readFileSync(schemaPath, 'utf8')) as Schema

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

/** Errors of one `agent` entry against the schema; an empty list means it fits exactly. */
export function validateAgentEntry(entry: unknown): string[] {
  return validate({ $ref: '#/definitions/agent' }, JSON.parse(JSON.stringify(entry)) as Json)
}

/** Errors of one named definition (agentSetup, doors, keyFiles, changes, ...); an empty list means it fits exactly. */
export function validateDefinition(name: string, value: unknown): string[] {
  return validate({ $ref: `#/definitions/${name}` }, JSON.parse(JSON.stringify(value)) as Json)
}

/** Errors of a whole `agentReach` block against the schema root; an empty list means it fits exactly. */
export function validateAgentReach(block: unknown): string[] {
  return validate(schema, JSON.parse(JSON.stringify(block)) as Json)
}
