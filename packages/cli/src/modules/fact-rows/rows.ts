/**
 * fact-rows/rows.ts: served fact rows as data. Rows arrive inside the signed rulebook (the verified rules the scan already
 * holds), one row per entry of the matcher patterns of a `sgmod-fact-rows.rows.<slug>` list rule, each entry the base64url of
 * UTF-8 JSON (safe against the `|` split a list rule uses). This file decodes and checks them. It holds no row, no row id and
 * no plan text: what a row says comes from the server, and a row that is not served does not exist here.
 *
 * Fail closed: an entry that is not base64url, not JSON, or not exactly the row shape (schema/agent-reach.json, definition `row`
 * plus the optional `when`, `match`, `package`, `advisory`, `area`, `practice`, `confidence`, `title`) is ignored and counted, never
 * half-applied. A top-level field this version does not know is dropped and the row kept, so a newer rulebook still loads. Rows live in memory only
 * for the run; this module never touches the file system.
 */
import { safeServerText } from '../../core/safe-text.js'
import { AXIS_KEYS, CELL_VALUES, type AxisKey, type CellValue } from '../agent-card/axes.js'

export const ROW_RULE_PREFIX = 'sgmod-fact-rows.rows.'
export const MAX_ROWS = 2000
const MAX_ENTRY_CHARS = 8192
/** The fields a served row may carry. A field not in this list is dropped (a newer rulebook may add one); the row stays. */
const ROW_KEYS = ['id', 'agent', 'modes', 'versionScope', 'axis', 'status', 'severity', 'fix', 'vendorDoc', 'when', 'match', 'package', 'advisory', 'area', 'practice', 'confidence', 'title'] as const
const AREA = /^[a-z][a-z-]{0,31}$/
const TEXT_MAX = 600

export type { CellValue }
export type Axis = AxisKey

export interface VersionScope { from: string | null; before: string | null }
export interface FactRow {
  id: string
  agent: string
  modes: string[]
  versionScope: VersionScope
  axis?: Axis
  /** Output field only, absent on served rows: never read as a match input; the engine works the state out. */
  status?: 'open' | 'clear'
  severity?: 'high' | 'medium' | 'low'
  fix?: string
  vendorDoc?: { url: string; readOn: string; quote?: string }
  /** Axis rows: the local cell values that make the row fire. Default ['silent']. */
  when?: CellValue[]
  /** A plain fact the scan read. Alone, or together with `axis` (then both must hold). */
  match?: { kind: string; key?: string; equals?: string | number | boolean }
  /** Advisory rows: an exact package and the versions it holds for (a semver range). */
  package?: { name: string; versions: string }
  advisory?: { id: string; text: string }
  /** The report area the row belongs to (a short lower-case word). Unknown areas fall back to the row's own shape. */
  area?: string
  /** The practice the row checks; rows that share it count as one practice in the report. */
  practice?: string
  /** A short plain headline for the finding, up to 120 characters. Absent: the report writes a plain line from the row's area. */
  title?: string
  /** A measured confidence, a whole percent from 0 to 99 (never 100). Absent: not yet measured (medium, counted). */
  confidence?: number
}

/**
 * `ignored` counts every served entry that was not read (bad shape, duplicate id, or past the cap); `overCap` is the part
 * of it past the cap, present only when above zero.
 */
export interface LoadedRows { rows: FactRow[]; ignored: number; overCap?: number }

const SEMVER = /^[0-9]+\.[0-9]+\.[0-9]+$/
const AGENT = /^[a-z0-9][a-z0-9-]*$/
const DATE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/
const B64URL = /^[A-Za-z0-9_-]+$/

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const onlyKeys = (o: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(o).every((k) => keys.includes(k))
const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length >= 1 && v.length <= max
const text = (v: unknown): string | null => safeServerText(v, TEXT_MAX, { keepFileNames: true })
const label = (v: unknown, max: number): string | null => (str(v, max) ? safeServerText(v, max, { keepFileNames: true }) : null)
// A doc link is printed as is, so it is never cleaned (that would remove it): it must already be plain, printable ASCII,
// https only, with a host and no credentials, else the row is ignored.
const URL_CHARS = /^[\x21-\x7e]+$/
const URL_BAD = /[\\<>"`^{}|]/
function docUrl(v: unknown): string | null {
  if (!str(v, 300) || !/^https:\/\/[^/?#]/.test(v) || !URL_CHARS.test(v) || URL_BAD.test(v)) return null
  try {
    const u = new URL(v)
    return u.protocol === 'https:' && u.hostname !== '' && u.username === '' && u.password === '' ? v : null
  } catch {
    return null
  }
}
const inList = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === 'string' && (list as readonly string[]).includes(v)

function scope(v: unknown): VersionScope | null {
  if (!isObj(v) || !onlyKeys(v, ['from', 'before']) || !('from' in v) || !('before' in v)) return null
  for (const side of [v.from, v.before]) if (side !== null && !(typeof side === 'string' && SEMVER.test(side))) return null
  return { from: v.from as string | null, before: v.before as string | null }
}

/**
 * One decoded JSON value to a row, or null when it is not exactly the row shape. Every served string that can be printed or put
 * in JSON (id, fix, advisory id and text, doc quote) goes through safeServerText; the doc url is kept only when already plain https.
 */
export function validateRow(raw: unknown): FactRow | null {
  if (!isObj(raw)) return null
  // Unknown top-level fields are dropped, never read. Nested shapes stay exact.
  const v: Record<string, unknown> = Object.fromEntries(Object.entries(raw).filter(([k]) => (ROW_KEYS as readonly string[]).includes(k)))
  const id = label(v.id, 128)
  if (id === null || !str(v.agent, 64) || !AGENT.test(v.agent)) return null
  if (!Array.isArray(v.modes) || v.modes.length < 1 || v.modes.length > 16 || !v.modes.every((m) => str(m, 64))) return null
  const vs = scope(v.versionScope)
  if (!vs) return null
  if (v.status !== undefined && v.status !== 'open' && v.status !== 'clear') return null
  const row: FactRow = { id, agent: v.agent, modes: v.modes as string[], versionScope: vs, ...(v.status !== undefined && { status: v.status }) }
  if (v.axis !== undefined) { if (!inList(AXIS_KEYS, v.axis)) return null; row.axis = v.axis }
  if (v.severity !== undefined) { if (!inList(['high', 'medium', 'low'] as const, v.severity)) return null; row.severity = v.severity }
  if (v.fix !== undefined) { const t = text(v.fix); if (t === null) return null; row.fix = t }
  if (v.vendorDoc !== undefined) {
    const d = v.vendorDoc
    if (!isObj(d) || !onlyKeys(d, ['url', 'readOn', 'quote']) || typeof d.readOn !== 'string' || !DATE.test(d.readOn)) return null
    const url = docUrl(d.url)
    if (url === null) return null
    row.vendorDoc = { url, readOn: d.readOn }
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
    if (!isObj(a) || !onlyKeys(a, ['id', 'text'])) return null
    const aid = label(a.id, 128)
    const t = text(a.text)
    if (aid === null || t === null) return null
    row.advisory = { id: aid, text: t }
  }
  if (v.area !== undefined) { if (typeof v.area !== 'string' || !AREA.test(v.area)) return null; row.area = v.area }
  if (v.practice !== undefined) { const p = label(v.practice, 64); if (p === null) return null; row.practice = p }
  if (v.title !== undefined) {
    if (!str(v.title, 120)) return null
    const t = safeServerText(v.title, 120, { keepFileNames: true })
    if (t === null) return null
    row.title = t
  }
  if (v.confidence !== undefined) {
    if (typeof v.confidence !== 'number' || !Number.isInteger(v.confidence) || v.confidence < 0 || v.confidence > 99) return null
    row.confidence = v.confidence
  }
  // A row must say what it matches on: an axis cell alone, a plain fact alone, a package alone, or an axis cell together with a
  // plain fact (both must hold). Any other mix would be a guess.
  const hasAxis = row.axis !== undefined
  const hasMatch = row.match !== undefined
  const hasPackage = row.package !== undefined
  const shapeOk = hasPackage ? !hasAxis && !hasMatch : hasAxis || hasMatch
  if (!shapeOk) return null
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
 * looked at. Anything that does not decode and validate is counted in `ignored`; rows past the cap are counted too. The count
 * is returned, never printed: the caller decides whether and how to say it.
 */
export function loadRows(verifiedRules: ReadonlyArray<{ id: string; matcher?: { patterns?: readonly string[] } }> | undefined): LoadedRows {
  const rows: FactRow[] = []
  let ignored = 0
  let overCap = 0
  const seen = new Set<string>()
  for (const rule of verifiedRules ?? []) {
    if (!rule.id.startsWith(ROW_RULE_PREFIX)) continue
    for (const entry of (rule.matcher?.patterns ?? []).flatMap((p) => p.split('|'))) {
      if (entry === '') continue
      if (rows.length >= MAX_ROWS) { ignored++; overCap++; continue }
      const row = decodeRow(entry)
      if (row === null || seen.has(row.id)) { ignored++; continue }
      seen.add(row.id)
      rows.push(row)
    }
  }
  return { rows, ignored, ...(overCap > 0 && { overCap }) }
}
