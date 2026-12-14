/**
 * report/build.ts: facts and rows in, report out. Pure: no file is read, nothing is printed or sent.
 *
 * What is counted, per area, one count per distinct best practice:
 *   followed     a check ran and the practice holds
 *   not followed a check ran and the practice does not hold (a listed finding)
 *   uncovered    a served row at low confidence (under 50): listed, never counted as followed or not followed. A Free check at low
 *                confidence is still counted. A check nobody has measured is medium and is counted.
 *   not checked  the check could not run (a fixed reason); it counts in the total and never in what ran
 *   note         something that fired and is worth saying (a Free note, or a served row with no severity): shown by its words, listed
 *                in the findings and in the saved file as a note, and never counted as followed or not followed
 * Confidence is the Wilson lower bound of verified examples, from the levels file (Free checks) or the row's own `confidence`
 * (served rows); see confidence.ts.
 * The rating is floor(10 x followed / checked), where checked = followed + not followed. An area is not rated only when
 * nothing in it could be checked. No cap, no coverage floor. There is no overall rating.
 */
import { NOT_APPLICABLE_REASONS, type RowShape } from '../fact-rows/engine.js'
import { codeChecks, type CodeCheck, type InfoLine } from './checks.js'
import { byConfidence, confidenceOf, type Confidence } from './confidence.js'
import { HIGH_FROM, MEDIUM_FROM, RATING_MAX, REASON } from './constants.js'
import { DIMENSIONS, dimensionDef, dimensionOfRow } from './dimensions.js'
import { SHIPPED_LEVELS } from './levels.js'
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

type Levels = NonNullable<NonNullable<ReportInput['options']>['levels']>

/** The confidence fields of a finding: the word always, the number and its sample only when something was measured. */
const confidenceFields = (c: Confidence): Pick<ReportFinding, 'confidenceLevel' | 'confidence' | 'sample'> => ({
  confidenceLevel: c.level, ...(c.percent !== undefined ? { confidence: c.percent } : {}), ...(c.sample !== undefined ? { sample: c.sample } : {}),
})

/** The level a check carries for the screen. */
const checkConf = (c: Confidence): Pick<ReportCheck, 'confidenceLevel' | 'confidence'> => ({ confidenceLevel: c.level, ...(c.percent !== undefined ? { confidence: c.percent } : {}) })

/** Free checks are always counted, whatever their confidence; each takes the measure the levels file holds for its id. */
function fromCode(c: CodeCheck, levels: Levels): { entry: Entry; notChecked?: { reason: string; file?: string } } {
  const check: ReportCheck = { id: c.id, practice: c.practice, status: 'followed', ...checkConf(confidenceOf(levels[c.id])) }
  // A note is a Free check that said something: it is its own status, never "followed", and it is not counted.
  if (c.note === true) return { entry: { check: { ...check, status: 'note', note: true }, dimension: c.dimension } }
  if (!c.ran) {
    check.status = 'not-checked'
    check.reason = c.reason!
    return { entry: { check, dimension: c.dimension }, notChecked: { reason: c.reason!, ...(c.file !== undefined ? { file: c.file } : {}) } }
  }
  check.status = c.hit ? 'not-followed' : 'followed'
  if (!c.hit) return { entry: { check, dimension: c.dimension } }
  return {
    entry: {
      check, dimension: c.dimension,
      finding: {
        id: c.id, ids: [c.id], dimension: c.dimension, practice: c.practice, title: c.hit.title,
        status: 'not-followed', severity: c.hit.severity, ...confidenceFields(confidenceOf(levels[c.id])),
        fix: c.hit.fix, evidence: c.hit.evidence, state: 'new', source: 'code',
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

/** How sure a row is: the confidence the row carries (0 to 99), else not yet measured (medium, no number). */
const rowConfidence = (r: ReportOpenRow): Confidence => confidenceOf(r.confidence !== undefined ? { percent: r.confidence } : undefined)

/** A served row at low confidence is listed and not counted. */
const LOW_REASON = 'low confidence: listed, not counted'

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

/** One group of rows with the same evidence becomes one best practice: one check, and one finding when it is not followed. A note that did not fire is nothing (null). */
function groupEntry(g: Group): Entry | null {
  const rows = [...g.rows].sort(byId)
  const ids = rows.map((r) => r.id)
  const open = rows.filter((r) => r.status === 'open')
  const rated = (open.length > 0 ? open : rows).filter((r) => r.severity !== undefined)
  const text = rowName(namingRow(rows), g.dimension)
  // A row with no severity is a note: it is not a finding, and it is never counted as followed or not followed. It is shown only when it
  // fired (a row is open); a clear note has nothing to say.
  if (rated.length === 0) return open.length > 0 ? { dimension: g.dimension, check: { id: ids[0]!, practice: text, status: 'note', note: true } } : null

  // The best-measured row decides how sure the group is: the evidence is the same, so one trusted row is enough.
  const scored = rated.map((r) => ({ r, conf: rowConfidence(r) }))
  scored.sort((a, b) => byConfidence(a.conf, b.conf) || byId(a.r, b.r))
  const best = scored[0]!.conf
  const counted = best.level !== 'low'
  const practice = rowName(namingRow(rated), g.dimension)
  if (open.length === 0) {
    const check: ReportCheck = { id: ids[0]!, practice, status: counted ? 'followed' : 'uncovered', ...checkConf(best), ...(counted ? {} : { reason: LOW_REASON }) }
    return { dimension: g.dimension, check }
  }
  const severity = rated.reduce<Severity>((s, r) => (SEVERITY_ORDER[r.severity!] < SEVERITY_ORDER[s] ? r.severity! : s), rated[0]!.severity!)
  const withFix = rated.find((r) => safeServed(r.fix) !== null)
  const url = rated.map((r) => r.vendorDoc?.url).find((u): u is string => typeof u === 'string' && u.startsWith('https://'))
  const status = counted ? 'not-followed' : 'uncovered'
  const finding: ReportFinding = {
    id: ids[0]!, ids, dimension: g.dimension, practice, title: practice, status, severity, ...confidenceFields(best),
    fix: withFix ? safeServed(withFix.fix) : null, ...(url ? { docUrl: url } : {}),
    evidence: g.ev, state: 'new', source: 'row',
  }
  return { dimension: g.dimension, finding, check: { id: ids[0]!, practice, status, ...checkConf(best), ...(counted ? {} : { reason: LOW_REASON }) } }
}

function rowEntries(rows: NonNullable<Extract<ReportInput['rows'], object>>): { entries: Entry[]; notChecked: Array<{ dimension: DimensionId; reason: string }>; notApplicable: number } {
  const entries: Entry[] = []
  const notChecked: Array<{ dimension: DimensionId; reason: string }> = []
  let notApplicable = 0
  const groups = new Map<string, Group>()

  // Rows that name the same practice, or else read the same evidence, are one best practice, whether they are open or clear.
  for (const r of [...rows.open, ...rows.clear]) {
    const d = dimensionOfRow(r)
    const k = groupKey(d, r)
    const g = groups.get(k) ?? { dimension: d, ev: rowEvidence(r), rows: [], hasOpen: false }
    g.rows.push(r)
    if (r.status === 'open') g.hasOpen = true
    groups.set(k, g)
  }
  const skippedSeen = new Set<string>()
  // A practice whose skipped rows are all notes (no severity) is a note: notes are never counted, so it adds nothing.
  const ratedSkips = new Set<string>()
  for (const r of rows.skipped) {
    if (r.severity !== undefined) ratedSkips.add(groupKey(dimensionOfRow(r), r))
  }
  for (const r of rows.skipped) {
    const d = dimensionOfRow(r)
    if ((NOT_APPLICABLE_REASONS as readonly string[]).includes(r.reason)) { notApplicable++; continue }
    const k = groupKey(d, r)
    if (!ratedSkips.has(k)) continue
    // A fact that another row did read is not "not read"; the same fact skipped twice is one practice not checked.
    if (groups.has(k) || skippedSeen.has(k)) continue
    skippedSeen.add(k)
    // The engine's own reason (fact, mode or version not read) is what the line says.
    const reason = `skipped: ${r.reason}`
    entries.push({ dimension: d, check: { id: r.id, practice: safeName(r.id), status: 'not-checked', reason } })
    notChecked.push({ dimension: d, reason })
  }
  for (const g of groups.values()) {
    const e = groupEntry(g)
    if (e !== null) entries.push(e)
  }
  return { entries, notChecked, notApplicable }
}

const count = (list: ReportCheck[], s: CheckStatus): number => list.filter((c) => c.status === s).length

function rate(d: { followed: number; checked: number; uncovered: number; notRun: number; total: number }, noChecks = 'no checks here'): { rating: number | null; reason?: string } {
  if (d.total === 0) return { rating: null, reason: noChecks }
  const lowConfidence = `${d.uncovered} of ${d.total} checks at low confidence, not counted`
  if (d.checked === 0) return { rating: null, reason: d.uncovered > 0 && d.uncovered >= d.notRun ? lowConfidence : 'no check ran' }
  return { rating: Math.floor((RATING_MAX * d.followed) / d.checked) }
}

export function buildReport(input: ReportInput): Report {
  const opts = input.options ?? {}
  const levels = opts.levels ?? SHIPPED_LEVELS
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
    const r = fromCode(c, levels)
    entries.push(r.entry)
    if (r.notChecked) addNotChecked(c.dimension, r.notChecked.reason, r.notChecked.file, 1)
  }
  const infoLines: InfoLine[] = info
  for (const i of infoLines) addNotChecked(i.dimension, i.reason, i.file, 0)

  let rowCounts: Report['rows'] = null
  const rows = pro && typeof input.rows === 'object' && input.rows !== null ? input.rows : null
  const rulebookMissing = pro && rows === null
  if (rows) {
    const r = rowEntries(rows)
    entries.push(...r.entries)
    for (const n of r.notChecked) addNotChecked(n.dimension, n.reason, undefined, 1)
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
    const notes = count(list, 'note')
    const notChecked = [...(notRunByDim.get(def.id)?.values() ?? [])]
    let rulebookChecks: number | undefined
    if (rulebookMissing) {
      rulebookChecks = opts.rulebookChecks?.[def.id]
      notChecked.push({ reason: REASON.rulebookNotLoaded, checks: rulebookChecks ?? 0 })
      notRun += rulebookChecks ?? 0
    }
    const checked = followed + notFollowed
    const total = checked + uncovered + notRun
    // A Pro area with no row and no check here: the rulebook did load (a run without it is "rulebook not loaded" below) and has nothing for this area.
    const r = rate({ followed, checked, uncovered, notRun, total }, def.tier === 'pro' ? REASON.noChecksLoaded : undefined)
    // What the rating would be with every listed high-severity practice followed: the same rule, a pure derivation.
    const high = mine.filter((e) => e.finding?.severity === 'high' && e.finding.status === 'not-followed').length
    const afterHigh = rate({ followed: followed + high, checked, uncovered, notRun, total }).rating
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
    options: { highFrom: HIGH_FROM, mediumFrom: MEDIUM_FROM },
    dimensions,
    findings,
    // The plan data says whether to show what Pro adds; the area count is the Pro areas this report names and lists, so the number
    // always equals the list beside it.
    upgrade: pro ? null : { ...(opts.proAreas !== undefined ? { areas: DIMENSIONS.filter((d) => d.tier === 'pro').length } : {}), ...(opts.proChecks !== undefined ? { checks: opts.proChecks } : {}) },
    changes: input.changes ? { state: input.changes.state, headlines: input.changes.headlines.length, quiet: input.changes.quiet.count } : null,
    rows: rowCounts,
    lastRun,
    ...(opts.version !== undefined ? { appVersion: safeName(opts.version, 20) } : {}),
  }
}
