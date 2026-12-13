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

export interface RowMatch {
  id: string
  agent: string
  status: 'open' | 'clear'
  axis?: Axis
  severity?: FactRow['severity']
  fix?: string
  vendorDoc?: FactRow['vendorDoc']
  advisory?: FactRow['advisory']
  /** What on this machine made the row apply, in words the person can check. */
  evidence: string
}
export interface RowResult { open: RowMatch[]; clear: RowMatch[] }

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

const base = (row: FactRow, status: 'open' | 'clear', evidence: string): RowMatch => ({
  id: row.id, agent: row.agent, status, evidence,
  ...(row.axis !== undefined && { axis: row.axis }),
  ...(row.severity !== undefined && { severity: row.severity }),
  ...(row.fix !== undefined && { fix: row.fix }),
  ...(row.vendorDoc !== undefined && { vendorDoc: row.vendorDoc }),
  ...(row.advisory !== undefined && { advisory: row.advisory }),
})

export function evaluateRows(rows: readonly FactRow[], local: LocalFacts): RowResult {
  const out: RowResult = { open: [], clear: [] }
  for (const row of rows) {
    if (row.package) {
      const pkg = row.package
      const here = local.packages.filter((p) => p.name === pkg.name)
      const hit = here.find((p) => inRange(p.version, pkg.versions))
      if (hit) out.open.push(base(row, 'open', `${hit.name}@${hit.version}`))
      // Clear only when the package is on the machine, every copy has a read version, none is in the range, and the range is
      // one we can read. An unread version or an unreadable range proves nothing.
      else if (here.length > 0 && readableRange(pkg.versions) && here.every((p) => p.version !== null && parse(p.version) !== null)) {
        out.clear.push(base(row, 'clear', `${here[0]!.name}@${here[0]!.version}`))
      }
      continue
    }
    if (row.match) {
      const m = row.match
      const hit = local.facts.find((f) => f.kind === m.kind && (m.key === undefined || f.key === m.key) && (m.equals === undefined || f.value === String(m.equals)))
      if (hit) out.open.push(base(row, 'open', `${hit.kind}: ${hit.key}`))
      // Clear only when the exact kind and key were read and hold another value. A fact that was not read proves nothing.
      else if (m.key !== undefined && m.equals !== undefined && local.facts.some((f) => f.kind === m.kind && f.key === m.key)) {
        out.clear.push(base(row, 'clear', `${m.kind}: ${m.key}`))
      }
      continue
    }
    const agent = local.agents.find((a) => a.id === row.agent)
    if (!agent || row.axis === undefined) continue
    const mode = agent.mode.value
    if (!row.modes.includes('any') && (mode === null || !row.modes.includes(mode))) continue
    if (!inScope(agent.version.value, row.versionScope)) continue
    const cell = agent.axes[row.axis]
    if (!cell.judged || cell.value === null) continue
    const fires = (row.when ?? ['silent']).includes(cell.value)
    const hit = base(row, fires ? 'open' : 'clear', `${row.agent} ${row.axis}: ${cell.value}`)
    if (fires) out.open.push(hit)
    else out.clear.push(hit)
  }
  return out
}

/**
 * The one call a command makes: the verified served rules the scan already holds plus the local facts in, matched rows
 * and the count of served rows that were ignored out. No served rows (Free, or a failed fetch) = empty result.
 */
export function evaluateServedRows(
  verifiedRules: Parameters<typeof loadRows>[0],
  local: LocalFacts,
): RowResult & { ignored: number } {
  const { rows, ignored } = loadRows(verifiedRules)
  return { ...evaluateRows(rows, local), ignored }
}
