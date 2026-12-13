/**
 * report/build.ts: facts and rows in, report out. Pure: no file is read, nothing is printed or sent.
 *
 * What is counted, per area:
 *   followed     a check ran and the practice holds
 *   not followed a check ran and the practice does not hold, with a finding at or above the confidence threshold
 *   uncovered    a check ran and found something, but the confidence is below the threshold or was never measured: the finding
 *                is not listed, and it is neither followed nor not followed
 *   not checked  the check could not run (a fixed reason); it counts in the total and never in what ran
 * The rating is floor(10 x followed / checked), where checked = followed + not followed. An area is not rated when too few of
 * its checks ran. There is no overall rating.
 */
import { NOT_APPLICABLE_REASONS, type RowMatch } from '../fact-rows/engine.js'
import { codeChecks, type CodeCheck, type InfoLine } from './checks.js'
import { confidenceOf, type Basis } from './confidence.js'
import { HIGH_CAP, MIN_COVERAGE, MIN_SAMPLE, RATING_MAX, REASON, THRESHOLD } from './constants.js'
import { DIMENSIONS, dimensionOfRow, rowBasis } from './dimensions.js'
import { safeName, safeServed } from './text.js'
import type {
  CheckStatus, DimensionId, NotCheckedEntry, Report, ReportCheck, ReportDimension, ReportFinding, ReportInput, ReportOpenRow, Severity,
} from './types.js'

const SEVERITY_ORDER: Record<Severity, number> = { high: 0, medium: 1, low: 2 }

interface Entry {
  check: ReportCheck
  dimension: DimensionId
  finding?: ReportFinding
}

type Resolved = Required<Pick<NonNullable<ReportInput['options']>, 'threshold' | 'minSample' | 'minCoverage'>> & { highCap: number | null }

function fromCode(c: CodeCheck, o: Resolved, measures: NonNullable<NonNullable<ReportInput['options']>['measures']>): { entry: Entry; notChecked?: { reason: string; file?: string } } {
  const check: ReportCheck = { id: c.id, practice: c.practice, status: 'followed' }
  if (!c.ran) {
    check.status = 'not-checked'
    check.reason = c.reason!
    return { entry: { check, dimension: c.dimension }, notChecked: { reason: c.reason!, ...(c.file !== undefined ? { file: c.file } : {}) } }
  }
  if (!c.hit) return { entry: { check, dimension: c.dimension } }
  const conf = confidenceOf(c.basis, measures[c.id], o)
  check.status = conf.shown ? 'not-followed' : 'uncovered'
  if (conf.reason) check.reason = conf.reason
  return {
    entry: {
      check, dimension: c.dimension,
      finding: {
        id: c.id, ids: [c.id], dimension: c.dimension, practice: c.practice, title: c.hit.title,
        status: conf.shown ? 'not-followed' : 'uncovered', severity: c.hit.severity, confidence: conf.confidence, shown: conf.shown,
        ...(conf.reason ? { reason: conf.reason } : {}), fix: c.hit.fix, evidence: c.hit.evidence, state: 'new', source: 'code',
      },
    },
  }
}

/** Where a row's evidence sits, so two rows that read the same value merge into one finding. */
function rowEvidence(row: RowMatch): { path: string; key?: string } {
  if (row.packageName !== undefined) return { path: safeName(row.evidence) }
  if (row.match) return { path: safeName(row.agent), key: safeName(`${row.match.kind}${row.match.key !== undefined ? `:${row.match.key}` : ''}`) }
  return { path: safeName(row.agent), ...(row.axis !== undefined ? { key: row.axis } : {}) }
}

function rowEntries(rows: NonNullable<Extract<ReportInput['rows'], object>>, o: Resolved): { entries: Entry[]; notChecked: Map<DimensionId, number>; notApplicable: number } {
  const entries: Entry[] = []
  const notChecked = new Map<DimensionId, number>()
  let notApplicable = 0
  const merged = new Map<string, Entry & { open: ReportOpenRow[] }>()

  for (const r of rows.clear) {
    const d = dimensionOfRow(r)
    if (d === 'changes') continue
    entries.push({ dimension: d, check: { id: r.id, practice: safeName(r.evidence), status: 'followed' } })
  }
  for (const r of rows.skipped) {
    const d = dimensionOfRow(r)
    if (d === 'changes') continue
    if ((NOT_APPLICABLE_REASONS as readonly string[]).includes(r.reason)) { notApplicable++; continue }
    entries.push({ dimension: d, check: { id: r.id, practice: safeName(r.id), status: 'not-checked', reason: REASON.factNotRead } })
    notChecked.set(d, (notChecked.get(d) ?? 0) + 1)
  }
  for (const r of rows.open) {
    const d = dimensionOfRow(r)
    if (d === 'changes') continue
    if (r.severity === undefined) {
      // A row with no severity is a note, not a finding.
      entries.push({ dimension: d, check: { id: r.id, practice: safeName(r.evidence), status: 'followed', note: true } })
      continue
    }
    const ev = rowEvidence(r)
    const mergeKey = `${d}\u0000${ev.path}\u0000${ev.key ?? ''}`
    const conf = confidenceOf(rowBasis(r), { confidence: r.confidence, sample: r.sample }, o)
    const title = safeServed(r.advisory?.text) ?? safeName(r.evidence)
    const same = merged.get(mergeKey)
    if (same) {
      const f = same.finding!
      f.ids = [...f.ids, r.id].sort()
      f.id = f.ids[0]!
      if (SEVERITY_ORDER[r.severity] < SEVERITY_ORDER[f.severity]) f.severity = r.severity
      // The better confidence wins: the evidence is the same, so one measured row is enough to list it.
      if ((conf.confidence ?? -1) > (f.confidence ?? -1) || (conf.shown && !f.shown)) {
        f.confidence = conf.confidence
        f.shown = conf.shown
        f.status = conf.shown ? 'not-followed' : 'uncovered'
        if (conf.reason) f.reason = conf.reason
        else delete f.reason
      }
      same.check.id = f.id
      same.check.status = f.shown ? 'not-followed' : 'uncovered'
      if (f.reason) same.check.reason = f.reason
      else delete same.check.reason
      continue
    }
    const fix = safeServed(r.fix)
    const url = r.vendorDoc?.url
    const finding: ReportFinding = {
      id: r.id, ids: [r.id], dimension: d, practice: title, title, status: conf.shown ? 'not-followed' : 'uncovered', severity: r.severity,
      confidence: conf.confidence, shown: conf.shown, ...(conf.reason ? { reason: conf.reason } : {}), fix,
      ...(typeof url === 'string' && url.startsWith('https://') ? { docUrl: url } : {}), evidence: ev, state: 'new', source: 'row',
    }
    const check: ReportCheck = { id: r.id, practice: title, status: finding.status, ...(conf.reason ? { reason: conf.reason } : {}) }
    const entry = { dimension: d, check, finding, open: [r] }
    merged.set(mergeKey, entry)
    entries.push(entry)
  }
  return { entries, notChecked, notApplicable }
}

const count = (list: ReportCheck[], s: CheckStatus, notes = false): number => list.filter((c) => c.status === s && (c.note === true) === notes).length

function rate(d: { followed: number; checked: number; total: number }, o: Resolved, capped: boolean): { rating: number | null; reason?: string } {
  if (d.total === 0) return { rating: null, reason: 'no checks here' }
  if (d.checked === 0) return { rating: null, reason: 'no check ran' }
  if (d.checked / d.total < o.minCoverage) return { rating: null, reason: `fewer than ${Math.round(o.minCoverage * 100)}% of the checks ran` }
  const raw = Math.floor((RATING_MAX * d.followed) / d.checked)
  return { rating: capped && o.highCap !== null ? Math.min(raw, o.highCap) : raw }
}

export function buildReport(input: ReportInput): Report {
  const opts = input.options ?? {}
  const o: Resolved = { threshold: opts.threshold ?? THRESHOLD, minSample: opts.minSample ?? MIN_SAMPLE, minCoverage: opts.minCoverage ?? MIN_COVERAGE, highCap: opts.highCap === undefined ? HIGH_CAP : opts.highCap }
  const measures = opts.measures ?? {}
  const pro = input.tier === 'pro'

  const entries: Entry[] = []
  const notRunByDim = new Map<DimensionId, Map<string, NotCheckedEntry>>()
  const addNotChecked = (dim: DimensionId, reason: string, file: string | undefined, checks: number): void => {
    const m = notRunByDim.get(dim) ?? new Map<string, NotCheckedEntry>()
    const key = `${reason}\u0000${file ?? ''}`
    const cur = m.get(key)
    if (cur) cur.checks += checks
    else m.set(key, { reason, ...(file !== undefined ? { file } : {}), checks })
    notRunByDim.set(dim, m)
  }

  const { checks, info } = codeChecks(input)
  for (const c of checks) {
    const r = fromCode(c, o, measures)
    entries.push(r.entry)
    if (r.notChecked) addNotChecked(c.dimension, r.notChecked.reason, r.notChecked.file, 1)
  }
  const infoLines: InfoLine[] = info
  for (const i of infoLines) addNotChecked(i.dimension, i.reason, i.file, 0)

  let rowCounts: Report['rows'] = null
  const rows = pro && typeof input.rows === 'object' && input.rows !== null ? input.rows : null
  const rulebookMissing = pro && rows === null
  if (rows) {
    const r = rowEntries(rows, o)
    entries.push(...r.entries)
    for (const [dim, n] of r.notChecked) addNotChecked(dim, REASON.factNotRead, undefined, n)
    rowCounts = { open: rows.open.length, clear: rows.clear.length, skipped: rows.skipped.length, ignored: rows.ignored, notApplicable: r.notApplicable }
  }

  const defs = pro ? DIMENSIONS : DIMENSIONS.filter((d) => d.tier === 'free')
  const dimensions: ReportDimension[] = defs.map((def) => {
    const mine = entries.filter((e) => e.dimension === def.id)
    const list = mine.map((e) => e.check)
    const followed = count(list, 'followed')
    const notFollowed = count(list, 'not-followed')
    const uncovered = count(list, 'uncovered')
    let notRun = count(list, 'not-checked')
    const notes = count(list, 'followed', true)
    const notChecked = [...(notRunByDim.get(def.id)?.values() ?? [])]
    let rulebookChecks: number | undefined
    if (rulebookMissing) {
      rulebookChecks = opts.rulebookChecks?.[def.id]
      notChecked.push({ reason: REASON.rulebookNotLoaded, checks: rulebookChecks ?? 0 })
      notRun += rulebookChecks ?? 0
    }
    const checked = followed + notFollowed
    const total = checked + uncovered + notRun
    const capped = mine.some((e) => e.finding?.shown === true && e.finding.severity === 'high' && e.finding.status === 'not-followed')
    const r = rate({ followed, checked, total }, o, capped)
    // A Pro area whose rulebook is not loaded has nothing rated: its code checks (if any) never stand in for the rows.
    const unrated = rulebookMissing && (def.tier === 'pro' || total === 0)
    return {
      id: def.id, number: DIMENSIONS.indexOf(def) + 1, name: def.name, tier: def.tier, checked, followed, notFollowed, uncovered, notRun, notes, total,
      rating: unrated ? null : r.rating,
      ...(unrated ? { notRatedReason: REASON.rulebookNotLoaded } : r.reason !== undefined ? { notRatedReason: r.reason } : {}),
      notChecked, ...(rulebookChecks !== undefined ? { rulebookChecks } : {}), checks: list,
    }
  })

  const findings = entries
    .flatMap((e) => (e.finding && defs.some((d) => d.id === e.dimension) ? [e.finding] : []))
    .sort((a, b) => DIMENSIONS.findIndex((d) => d.id === a.dimension) - DIMENSIONS.findIndex((d) => d.id === b.dimension) || SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))

  const before = new Set(input.lastRun?.findingIds ?? [])
  for (const f of findings) f.state = f.ids.some((id) => before.has(id)) || before.has(f.id) ? 'still-open' : 'new'
  const now = new Set(findings.flatMap((f) => f.ids))
  const lastRun = input.lastRun ? { at: safeName(input.lastRun.at), fixed: [...before].filter((id) => !now.has(id)).map((id) => safeName(id)).sort() } : null

  const proAreas = DIMENSIONS.filter((d) => d.tier === 'pro').length
  return {
    version: 1,
    tier: input.tier,
    options: { threshold: o.threshold, minSample: o.minSample, minCoverage: o.minCoverage, highCap: o.highCap },
    dimensions,
    findings,
    upgrade: pro ? null : { areas: proAreas, ...(opts.proChecks !== undefined ? { checks: opts.proChecks } : {}) },
    changes: input.changes ? { state: input.changes.state, headlines: input.changes.headlines.length, quiet: input.changes.quiet.count } : null,
    rows: rowCounts,
    lastRun,
    ...(opts.version !== undefined ? { appVersion: safeName(opts.version, 20) } : {}),
  }
}

export type { Basis }
