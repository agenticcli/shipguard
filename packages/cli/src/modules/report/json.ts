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
  findings: ReportFinding[]
  upgrade: Report['upgrade']
  changes: Report['changes']
  rows: Report['rows']
  lastRun: Report['lastRun']
}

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

/**
 * The report as it is stored in the findings file. Paid rules are never kept on disk, so a served check that is followed,
 * clear, skipped, ignored or below the confidence threshold is written as its id and status only. A served check that is
 * not followed is a finding the person's own coding agent needs to fix the setup: it stays in full. Nothing else of the
 * rulebook is written. `servedIds` are the ids of every served row this run.
 */
export function reportForDisk(json: ReportJson, servedIds: ReadonlySet<string>): ReportJson {
  const served = (id: string): boolean => servedIds.has(id)
  return {
    ...json,
    dimensions: json.dimensions.map((d) => ({
      ...d,
      checks: d.checks.map((c) => (served(c.id) && c.status !== 'not-followed' ? { id: c.id, status: c.status } : c)),
    })),
    findings: json.findings.filter((f) => !(f.source === 'row' && f.status !== 'not-followed')),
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
