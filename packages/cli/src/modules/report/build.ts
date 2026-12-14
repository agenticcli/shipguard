/**
 * report/build.ts: facts and rows in, report out. Pure: no file is read, nothing is printed or sent.
 *
 * What is counted, per area, one count per distinct best practice:
 *   followed     a check ran at or above the confidence threshold and the practice holds
 *   not followed a check ran at or above the confidence threshold and the practice does not hold (a listed finding)
 *   uncovered    the check's confidence is under the threshold: it is neither followed nor not followed. A firing one is kept in
 *                the findings file with shown false.
 *   not checked  the check could not run (a fixed reason); it counts in the total and never in what ran
 * Every check starts at a named confidence (100 for a direct read, a named percent for a pattern); an eval measure replaces it.
 * The rating is floor(10 x followed / checked), where checked = followed + not followed. An area is not rated only when
 * nothing in it could be checked (minCoverage can raise that bar). There is no overall rating.
 */
import { NOT_APPLICABLE_REASONS, type RowShape } from '../fact-rows/engine.js'
import { codeChecks, type CodeCheck, type InfoLine } from './checks.js'
import { confidenceOf, type Basis } from './confidence.js'
import { CHECK_START_CONFIDENCE, HIGH_CAP, MIN_COVERAGE, PATTERN_START_CONFIDENCE, RATING_MAX, REASON, THRESHOLD } from './constants.js'
import { DIMENSIONS, dimensionDef, dimensionOfRow, rowBasis } from './dimensions.js'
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

type Resolved = Required<Pick<NonNullable<ReportInput['options']>, 'threshold' | 'minCoverage'>> & { highCap: number | null }

function fromCode(c: CodeCheck, o: Resolved, measures: NonNullable<NonNullable<ReportInput['options']>['measures']>): { entry: Entry; notChecked?: { reason: string; file?: string } } {
  const check: ReportCheck = { id: c.id, practice: c.practice, status: 'followed' }
  if (c.note === true) return { entry: { check: { ...check, note: true }, dimension: c.dimension } }
  if (!c.ran) {
    check.status = 'not-checked'
    check.reason = c.reason!
    return { entry: { check, dimension: c.dimension }, notChecked: { reason: c.reason!, ...(c.file !== undefined ? { file: c.file } : {}) } }
  }
  // Every check that ran counts. Only a confidence under the threshold makes it uncovered.
  const conf = confidenceOf(c.basis, measures[c.id], { threshold: o.threshold, start: CHECK_START_CONFIDENCE[c.id] ?? PATTERN_START_CONFIDENCE })
  check.status = !conf.shown ? 'uncovered' : c.hit ? 'not-followed' : 'followed'
  if (conf.reason) check.reason = conf.reason
  if (!c.hit) return { entry: { check, dimension: c.dimension } }
  return {
    entry: {
      check, dimension: c.dimension,
      finding: {
        id: c.id, ids: [c.id], dimension: c.dimension, practice: c.practice, title: c.hit.title,
        status: conf.shown ? 'not-followed' : 'uncovered', severity: c.hit.severity, confidence: conf.confidence, confidenceBasis: conf.confidenceBasis, ...(conf.sample !== undefined ? { sample: conf.sample } : {}), shown: conf.shown,
        ...(conf.reason ? { reason: conf.reason } : {}), fix: c.hit.fix, evidence: c.hit.evidence, state: 'new', source: 'code',
      },
    },
  }
}

/** Where a row's evidence sits, so two rows that read the same value are one best practice. */
function rowEvidence(row: RowShape & { evidence?: string }): { path: string; key?: string } {
  if (row.packageName !== undefined) return { path: safeName(row.evidence ?? row.packageName) }
  if (row.match) return { path: safeName(row.agent), key: safeName(`${row.match.kind}${row.match.key !== undefined ? `:${row.match.key}` : ''}`) }
  return { path: safeName(row.agent), ...(row.axis !== undefined ? { key: row.axis } : {}) }
}

interface Group { dimension: DimensionId; ev: { path: string; key?: string }; rows: ReportOpenRow[]; hasOpen: boolean }

/**
 * How sure a row is: the confidence the row carries, else 100 for a direct read and the starting percent for a pattern.
 * A direct row may carry a lower measured number; a pattern row never says 100 (that is not a measure).
 */
function rowConfidence(r: ReportOpenRow, threshold: number): ReturnType<typeof confidenceOf> {
  const basis = rowBasis(r)
  const c = r.confidence
  if (basis === 'direct' && typeof c === 'number' && Number.isInteger(c) && c >= 1 && c < 100) {
    return confidenceOf('pattern', { confidence: c, ...(r.sample !== undefined ? { sample: r.sample } : {}) }, { threshold })
  }
  return confidenceOf(basis, { confidence: c, sample: r.sample }, { threshold })
}

/** The key that makes rows one best practice: the practice the rows name, else the place their evidence sits. */
function groupKey(d: DimensionId, row: RowShape & { evidence?: string }): string {
  if (row.practice !== undefined) return `${d}\u0000practice\u0000${row.practice}`
  const ev = rowEvidence(row)
  return `${d}\u0000${ev.path}\u0000${ev.key ?? ''}`
}

const byId = (a: { id: string }, b: { id: string }): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

/**
 * The plain name of a served row's practice: its title, else its advisory text, else the package name (a package row), else a plain line
 * from its area. Never the raw fact key the row matched on.
 */
function rowName(r: ReportOpenRow, d: DimensionId): string {
  const served = safeServed(r.title, 120) ?? safeServed(r.advisory?.text)
  if (served !== null) return served
  return r.packageName !== undefined ? safeName(r.evidence ?? r.packageName) : `A setting under ${dimensionDef(d).name}`
}

/** The row that names a group: the first one that carries a title, else the first one. */
const namingRow = (rows: ReportOpenRow[]): ReportOpenRow => rows.find((r) => safeServed(r.title, 120) !== null) ?? rows[0]!

/** One group of rows with the same evidence becomes one best practice: one check, and one finding when it is not followed. */
function groupEntry(g: Group, o: Resolved): Entry {
  const rows = [...g.rows].sort(byId)
  const ids = rows.map((r) => r.id)
  const open = rows.filter((r) => r.status === 'open')
  const rated = (open.length > 0 ? open : rows).filter((r) => r.severity !== undefined)
  const text = rowName(namingRow(rows), g.dimension)
  // A row with no severity is a note: it is not a finding, and it does not count as followed.
  if (rated.length === 0) return { dimension: g.dimension, check: { id: ids[0]!, practice: text, status: 'followed', note: true } }

  // The best-measured row decides how sure the group is: the evidence is the same, so one trusted row is enough.
  // A direct row starts at 100 and a pattern row at the starting percent; a number the row carries replaces it.
  const scored = rated.map((r) => ({ r, conf: rowConfidence(r, o.threshold) }))
  scored.sort((a, b) => Number(b.conf.shown) - Number(a.conf.shown) || b.conf.confidence - a.conf.confidence || byId(a.r, b.r))
  const best = scored[0]!.conf
  const practice = rowName(namingRow(rated), g.dimension)
  if (open.length === 0) {
    const check: ReportCheck = { id: ids[0]!, practice, status: best.shown ? 'followed' : 'uncovered', ...(best.reason ? { reason: best.reason } : {}) }
    return { dimension: g.dimension, check }
  }
  const severity = rated.reduce<Severity>((s, r) => (SEVERITY_ORDER[r.severity!] < SEVERITY_ORDER[s] ? r.severity! : s), rated[0]!.severity!)
  const withFix = rated.find((r) => safeServed(r.fix) !== null)
  const url = rated.map((r) => r.vendorDoc?.url).find((u): u is string => typeof u === 'string' && u.startsWith('https://'))
  const status = best.shown ? 'not-followed' : 'uncovered'
  const finding: ReportFinding = {
    id: ids[0]!, ids, dimension: g.dimension, practice, title: practice, status, severity, confidence: best.confidence, confidenceBasis: best.confidenceBasis,
    ...(best.sample !== undefined ? { sample: best.sample } : {}), shown: best.shown,
    ...(best.reason ? { reason: best.reason } : {}), fix: withFix ? safeServed(withFix.fix) : null, ...(url ? { docUrl: url } : {}),
    evidence: g.ev, state: 'new', source: 'row',
  }
  return { dimension: g.dimension, finding, check: { id: ids[0]!, practice, status, ...(best.reason ? { reason: best.reason } : {}) } }
}

function rowEntries(rows: NonNullable<Extract<ReportInput['rows'], object>>, o: Resolved): { entries: Entry[]; notChecked: Map<DimensionId, number>; notApplicable: number } {
  const entries: Entry[] = []
  const notChecked = new Map<DimensionId, number>()
  let notApplicable = 0
  const groups = new Map<string, Group>()

  // Rows that name the same practice, or else read the same evidence, are one best practice, whether they are open or clear.
  for (const r of [...rows.open, ...rows.clear]) {
    const d = dimensionOfRow(r)
    if (d === 'changes') continue
    const k = groupKey(d, r)
    const g = groups.get(k) ?? { dimension: d, ev: rowEvidence(r), rows: [], hasOpen: false }
    g.rows.push(r)
    if (r.status === 'open') g.hasOpen = true
    groups.set(k, g)
  }
  const skippedSeen = new Set<string>()
  for (const r of rows.skipped) {
    const d = dimensionOfRow(r)
    if (d === 'changes') continue
    if ((NOT_APPLICABLE_REASONS as readonly string[]).includes(r.reason)) { notApplicable++; continue }
    const k = groupKey(d, r)
    // A fact that another row did read is not "not read"; the same fact skipped twice is one practice not checked.
    if (groups.has(k) || skippedSeen.has(k)) continue
    skippedSeen.add(k)
    entries.push({ dimension: d, check: { id: r.id, practice: safeName(r.id), status: 'not-checked', reason: REASON.factNotRead } })
    notChecked.set(d, (notChecked.get(d) ?? 0) + 1)
  }
  for (const g of groups.values()) entries.push(groupEntry(g, o))
  return { entries, notChecked, notApplicable }
}

const count = (list: ReportCheck[], s: CheckStatus, notes = false): number => list.filter((c) => c.status === s && (c.note === true) === notes).length

function rate(d: { followed: number; checked: number; uncovered: number; notRun: number; total: number }, o: Resolved, capped: boolean, noChecks = 'no checks here'): { rating: number | null; reason?: string } {
  if (d.total === 0) return { rating: null, reason: noChecks }
  const lowConfidence = `${d.uncovered} of ${d.total} checks under the confidence threshold`
  if (d.checked === 0) return { rating: null, reason: d.uncovered > 0 && d.uncovered >= d.notRun ? lowConfidence : 'no check ran' }
  if (d.checked / d.total < o.minCoverage) return { rating: null, reason: `fewer than ${Math.round(o.minCoverage * 100)}% of the checks ran` }
  const raw = Math.floor((RATING_MAX * d.followed) / d.checked)
  return { rating: capped && o.highCap !== null ? Math.min(raw, o.highCap) : raw }
}

export function buildReport(input: ReportInput): Report {
  const opts = input.options ?? {}
  const o: Resolved = { threshold: opts.threshold ?? THRESHOLD, minCoverage: opts.minCoverage ?? MIN_COVERAGE, highCap: opts.highCap === undefined ? HIGH_CAP : opts.highCap }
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
    rowCounts = { open: rows.open.length, clear: rows.clear.length, skipped: rows.skipped.length, ignored: rows.ignored, notApplicable: r.notApplicable, ...(rows.overCap !== undefined && rows.overCap > 0 ? { overCap: rows.overCap } : {}) }
  }

  const defs = pro ? DIMENSIONS : DIMENSIONS.filter((d) => d.tier === 'free')
  const { agents: seenAgents, servers: seenServers } = input.localFacts
  const noAgentSetup = seenAgents.length === 0 && seenServers.servers.length === 0 && seenServers.hooks.length === 0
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
    // A Pro area with no row and no check here: the rulebook did load (a run without it is "rulebook not loaded" below) and has nothing for this area.
    const r = rate({ followed, checked, uncovered, notRun, total }, o, capped, def.tier === 'pro' ? REASON.noChecksLoaded : undefined)
    // What the rating would be with every listed high-severity practice followed: the same rule, no cap, a pure derivation.
    const high = mine.filter((e) => e.finding?.shown === true && e.finding.severity === 'high' && e.finding.status === 'not-followed').length
    const afterHigh = rate({ followed: followed + high, checked, uncovered, notRun, total }, o, false).rating
    // A Pro area whose rulebook is not loaded has nothing rated: its code checks (if any) never stand in for the rows.
    const unrated = rulebookMissing && (def.tier === 'pro' || total === 0)
    // A rating rests on what was really checked. A file that could not be read does not hold the rating: the checks that ran
    // are rated and the unread part is listed as not checked, with its reason. An area is not rated only when nothing in it
    // could be checked, or when there is no agent setup at all and the area found nothing (a rating of nothing).
    const nothingThere = def.tier === 'free' && noAgentSetup && mine.every((e) => e.finding === undefined)
    const held = unrated || r.rating === null ? null : nothingThere ? REASON.noAgentSetUp : null
    const noRating = unrated || held !== null
    return {
      id: def.id, number: DIMENSIONS.indexOf(def) + 1, name: def.name, tier: def.tier, checked, followed, notFollowed, uncovered, notRun, notes, total,
      rating: noRating ? null : r.rating,
      ...(unrated ? { notRatedReason: REASON.rulebookNotLoaded } : held !== null ? { notRatedReason: held } : r.reason !== undefined ? { notRatedReason: r.reason } : {}),
      notChecked, ...(rulebookChecks !== undefined ? { rulebookChecks } : {}), checks: list,
      high, ifHighFixed: noRating ? null : afterHigh,
    }
  })

  const findings = entries
    .flatMap((e) => (e.finding && defs.some((d) => d.id === e.dimension) ? [e.finding] : []))
    .sort((a, b) => DIMENSIONS.findIndex((d) => d.id === a.dimension) - DIMENSIONS.findIndex((d) => d.id === b.dimension) || SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))

  const before = new Set(input.lastRun?.findingIds ?? [])
  for (const f of findings) f.state = f.ids.some((id) => before.has(id)) || before.has(f.id) ? 'still-open' : 'new'
  const now = new Set(findings.flatMap((f) => f.ids))
  const lastRun = input.lastRun ? { at: safeName(input.lastRun.at), fixed: [...before].filter((id) => !now.has(id)).map((id) => safeName(id)).sort() } : null

  return {
    version: 1,
    tier: input.tier,
    options: { threshold: o.threshold, minCoverage: o.minCoverage, highCap: o.highCap },
    dimensions,
    findings,
    upgrade: pro ? null : { ...(opts.proAreas !== undefined ? { areas: opts.proAreas } : {}), ...(opts.proChecks !== undefined ? { checks: opts.proChecks } : {}) },
    changes: input.changes ? { state: input.changes.state, headlines: input.changes.headlines.length, quiet: input.changes.quiet.count } : null,
    rows: rowCounts,
    lastRun,
    ...(opts.version !== undefined ? { appVersion: safeName(opts.version, 20) } : {}),
  }
}

export type { Basis }
