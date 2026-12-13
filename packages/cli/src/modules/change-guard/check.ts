/**
 * change-guard/check.ts: the setup now against the approved lock -> one result, and its plain lines.
 *
 * A lock that is missing, unreadable or tampered is reported as exactly that, never as "all quiet". Layout of the table is
 * not decided here: `renderLines` returns plain lines only.
 */
import { detectChanges } from './diff.js'
import { readLock } from './lock.js'
import type { CellFacts, ChangeReport, SetupFacts } from './types.js'

export type CheckResult =
  | { state: 'lock-missing' }
  | { state: 'lock-unreadable'; why: string }
  | { state: 'lock-tampered'; why: string }
  | { state: 'quiet'; approvedAt: string; surfaces: number }
  | { state: 'changes'; report: ChangeReport }

export function checkSetup(facts: SetupFacts, opts: { dir?: string } = {}): CheckResult {
  const read = readLock(opts.dir)
  if (read.state === 'missing') return { state: 'lock-missing' }
  if (read.state === 'unreadable') return { state: 'lock-unreadable', why: read.why }
  if (read.state === 'tampered') return { state: 'lock-tampered', why: read.why }
  const report = detectChanges(read.lock, facts)
  if (report.state === 'quiet') return { state: 'quiet', approvedAt: report.approvedAt, surfaces: report.surfaces }
  return { state: 'changes', report }
}

/** The honest limit of the lock: a program that can run code as you, or write outside the project, can also rewrite it. Only said when that is true here. */
export const REWRITE_LINE = 'an agent here can run programs or write outside the project without asking, so it could rewrite this lock'

export function lockRewriteLine(facts: SetupFacts): string | null {
  const open = (c: CellFacts): boolean => c.judged && !c.sandboxed && (c.value === 'silent' || c.value === 'a model decides')
  const exposed = facts.agents.some((a) => open(a.cells.runPrograms) || open(a.cells.writeOutsideProject))
  return exposed ? REWRITE_LINE : null
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** `14 Dec`; with the year when it is not the current one. */
export function shortDate(iso: string, now: Date = new Date()): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const day = `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`
  return d.getUTCFullYear() === now.getUTCFullYear() ? day : `${day} ${d.getUTCFullYear()}`
}

export const APPROVE_HINT = 'Approve: shipguard agents approve'

export function renderLines(result: CheckResult, now: Date = new Date()): string[] {
  switch (result.state) {
    case 'lock-missing':
      return ['no approved setup yet: nothing to compare with', APPROVE_HINT]
    case 'lock-unreadable':
      return [`the approved setup cannot be read (${result.why}): changes cannot be checked`, APPROVE_HINT]
    case 'lock-tampered':
      return [`the approved setup was changed outside ShipGuard (${result.why}): changes cannot be trusted`, APPROVE_HINT]
    case 'quiet':
      return [`all quiet, ${result.surfaces} surfaces, approved ${shortDate(result.approvedAt, now)}`]
    case 'changes': {
      const r = result.report
      const since = `since you approved on ${shortDate(r.approvedAt, now)}`
      const lines: string[] = []
      if (r.headlines.length > 0) lines.push(`${r.headlines.length} ${r.headlines.length === 1 ? 'change' : 'changes'} ${since}`)
      else lines.push(`no new way to run code ${since}`)
      for (const h of r.headlines) lines.push(h.text)
      for (const c of r.cellChanges) lines.push(c.text)
      if (r.quiet.count > 0) lines.push(`${r.quiet.count} quiet ${r.quiet.count === 1 ? 'change' : 'changes'} (text edits, version bumps, narrower rules)`)
      lines.push(`${r.unchanged} other items unchanged`)
      lines.push(APPROVE_HINT)
      return lines
    }
  }
}
