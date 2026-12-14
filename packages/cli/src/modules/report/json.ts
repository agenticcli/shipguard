/**
 * report/json.ts: the report as the findings file for the user's own coding agent. Copied field by field, so nothing outside
 * the published shape can reach the output.
 */
import { JSON_ABOUT, JSON_VALIDATE_WITH } from './constants.js'
import type { Report, ReportCheck, ReportDimension, ReportFinding } from './types.js'

export interface ReportJson {
  version: 1
  about: string
  validateWith: string
  tier: Report['tier']
  appVersion?: string
  options: Report['options']
  dimensions: ReportJsonDimension[]
  /** Written only when served checks were part of the run: where the fix guidance for them is printed. */
  paidChecks?: string
  findings: ReportJsonFinding[]
  upgrade: Report['upgrade']
  changes: Report['changes']
  rows: Report['rows']
  lastRun: Report['lastRun']
}

/** A finding as written to disk: for a served check the text fields are left out (see `reportForDisk`). */
export type ReportJsonFinding = Omit<ReportFinding, 'practice' | 'title' | 'fix' | 'docUrl'> & Partial<Pick<ReportFinding, 'practice' | 'title' | 'fix' | 'docUrl'>>

/** A check as written to disk may be reduced to its id and status (see `reportForDisk`). */
export type ReportJsonCheck = Pick<ReportCheck, 'id' | 'status'> & Partial<Omit<ReportCheck, 'id' | 'status'>>
export type ReportJsonDimension = Omit<ReportDimension, 'checks' | 'high' | 'ifHighFixed'> & { checks: ReportJsonCheck[] }

const finding = (f: ReportFinding): ReportFinding => ({
  id: f.id, ids: [...f.ids], dimension: f.dimension, practice: f.practice, title: f.title, status: f.status, severity: f.severity,
  confidence: f.confidence, confidenceBasis: f.confidenceBasis, ...(f.sample !== undefined ? { sample: f.sample } : {}), shown: f.shown, ...(f.reason ? { reason: f.reason } : {}), fix: f.fix, ...(f.docUrl ? { docUrl: f.docUrl } : {}),
  evidence: { path: f.evidence.path, ...(f.evidence.key !== undefined ? { key: f.evidence.key } : {}) }, state: f.state, source: f.source,
})

const dimension = (d: ReportDimension): ReportJsonDimension => ({
  id: d.id, number: d.number, name: d.name, tier: d.tier, checked: d.checked, followed: d.followed, notFollowed: d.notFollowed,
  uncovered: d.uncovered, notRun: d.notRun, notes: d.notes, total: d.total, rating: d.rating,
  ...(d.notRatedReason !== undefined ? { notRatedReason: d.notRatedReason } : {}),
  notChecked: d.notChecked.map((n) => ({ reason: n.reason, ...(n.file !== undefined ? { file: n.file } : {}), checks: n.checks })),
  ...(d.rulebookChecks !== undefined ? { rulebookChecks: d.rulebookChecks } : {}),
  checks: d.checks.map((c) => ({ id: c.id, practice: c.practice, status: c.status, ...(c.reason !== undefined ? { reason: c.reason } : {}), ...(c.note ? { note: true } : {}) })),
})

/** Written in the findings file when served checks were part of the run. */
export const PAID_CHECKS_NOTE =
  'Fix guidance for the paid checks in this file is not stored on disk. Run `shipguard agents --json` to print it (standard output only).'

/**
 * The report as it is stored in the findings file. Paid rules are never kept on disk: a served check is written without
 * its served text (title, practice, fix, advisory and document link), whatever its status. What stays is its id, area,
 * status, severity, confidence and basis, and the evidence from the person's own setup (which file, which key). A served
 * check that is followed, clear, skipped, ignored or below the threshold is its id and status only. Checks that come from
 * the public code stay in full. `servedIds` are the ids of every served row this run.
 */
export function reportForDisk(json: ReportJson, servedIds: ReadonlySet<string>): ReportJson {
  const served = (id: string): boolean => servedIds.has(id)
  return {
    ...json,
    ...(servedIds.size > 0 ? { paidChecks: PAID_CHECKS_NOTE } : {}),
    dimensions: json.dimensions.map((d) => ({
      ...d,
      checks: d.checks.map((c) => (served(c.id) ? { id: c.id, status: c.status } : c)),
    })),
    findings: json.findings
      .filter((f) => !(f.source === 'row' && f.status !== 'not-followed'))
      .map((f): ReportJsonFinding => (f.source !== 'row' ? f : {
        id: f.id, ids: f.ids, dimension: f.dimension, status: f.status, severity: f.severity, confidence: f.confidence,
        confidenceBasis: f.confidenceBasis, ...(f.sample !== undefined ? { sample: f.sample } : {}), shown: f.shown,
        ...(f.reason ? { reason: f.reason } : {}), evidence: f.evidence, state: f.state, source: f.source,
      })),
  }
}

export function reportJson(report: Report): ReportJson {
  return {
    version: 1,
    about: JSON_ABOUT,
    validateWith: JSON_VALIDATE_WITH,
    tier: report.tier,
    ...(report.appVersion !== undefined ? { appVersion: report.appVersion } : {}),
    options: { ...report.options },
    dimensions: report.dimensions.map(dimension),
    findings: report.findings.map(finding),
    upgrade: report.upgrade ? { ...report.upgrade } : null,
    changes: report.changes ? { ...report.changes } : null,
    rows: report.rows ? { ...report.rows } : null,
    lastRun: report.lastRun ? { at: report.lastRun.at, fixed: [...report.lastRun.fixed] } : null,
  }
}
