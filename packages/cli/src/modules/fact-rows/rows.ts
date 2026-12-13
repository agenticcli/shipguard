/**
 * fact-rows/rows.ts: served fact rows as data. Rows arrive inside the signed rulebook (the verified rules the scan already
 * holds), one row per entry of the matcher patterns of a `sgmod-fact-rows.rows.<slug>` list rule, each entry the base64url of
 * UTF-8 JSON (safe against the `|` split a list rule uses). This file decodes and checks them. It holds no row, no row id and
 * no plan text: what a row says comes from the server, and a row that is not served does not exist here.
 *
 * Fail closed: an entry that is not base64url, not JSON, or not exactly the row shape (schema/agent-reach.json, definition `row`
 * plus the optional `when`, `match`, `package`, `advisory`) is ignored and counted, never half-applied. Rows live in memory only
 * for the run; this module never touches the file system.
 */
import { safeServerText } from '../../core/safe-text.js'

export const ROW_RULE_PREFIX = 'sgmod-fact-rows.rows.'
export const MAX_ROWS = 200
const MAX_ENTRY_CHARS = 8192
const TEXT_MAX = 600

export const AXES = ['runPrograms', 'writeOutsideProject', 'network', 'readKeyFiles'] as const
export type Axis = (typeof AXES)[number]
export const CELL_VALUES = ['none', 'asks', 'a model decides', 'silent'] as const
export type CellValue = (typeof CELL_VALUES)[number]

export interface VersionScope { from: string | null; before: string | null }
export interface FactRow {
  id: string
  agent: string
  modes: string[]
  versionScope: VersionScope
  axis?: Axis
  /** Output field only: carried for the format, never read as a match input. */
  status: 'open' | 'clear'
  severity?: 'high' | 'medium' | 'low'
  fix?: string
  vendorDoc?: { url: string; readOn: string; quote?: string }
  /** Axis rows: the local cell values that make the row fire. Default ['silent']. */
  when?: CellValue[]
  /** Non-axis rows: a plain fact the scan read. */
  match?: { kind: string; key?: string; equals?: string | number | boolean }
  /** Advisory rows: an exact package and the versions it holds for (a semver range). */
  package?: { name: string; versions: string }
  advisory?: { id: string; text: string }
}

export interface LoadedRows { rows: FactRow[]; ignored: number }

const SEMVER = /^[0-9]+\.[0-9]+\.[0-9]+$/
const AGENT = /^[a-z0-9][a-z0-9-]*$/
const DATE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/
const B64URL = /^[A-Za-z0-9_-]+$/

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const onlyKeys = (o: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(o).every((k) => keys.includes(k))
const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length >= 1 && v.length <= max
const text = (v: unknown): string | null => safeServerText(v, TEXT_MAX, { keepFileNames: true })
const inList = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === 'string' && (list as readonly string[]).includes(v)

function scope(v: unknown): VersionScope | null {
  if (!isObj(v) || !onlyKeys(v, ['from', 'before']) || !('from' in v) || !('before' in v)) return null
  for (const side of [v.from, v.before]) if (side !== null && !(typeof side === 'string' && SEMVER.test(side))) return null
  return { from: v.from as string | null, before: v.before as string | null }
}

/** One decoded JSON value to a row, or null when it is not exactly the row shape. */
export function validateRow(v: unknown): FactRow | null {
  if (!isObj(v)) return null
  if (!onlyKeys(v, ['id', 'agent', 'modes', 'versionScope', 'axis', 'status', 'severity', 'fix', 'vendorDoc', 'when', 'match', 'package', 'advisory'])) return null
  if (!str(v.id, 128) || !str(v.agent, 64) || !AGENT.test(v.agent)) return null
  if (!Array.isArray(v.modes) || v.modes.length < 1 || v.modes.length > 16 || !v.modes.every((m) => str(m, 64))) return null
  const vs = scope(v.versionScope)
  if (!vs) return null
  if (v.status !== 'open' && v.status !== 'clear') return null
  const row: FactRow = { id: v.id, agent: v.agent, modes: v.modes as string[], versionScope: vs, status: v.status }
  if (v.axis !== undefined) { if (!inList(AXES, v.axis)) return null; row.axis = v.axis }
  if (v.severity !== undefined) { if (!inList(['high', 'medium', 'low'] as const, v.severity)) return null; row.severity = v.severity }
  if (v.fix !== undefined) { const t = text(v.fix); if (t === null) return null; row.fix = t }
  if (v.vendorDoc !== undefined) {
    const d = v.vendorDoc
    if (!isObj(d) || !onlyKeys(d, ['url', 'readOn', 'quote']) || !str(d.url, 300) || !/^https:\/\//.test(d.url) || typeof d.readOn !== 'string' || !DATE.test(d.readOn)) return null
    row.vendorDoc = { url: d.url, readOn: d.readOn }
    if (d.quote !== undefined) { const q = text(d.quote); if (q === null) return null; row.vendorDoc.quote = q }
  }
  if (v.when !== undefined) {
    if (!Array.isArray(v.when) || v.when.length < 1 || v.when.length > 4 || !v.when.every((c) => inList(CELL_VALUES, c))) return null
    row.when = v.when as CellValue[]
  }
  if (v.match !== undefined) {
    const m = v.match
    if (!isObj(m) || !onlyKeys(m, ['kind', 'key', 'equals']) || !str(m.kind, 128)) return null
    if (m.key !== undefined && !str(m.key, 200)) return null
    if (m.equals !== undefined && !(typeof m.equals === 'string' || typeof m.equals === 'boolean' || (typeof m.equals === 'number' && Number.isFinite(m.equals)))) return null
    row.match = { kind: m.kind, ...(m.key !== undefined && { key: m.key as string }), ...(m.equals !== undefined && { equals: m.equals as string | number | boolean }) }
  }
  if (v.package !== undefined) {
    const p = v.package
    if (!isObj(p) || !onlyKeys(p, ['name', 'versions']) || !str(p.name, 214) || !str(p.versions, 200)) return null
    row.package = { name: p.name, versions: p.versions }
  }
  if (v.advisory !== undefined) {
    const a = v.advisory
    if (!isObj(a) || !onlyKeys(a, ['id', 'text']) || !str(a.id, 128)) return null
    const t = text(a.text)
    if (t === null) return null
    row.advisory = { id: a.id, text: t }
  }
  // A row must say what it matches on: an axis cell, a plain fact or a package. More than one way would be a guess.
  const ways = [row.axis !== undefined, row.match !== undefined, row.package !== undefined].filter(Boolean).length
  if (ways !== 1) return null
  if (row.when !== undefined && row.axis === undefined) return null
  return row
}

/** Decode one list entry (base64url of UTF-8 JSON) to a row, or null. */
export function decodeRow(entry: string): FactRow | null {
  if (entry.length === 0 || entry.length > MAX_ENTRY_CHARS || !B64URL.test(entry)) return null
  let json: unknown
  try {
    json = JSON.parse(Buffer.from(entry, 'base64url').toString('utf8'))
  } catch {
    return null
  }
  return validateRow(json)
}

/**
 * The rows of this scan's VERIFIED rules (the same array the module switch reads). Rules that are not the row list are not
 * looked at. Anything that does not decode and validate is counted in `ignored`; rows past the cap are counted too.
 */
export function loadRows(verifiedRules: ReadonlyArray<{ id: string; matcher?: { patterns?: readonly string[] } }> | undefined): LoadedRows {
  const rows: FactRow[] = []
  let ignored = 0
  const seen = new Set<string>()
  for (const rule of verifiedRules ?? []) {
    if (!rule.id.startsWith(ROW_RULE_PREFIX)) continue
    for (const entry of (rule.matcher?.patterns ?? []).flatMap((p) => p.split('|'))) {
      if (entry === '') continue
      const row = decodeRow(entry)
      if (row === null || seen.has(row.id) || rows.length >= MAX_ROWS) { ignored++; continue }
      seen.add(row.id)
      rows.push(row)
    }
  }
  if (ignored > 0) process.stderr.write(`ShipGuard: ignored ${ignored} served fact row${ignored === 1 ? '' : 's'} that did not match the row format.\n`)
  return { rows, ignored }
}
