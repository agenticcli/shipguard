/**
 * fact-rows/engine.ts: (local facts, rows) -> matched rows. Pure and deterministic: no file, no network, no clock; the same
 * input gives the same output in the same order. Unknown is never a match: an unread mode or version applies a row only when
 * the row is open-ended on that side (`any` modes, a scope with no bounds).
 */
import { loadRows, type Axis, type CellValue, type FactRow } from './rows.js'

export interface ReachCell { value: CellValue | null; judged: boolean }
/** The part of an agentReach agent entry the engine reads. */
export interface ReachAgent {
  id: string
  version: { value: string | null }
  mode: { value: string | null }
  axes: Record<Axis, ReachCell>
}
export interface PlainFact { kind: string; key: string; value: string }
export interface LocalFacts {
  agents: readonly ReachAgent[]
  facts: readonly PlainFact[]
  packages: ReadonlyArray<{ name: string; version: string | null }>
}

/** What a row is about, copied from the row so a caller can place it in an area without the row itself. */
export interface RowShape {
  id: string
  agent: string
  axis?: Axis
  severity?: FactRow['severity']
  /** The plain fact the row names (kind and key only, never a value). */
  match?: { kind: string; key?: string }
  /** The package a row names (name only). */
  packageName?: string
  /** Copied from the served row when present: the report area, the practice it checks, a measured confidence. */
  area?: string
  practice?: string
  confidence?: number
  /** Copied from the served row when present: the plain headline for a finding. */
  title?: string
}
export interface RowMatch extends RowShape {
  status: 'open' | 'clear'
  fix?: string
  vendorDoc?: FactRow['vendorDoc']
  advisory?: FactRow['advisory']
  /** What on this machine made the row apply, in words the person can check. */
  evidence: string
}

/** The fixed words for a row that is neither open nor clear. */
export const SKIP_REASONS = ['fact not read', 'mode not read', 'version not read', 'agent not found', 'out of scope'] as const
export type SkipReason = (typeof SKIP_REASONS)[number]
/**
 * Reasons that mean the row does not apply on this machine (the agent is not there, the mode or version it is written for
 * is not the one read, the package is not installed). The other reasons mean something needed was not read.
 */
export const NOT_APPLICABLE_REASONS: readonly SkipReason[] = ['agent not found', 'out of scope']
export interface SkippedRow extends RowShape { reason: SkipReason }

/** Every row handed in ends in exactly one of open, clear or skipped. */
export interface RowResult { open: RowMatch[]; clear: RowMatch[]; skipped: SkippedRow[] }

const parse = (v: string): [number, number, number] | null => {
  const m = /^([0-9]+)\.([0-9]+)\.([0-9]+)$/.exec(v)
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}
const cmp = (a: [number, number, number], b: [number, number, number]): number => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]

/** `from` inclusive, `before` exclusive; an unknown version holds only for a scope with no bounds. */
export function inScope(version: string | null, s: { from: string | null; before: string | null }): boolean {
  if (s.from === null && s.before === null) return true
  const v = version === null ? null : parse(version)
  if (!v) return false
  const lo = s.from === null ? null : parse(s.from)
  const hi = s.before === null ? null : parse(s.before)
  return (lo === null || cmp(v, lo) >= 0) && (hi === null || cmp(v, hi) < 0)
}

/** A small semver range: comparators >=, >, <=, <, = or a bare version, joined by spaces (and) and `||` (or). A bad range is false. */
export function inRange(version: string | null, range: string): boolean {
  const v = version === null ? null : parse(version)
  if (!v) return false
  for (const alt of range.split('||')) {
    const parts = alt.trim().split(/\s+/).filter((p) => p !== '')
    if (parts.length === 0) continue
    const ok = parts.every((p) => {
      const m = /^(>=|<=|>|<|=)?([0-9]+\.[0-9]+\.[0-9]+)$/.exec(p)
      if (!m) return false
      const c = cmp(v, parse(m[2]!)!)
      switch (m[1]) {
        case '>=': return c >= 0
        case '>': return c > 0
        case '<=': return c <= 0
        case '<': return c < 0
        default: return c === 0
      }
    })
    if (ok) return true
  }
  return false
}

/** True when every comparator of every alternative is one inRange can read: only then is "not in range" a fact. */
function readableRange(range: string): boolean {
  return range.split('||').every((alt) => {
    const parts = alt.trim().split(/\s+/).filter((p) => p !== '')
    return parts.length > 0 && parts.every((p) => /^(>=|<=|>|<|=)?[0-9]+\.[0-9]+\.[0-9]+$/.test(p))
  })
}

const shape = (row: FactRow): RowShape => ({
  id: row.id, agent: row.agent,
  ...(row.axis !== undefined && { axis: row.axis }),
  ...(row.severity !== undefined && { severity: row.severity }),
  ...(row.match !== undefined && { match: { kind: row.match.kind, ...(row.match.key !== undefined && { key: row.match.key }) } }),
  ...(row.package !== undefined && { packageName: row.package.name }),
  ...(row.area !== undefined && { area: row.area }),
  ...(row.practice !== undefined && { practice: row.practice }),
  ...(row.confidence !== undefined && { confidence: row.confidence }),
  ...(row.title !== undefined && { title: row.title }),
})

const skip = (row: FactRow, reason: SkipReason): SkippedRow => ({ ...shape(row), reason })

const base = (row: FactRow, status: 'open' | 'clear', evidence: string): RowMatch => ({
  ...shape(row), status, evidence,
  ...(row.fix !== undefined && { fix: row.fix }),
  ...(row.vendorDoc !== undefined && { vendorDoc: row.vendorDoc }),
  ...(row.advisory !== undefined && { advisory: row.advisory }),
})

type Side = { state: 'yes' | 'no' | 'unknown'; evidence: string }

/** A plain-fact condition against the facts read: yes on a hit; no only when the exact kind and key were read and hold another value. */
function matchSide(m: NonNullable<FactRow['match']>, facts: readonly PlainFact[]): Side {
  const hit = facts.find((f) => f.kind === m.kind && (m.key === undefined || f.key === m.key) && (m.equals === undefined || f.value === String(m.equals)))
  if (hit) return { state: 'yes', evidence: `${hit.kind}: ${hit.key}` }
  if (m.key !== undefined && m.equals !== undefined && facts.some((f) => f.kind === m.kind && f.key === m.key)) return { state: 'no', evidence: `${m.kind}: ${m.key}` }
  return { state: 'unknown', evidence: '' }
}

export function evaluateRows(rows: readonly FactRow[], local: LocalFacts): RowResult {
  const out: RowResult = { open: [], clear: [], skipped: [] }
  for (const row of rows) {
    if (row.package) {
      const pkg = row.package
      const here = local.packages.filter((p) => p.name === pkg.name)
      const hit = here.find((p) => inRange(p.version, pkg.versions))
      if (hit) out.open.push(base(row, 'open', `${hit.name}@${hit.version}`))
      // Clear only when the package is on the machine, every copy has a read version, none is in the range, and the range is
      // one we can read. An unread version or an unreadable range proves nothing: the row is skipped, not dropped.
      else if (here.length > 0 && readableRange(pkg.versions) && here.every((p) => p.version !== null && parse(p.version) !== null)) {
        out.clear.push(base(row, 'clear', `${here[0]!.name}@${here[0]!.version}`))
      } else out.skipped.push(skip(row, here.length === 0 ? 'out of scope' : 'fact not read'))
      continue
    }
    // A plain-fact row, an axis row, or both together (both must hold). Each side is yes, no or unknown. "No" is a proof only
    // when the tool read the thing: an unread cell or an unread fact is unknown and never makes a row clear.
    const factSide = row.match ? matchSide(row.match, local.facts) : null
    let cellSide: Side | null = null
    if (row.axis !== undefined) {
      const agent = local.agents.find((a) => a.id === row.agent)
      if (!agent) { out.skipped.push(skip(row, 'agent not found')); continue }
      const mode = agent.mode.value
      if (!row.modes.includes('any') && mode === null) { out.skipped.push(skip(row, 'mode not read')); continue }
      if (!row.modes.includes('any') && !row.modes.includes(mode!)) { out.skipped.push(skip(row, 'out of scope')); continue }
      if (!inScope(agent.version.value, row.versionScope)) {
        // A version that was not read (or not a plain x.y.z) is a gap; a version that was read and is outside the scope is not.
        const read = agent.version.value !== null && parse(agent.version.value) !== null
        out.skipped.push(skip(row, read ? 'out of scope' : 'version not read'))
        continue
      }
      const cell = agent.axes[row.axis]
      cellSide = !cell.judged || cell.value === null
        ? { state: 'unknown', evidence: '' }
        : { state: (row.when ?? ['silent']).includes(cell.value) ? 'yes' : 'no', evidence: `${row.agent} ${row.axis}: ${cell.value}` }
    }
    const sides = [cellSide, factSide].filter((x): x is Side => x !== null)
    if (sides.length > 0 && sides.every((x) => x.state === 'yes')) out.open.push(base(row, 'open', sides.map((x) => x.evidence).join('; ')))
    else {
      // The combined condition is provably false when any one side is provably false, even if the other is unread.
      const no = sides.find((x) => x.state === 'no')
      if (no) out.clear.push(base(row, 'clear', no.evidence))
      else out.skipped.push(skip(row, 'fact not read'))
    }
  }
  return out
}

/**
 * The one call a command makes: the verified served rules the scan already holds plus the local facts in, matched rows
 * and the count of served rows that were ignored out. No served rows (Free, or a failed fetch) = empty result.
 * open + clear + skipped + ignored = the served entries: no row vanishes.
 */
export function evaluateServedRows(
  verifiedRules: Parameters<typeof loadRows>[0],
  local: LocalFacts,
): RowResult & { ignored: number; overCap?: number } {
  const { rows, ignored, overCap } = loadRows(verifiedRules)
  return { ...evaluateRows(rows, local), ignored, ...(overCap !== undefined && { overCap }) }
}
