/**
 * change-guard/check.ts: the setup now against the approved lock -> one result, and its plain lines.
 *
 * A lock that is missing, unreadable or tampered is reported as exactly that, never as "all quiet". Layout of the table is
 * not decided here: `renderLines` returns plain lines only.
 */
import { homedir } from 'node:os'
import { getConfigDir } from '../../core/telemetry-config.js'
import { trimTrailingSlashes } from '../../utils/trim-slashes.js'
import { denyCoversFile } from '../agent-card/deny-match.js'
import { detectChanges } from './diff.js'
import { KEY_FILE, LOCK_FILE, keyCheckOf, loadSalt, projectIdOf, readLock } from './lock.js'
import type { AgentFacts, CellFacts, ChangeReport, SetupFacts } from './types.js'

export type CheckResult =
  | { state: 'lock-missing' }
  | { state: 'lock-unreadable'; why: string }
  | { state: 'lock-tampered'; why: string }
  /** Written by an older version of ShipGuard: fails safe, and says so. */
  | { state: 'lock-older'; why: string }
  /** A layout number this version does not know: not trusted, with its own line. */
  | { state: 'lock-unknown'; why: string }
  /** The lock is fine but the key file beside it is another one: never "no approved setup yet". */
  | { state: 'key-changed'; why: string }
  /** The lock is fine, but nothing was approved for this project yet: never "all quiet". */
  | { state: 'project-not-approved' }
  | { state: 'quiet'; approvedAt: string; surfaces: number }
  | { state: 'changes'; report: ChangeReport }

export function checkSetup(facts: SetupFacts, opts: { dir?: string } = {}): CheckResult {
  const read = readLock(opts.dir)
  if (read.state === 'missing') return { state: 'lock-missing' }
  if (read.state === 'unreadable') return { state: 'lock-unreadable', why: read.why }
  if (read.state === 'tampered') return { state: 'lock-tampered', why: read.why }
  if (read.state === 'older') return { state: 'lock-older', why: 'it was made by an older version of ShipGuard' }
  if (read.state === 'unknown-schema') return { state: 'lock-unknown', why: 'it has a layout this version of ShipGuard does not know' }
  // Without the key the stored hashes cannot be compared: report that, never "all quiet".
  const key = loadSalt(opts.dir)
  if (!key.ok) return { state: 'lock-unreadable', why: key.why }
  if (read.lock.keyCheck !== keyCheckOf(key.salt)) return { state: 'key-changed', why: 'the key file beside it changed' }
  const baseline = read.lock.projects[projectIdOf(key.salt, facts)]
  if (baseline === undefined) return { state: 'project-not-approved' }
  const report = detectChanges(baseline, facts, key.salt)
  if (report.state === 'quiet') return { state: 'quiet', approvedAt: report.approvedAt, surfaces: report.surfaces }
  return { state: 'changes', report }
}

/**
 * True when the deny rules of an agent close the write route to the lock: both of its files (the lock and its key file) are
 * covered by an `Edit` deny rule. How a rule is read (which tool, which path form in which settings layer, letter case) is
 * decided by the shared matcher (deny-match.ts); it answers yes, no or cannot tell, and anything but a plain "yes" leaves the
 * route open here, so the warning stays.
 */
function writeRouteClosed(a: AgentFacts, project: string | undefined, lockDir: string): boolean {
  const dir = trimTrailingSlashes(lockDir)
  const rules = a.denyRules.map((rule, i) => ({ rule, layer: a.denyLayers?.[i] ?? 'unplaced' }))
  return [LOCK_FILE, KEY_FILE].every((name) => {
    const where = { abs: `${dir}/${name}`, projectRoot: project ?? null, home: homedir() }
    return denyCoversFile(rules, where, process.platform) === 'yes'
  })
}

/**
 * The honest limit of the lock: a program that can run code as you, or write outside the project, can also rewrite it. Only
 * said when that is true here. It names what is open and uses the cell's own word: "without asking" when something is
 * silent, "when its model decides, not you" when only a model decides. A deny rule that names the lock folder closes the
 * write route (not the run-programs route, which can write anywhere).
 */
export function lockRewriteLine(facts: SetupFacts, lockDir: string = getConfigDir()): string | null {
  const open = (c: CellFacts): boolean => c.judged && !c.sandboxed && (c.value === 'silent' || c.value === 'a model decides')
  const run = facts.agents.map((a) => a.cells.runPrograms).filter(open)
  const write = facts.agents.filter((a) => !writeRouteClosed(a, facts.project, lockDir)).map((a) => a.cells.writeOutsideProject).filter(open)
  if (run.length === 0 && write.length === 0) return null
  const what = run.length > 0 && write.length > 0 ? 'run programs or write outside the project' : run.length > 0 ? 'run programs' : 'write outside the project'
  const how = [...run, ...write].some((c) => c.value === 'silent') ? 'without asking' : 'when its model decides, not you'
  return `an agent here can ${what} ${how}, so it could rewrite this lock`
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
    case 'lock-older':
      return ['the approved setup was made by an older version of ShipGuard: changes cannot be checked, approve again', APPROVE_HINT]
    case 'lock-unknown':
      return ['the approved setup has a layout this version of ShipGuard does not know (a newer version, or edited by hand): changes cannot be trusted, approve again', APPROVE_HINT]
    case 'key-changed':
      return ['the key file beside the approved setup changed: changes cannot be checked, approve the setup again', APPROVE_HINT]
    case 'project-not-approved':
      return ['no approved setup for this project yet: nothing to compare with', APPROVE_HINT]
    case 'quiet':
      return [`all quiet, ${result.surfaces} surfaces, approved ${shortDate(result.approvedAt, now)}`]
    case 'changes': {
      const r = result.report
      const since = `since you approved on ${shortDate(r.approvedAt, now)}`
      const lines: string[] = []
      // Headlines and widened cells are both changes that matter; a narrowed cell is listed below but not counted.
      const count = r.headlines.length + r.cellChanges.filter((c) => c.widened).length
      if (count > 0) lines.push(`${count} ${count === 1 ? 'change' : 'changes'} ${since}`)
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
