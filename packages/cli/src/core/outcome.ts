/**
 * The agent contract: schemaVersion "8" envelope, `agentAction`, `nextSteps`, the ONE error-code
 * table and the ONE error template. Pure functions (no I/O except the small last-run loop-state file
 * helpers at the bottom): scan.ts, schema.ts and utils/exit.ts call these, and the tables below are the
 * single source `shipguard schema --json` is generated from.
 *
 * HARD RULE (public repo): nothing in this file is a plan fact (no price, count, plan name or limit). Plan
 * data enters only through the `plan` input, copied from the verified server block by the plan modules.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { ensureShipguardDirIgnored, refuseWrite, saveProblem, writeFileAtomic } from '../utils/paths.js'
import chalk from 'chalk'
import { parseMaskedSecret } from './redact.js'
import { cleanPath, escapeLines, visibleEscapes } from './safe-text.js'
import { decideRecommendation, planJson, receiptNote, usageNote } from './plan-lines.js'
import type { DetectedStack, Receipt } from './plan-lines.js'
import type { AccountStatus, PlanBlock } from './plan-types.js'
import { degradeClassOf } from '@agenticcli/shared'
import type { MachineReport } from '../modules/agent-inventory/machine.js'
import type { AgentSetupReport, DegradeReason, Finding, ModulesReport, Recommendation, RiskScore, ScanCoverage } from '@agenticcli/shared'

/**
 * "8" (0.15): `degradedReasons` lists the STOP reasons only (it is non-empty exactly when `degraded` is true); a file that was
 * not scanned for a NOTE reason (unknown binary, symlink inside the folder, file over the size ceiling) moved to
 * `coverage.notScanned[]` with `class: "note"`. New code SYMLINK_OUTSIDE_ROOT, new `coverage.files.symlinkOutside`.
 */
export const SCHEMA_VERSION = '8'
export const CORE_LINE = 'Check code against a rulebook before you ship'

export type AgentAction = 'proceed' | 'fix_and_rerun' | 'retry' | 'ask_human' | 'stop'

// ---------------------------------------------------------------------------
// Error codes: THE single table. Exit semantics: 2 = fix your command or config,
// 3 = environment, network, sign-in or internal, 130 = cancelled. `gate` codes carry the host values.
// ---------------------------------------------------------------------------
export interface ErrorCodeEntry {
  exit: number
  /** Only the gate codes: the exit a git host uses (the Claude host value is `exit`). */
  exitGit?: number
  cause: string
  fix: string
  agentAction: AgentAction
  /** Machine-runnable exactly as printed, or null when only a placeholder could be given. */
  command: string | null
}

export const ERROR_CODES = {
  PATH_NOT_FOUND: { exit: 2, cause: 'the scan path does not exist or cannot be read', fix: 'Pass the project folder, for example: shipguard scan ./my-app', agentAction: 'fix_and_rerun', command: null },
  PATH_NOT_A_DIRECTORY: { exit: 2, cause: 'the scan path is a file', fix: 'Pass the folder that contains the file', agentAction: 'fix_and_rerun', command: null },
  NOT_A_PROJECT: { exit: 2, cause: 'the folder has no project manifest', fix: 'Pass a project path (for example ./my-app) or use --all', agentAction: 'fix_and_rerun', command: null },
  INVALID_POLICY: { exit: 2, cause: 'shipguard.policy.yml cannot be parsed', fix: 'Fix shipguard.policy.yml at the file and line named in this error', agentAction: 'fix_and_rerun', command: null },
  UNKNOWN_OPTION: { exit: 2, cause: 'an option is not known to this command', fix: 'See shipguard <command> --help; error.argument names the option', agentAction: 'fix_and_rerun', command: null },
  UNKNOWN_COMMAND: { exit: 2, cause: 'the command does not exist', fix: 'See all commands: shipguard help', agentAction: 'fix_and_rerun', command: 'shipguard help' },
  REASON_REQUIRED: { exit: 2, cause: '`shipguard ignore` was called without --reason', fix: 'Add --reason "<why: what this is>" (ask the user first for an unscanned file or a critical finding)', agentAction: 'ask_human', command: null },
  CONFIRMATION_REQUIRED: { exit: 2, cause: 'setup or uninstall would change files and cannot ask (not a terminal)', fix: 'Read the printed plan, then re-run with --yes', agentAction: 'ask_human', command: null },
  LOGIN_REQUIRED: { exit: 3, cause: 'the command needs a ShipGuard account and you are signed out', fix: 'shipguard login', agentAction: 'ask_human', command: 'shipguard login' },
  TOKEN_EXPIRED: { exit: 3, cause: 'the saved sign-in is no longer valid', fix: 'shipguard login', agentAction: 'ask_human', command: 'shipguard login' },
  LOGIN_EXPIRED: { exit: 3, cause: 'the sign-in code expired before it was approved (10 min)', fix: 'shipguard login', agentAction: 'ask_human', command: 'shipguard login' },
  LOGIN_CONFIRM_FAILED: { exit: 3, cause: 'approval received, but the account service could not confirm it', fix: 'shipguard login (it checks for an existing approval first)', agentAction: 'retry', command: 'shipguard login' },
  LOGIN_START_FAILED: { exit: 3, cause: 'sign-in could not start (network)', fix: 'Check your connection, then: shipguard login', agentAction: 'retry', command: 'shipguard login' },
  LOGIN_CANCELLED: { exit: 130, cause: 'the user stopped sign-in', fix: 'shipguard login', agentAction: 'stop', command: 'shipguard login' },
  PLAN_INACTIVE: { exit: 3, cause: 'an explicit --pro scan: the account has no active plan', fix: 'shipguard upgrade; or run shipguard scan for general rules', agentAction: 'ask_human', command: 'shipguard upgrade' },
  RULEBOOK_UNREACHABLE: { exit: 3, cause: 'an explicit --pro scan could not download the rulebook (default scans and the gate fall back)', fix: 'Retry, or pass --allow-degraded to run general rules only', agentAction: 'retry', command: null },
  RULEBOOK_PARTIAL: { exit: 3, cause: 'an explicit --pro scan: only part of the rulebook was provided', fix: 'Retry, or pass --allow-degraded to run what was provided and say so', agentAction: 'retry', command: null },
  RULEBOOK_WITHHELD: { exit: 3, cause: 'an explicit --pro scan: the server answered without the rulebook and sent its reason', fix: 'Read error.message (the server text); shipguard upgrade for details, or pass --allow-degraded to run general rules only', agentAction: 'ask_human', command: null },
  RATE_LIMITED: { exit: 3, cause: 'too many requests', fix: 'Retry after error.retryAfterSeconds', agentAction: 'retry', command: null },
  NO_RULES_APPLIED: { exit: 3, cause: 'zero rules ran', fix: 'Re-run; if it repeats: shipguard feedback', agentAction: 'retry', command: null },
  INTERNAL_ERROR: { exit: 3, cause: 'ShipGuard crashed', fix: 'error.log names the log file (no secrets in it); shipguard feedback', agentAction: 'stop', command: null },
  GATE_TIMEOUT: { exit: 2, exitGit: 1, cause: 'the whole shim did not finish inside the shared 150 s deadline of the hook\'s 180 s', fix: 'Run shipguard scan --strict yourself, outside the hook; for a large repo raise gate.timeoutSeconds and re-run shipguard setup --agent claude. If that scan alone takes longer than the deadline, ask the human', agentAction: 'fix_and_rerun', command: null },
  GATE_CONFIG_INVALID: { exit: 2, exitGit: 1, cause: 'gate.timeoutSeconds plus the 30 s margin is longer than the host hook timeout', fix: 'Lower gate.timeoutSeconds, or raise it and re-run shipguard setup --agent claude, which sets the hook timeout to match', agentAction: 'ask_human', command: null },
  GATE_NOT_STARTED: { exit: 2, exitGit: 1, cause: 'the shim found no ShipGuard 0.13 or later to run, or the one it ran crashed', fix: 'npm i -D @agenticcli/shipguard', agentAction: 'fix_and_rerun', command: 'npm i -D @agenticcli/shipguard' },
  GATE_STARTUP_STALLED: { exit: 2, exitGit: 1, cause: 'a local ShipGuard did not answer its 5 s startup check, and no other candidate could run the gate', fix: 'Run `<that path> --version`; if it hangs, reinstall: npm i -D @agenticcli/shipguard', agentAction: 'ask_human', command: null },
  UNCOMMITTED_CHANGES: { exit: 2, exitGit: 1, cause: 'the commit being pushed could not be read and the working tree differs from HEAD, so the gate cannot tell what a push would send', fix: 'Commit your changes (git add <the files you changed>, never .env files), then push again', agentAction: 'fix_and_rerun', command: null },
  SETUP_VERIFY_FAILED: { exit: 3, cause: 'setup wrote its files but the self-test did not block a planted push', fix: 'error.fix names the failing check; nothing is protected yet', agentAction: 'ask_human', command: null },
  UNINSTALL_VERIFY_FAILED: { exit: 3, cause: 'a ShipGuard block is still present after uninstall', fix: 'Delete the lines named in error.file by hand', agentAction: 'ask_human', command: null },
} as const satisfies Record<string, ErrorCodeEntry>

export type ErrorCode = keyof typeof ERROR_CODES

/** Pro-fetch failure classes of pro-scanner.ts (internal names) -> the public code table. */
export function mapProFetchCode(code: string, message = ''): ErrorCode {
  switch (code) {
    case 'AUTH_FAILED':
      return /expired|no longer valid|refused/i.test(message) ? 'TOKEN_EXPIRED' : 'LOGIN_REQUIRED'
    case 'RATE_LIMITED':
      return 'RATE_LIMITED'
    // The 0.12 credit-balance refusal: the server withheld the rulebook (no credit wording in 0.13).
    case 'INSUFFICIENT_CREDITS':
    case 'ALLOWANCE_USED':
      return 'RULEBOOK_WITHHELD'
    case 'PLAN_INACTIVE':
      return 'PLAN_INACTIVE'
    case 'NO_RULES_APPLIED':
      return 'NO_RULES_APPLIED'
    // SERVER_ERROR, BUNDLE_INVALID, NO_ACTIVE_RELEASE, PLATFORM_UNAVAILABLE, FRESHNESS_EXPIRED and anything
    // unknown: the rulebook could not be obtained. Unknown = fail loud, never a quiet fallback.
    default:
      return 'RULEBOOK_UNREACHABLE'
  }
}

// ---------------------------------------------------------------------------
// Outcomes: the one decision table. `schema --json` prints it.
// ---------------------------------------------------------------------------
export const OUTCOMES = [
  { precedence: 1, outcome: 'error: bad command or config, sign-in, network, plan, internal, gate failure, cancel', exit: '2 / 3 / 130', agentAction: 'per the code table', nextStep: 'error.command when set' },
  { precedence: 2, outcome: 'same blocking occurrence for the third time or more (runs 2 or more)', exit: '0 / 1 / block', agentAction: 'ask_human', nextStep: 'review step (stop string)' },
  { precedence: 3, outcome: 'DO_NOT_SHIP, INCOMPLETE_SCAN (alone or with blockers)', exit: '0 / 1 / block', agentAction: 'ask_human when a coverage step has askUser, else fix_and_rerun', nextStep: 'coverage steps, then rerun' },
  { precedence: 4, outcome: 'DO_NOT_SHIP, BLOCKING_FINDINGS', exit: '0 / 1 / block', agentAction: 'fix_and_rerun', nextStep: 'fix steps, then rerun or commit' },
  { precedence: 5, outcome: 'REVIEW_BEFORE_SHIP (findings that do not block, or listed files that were not scanned: an unknown binary, a symlink inside the folder, a file over the size ceiling)', exit: '0 / 0 / pass', agentAction: 'proceed', nextStep: 'fix_warning steps for warnings an agent can fix, review step, then rerun' },
  { precedence: 6, outcome: 'SAFE_TO_SHIP', exit: '0 / 0 / pass', agentAction: 'proceed', nextStep: 'first nextSteps entry (setup, update_hook or rerun)' },
  { precedence: null, outcome: 'rulebook not used on a default scan or the gate (modifier)', exit: 'unchanged', agentAction: 'none: the row above decides', nextStep: 'none' },
  { precedence: null, outcome: 'Free scan with no plan data (modifier)', exit: 'unchanged', agentAction: 'none: state no plan fact', nextStep: 'none' },
] as const

export const NEXT_STEP_KINDS = ['fix', 'coverage', 'ignore', 'rerun', 'install', 'login', 'review', 'upgrade_info', 'retry', 'setup', 'update_hook', 'rerun_gate', 'commit', 'fix_warning'] as const
export type NextStepKind = (typeof NEXT_STEP_KINDS)[number]

export const WARNING_CODES = {
  HOOK_STALE: 'the installed hook is from an older version: shipguard setup --agent claude',
  GATE_UNFINISHED: 'the last gate run never finished: shipguard scan --strict',
} as const

// ---------------------------------------------------------------------------
// Degraded (incomplete-scan) reasons: one fix text per code.
// ---------------------------------------------------------------------------
interface DegradedInfo { fix: string; askUser: boolean; coverageKey?: keyof ScanCoverage['files'] }
const IGNORE_HINT = 'shipguard ignore <file> --reason "<why: what this file is>"'
const DEGRADED_INFO: Record<string, DegradedInfo> = {
  FILE_TOO_LARGE: {
    fix: `text file: raise limits.maxFileSizeBytes in shipguard.policy.yml first; otherwise find out what it is, ask the user, and record a reason you checked (then: ${IGNORE_HINT})`,
    askUser: true, coverageKey: 'tooLarge',
  },
  FILE_KEYS_ONLY: {
    fix: `the file is over the size cap, so only keys were checked: raise limits.maxFileSizeBytes in shipguard.policy.yml (up to 8 MB) to scan it fully; otherwise find out what it is, ask the user, and record a reason you checked (then: ${IGNORE_HINT})`,
    askUser: true, coverageKey: 'keysOnly',
  },
  UNSCANNED_UNKNOWN_BINARY: {
    fix: `find out what it is; only if the user confirms it is safe, exclude it (${IGNORE_HINT})`,
    askUser: true, coverageKey: 'unknownBinary',
  },
  FILE_UNREADABLE: { fix: 'fix the permissions, then re-run', askUser: false, coverageKey: 'unreadable' },
  INVALID_UTF8: { fix: `find out what it is; only if the user confirms it is safe, exclude it (${IGNORE_HINT})`, askUser: true, coverageKey: 'invalidUtf8' },
  OUTPUT_TRUNCATED: { fix: 'limit reached; the remaining files were not scanned: raise limits.maxFiles or scan a subfolder', askUser: false },
  SYMLINK_SKIPPED: { fix: 'ShipGuard never follows symlinks; if this path holds real source, replace the symlink with the real file or folder', askUser: false, coverageKey: 'symlink' },
  SYMLINK_OUTSIDE_ROOT: { fix: 'this symlink points outside the project folder and ShipGuard never follows symlinks: replace it with the real file or folder inside the project', askUser: false, coverageKey: 'symlinkOutside' },
  CODEREF_SKIPPED: { fix: 'some rulebook rules need a newer ShipGuard: update it (npm i -D @agenticcli/shipguard@latest)', askUser: false },
  PRO_RULES_UNAVAILABLE: { fix: 'the rulebook could not be downloaded: retry, or run with general rules only', askUser: false },
  COMPILE_FAILURE: { fix: 'a rulebook bundle failed to compile and was refused: retry; if it repeats: shipguard feedback', askUser: false },
  NO_FILES_SCANNED: { fix: 'nothing was scanned: check the folder, your ignore paths, or run shipguard scan without --changed', askUser: false },
}
/**
 * Degraded codes keep the names 0.12 printed (rule 6: only three finding fields break in schema "7"). The spec's
 * table spells UNREADABLE_FILE as FILE_UNREADABLE; both are accepted below, the CLI keeps emitting the old one.
 */
const DEGRADED_CODE_RENAME: Record<string, string> = { UNREADABLE_FILE: 'FILE_UNREADABLE' }

// ---------------------------------------------------------------------------
// Findings
// ---------------------------------------------------------------------------
const SEVERITY_RANK: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3, info: 4 }
const CONFIDENCE_RANK: Record<string, number> = { HIGH: 0, MEDIUM: 1, LOW: 2 }

/** The key of ONE finding: first 12 hex of SHA-256 over rule id and repo-relative file, nothing else. */
export function occurrenceKey(ruleId: string, file: string): string {
  return createHash('sha256').update(`${ruleId}\0${file}`).digest('hex').slice(0, 12)
}

/** The one redaction text for a secret: type and length, never any character of the value. */
export function secretEvidenceText(secretType: string, length: number | null): string {
  return length === null ? `${secretType}, value hidden` : `${secretType}, ${length} characters, value hidden`
}

function secretTypeOf(f: Finding): string {
  const last = f.id.split('.').pop() ?? f.id
  return last.replace(/-/g, '_')
}

/** Optional length a masking step (`redact`) attaches to a secret finding. */
function secretLengthOf(f: Finding): number | null {
  const n = (f as Finding & { secretLength?: unknown }).secretLength
  return typeof n === 'number' && Number.isFinite(n) ? n : null
}

export type EvidenceJson =
  | { kind: 'secret'; secretType: string; length: number | null; valueHidden: true }
  | { kind: 'text'; text: string }
  | null

export function evidenceOf(f: Finding): EvidenceJson {
  if (f.category === 'secrets') {
    // The masking step (core/redact.ts) leaves `<type>, <length> characters, value hidden`: read the type and the
    // length back from it. Nothing else about the value exists any more.
    const masked = f.evidence ? parseMaskedSecret(f.evidence) : undefined
    return { kind: 'secret', secretType: masked?.secretType ?? secretTypeOf(f), length: masked?.length ?? secretLengthOf(f), valueHidden: true }
  }
  return f.evidence ? { kind: 'text', text: visibleEscapes(f.evidence, { keepLayout: true }) } : null
}

function firstSentence(text: string, cap = 200): string {
  const m = text.match(/^.*?[.!?](?=\s|$)/s)
  const s = (m ? m[0] : text).trim()
  return s.length > cap ? `${s.slice(0, cap - 1).trimEnd()}…` : s
}

export interface FindingContext {
  rerunCommand: string
  /** Rule ids that came from the downloaded rulebook (not in the bundled general set). */
  rulebookRuleIds: ReadonlySet<string>
}

/**
 * A finding a coding agent may fix on its own: it does not block, is not suppressed, has fix text, and its check is not
 * low confidence. The fix is a code change; never an ignore comment (see FIX_WARNING_NOTE).
 */
export function agentFixable(f: Finding): boolean {
  return !f.blocking && !f.suppressed && (f.fix ?? '').trim().length > 0 && f.confidence !== 'LOW'
}

export const FIX_WARNING_NOTE = 'Fix the code as the fix text says. Do not add an ignore comment or run shipguard ignore to hide it; if you cannot fix it, leave it and tell the user.'

export function buildFindingJson(f: Finding, ctx: FindingContext): Record<string, unknown> {
  const fixSummary = visibleEscapes((f.fix ?? f.recommendation ?? '').trim())
  const steps: string[] = []
  return {
    id: f.id,
    occurrence: occurrenceKey(f.id, f.file),
    // Check titles can hold repo text (a file name, a script name): the same cleaner as every channel, no change to clean text.
    title: visibleEscapes(f.title),
    severity: f.severity,
    confidence: f.confidence ?? null,
    category: f.category,
    blocking: f.blocking,
    // A file name is repo text: hidden characters leave as visible escapes (core/safe-text.ts), the same cleaner as every channel.
    file: cleanPath(f.file),
    line: f.line ?? null,
    endLine: null,
    column: f.column ?? null,
    // 0.12 shape, kept exactly: a string (already redacted by core/redact.ts) or null. The object form is `evidenceInfo`.
    // Already cleaned by core/redact.ts; cleaned again here (same function, no change to clean text) so the field never depends on that order.
    evidence: f.evidence == null ? null : visibleEscapes(f.evidence, { keepLayout: true }),
    evidenceInfo: evidenceOf(f),
    why: visibleEscapes(f.why ?? firstSentence(f.explanation ?? '')),
    // Additive 0.12 key (main decision, wave 2): the long prose stays beside the short `why`, so a consumer that read it keeps working.
    explanation: escapeLines(f.why ?? f.explanation ?? ''),
    // 0.12 shape, kept exactly: the fix text as a string. The object form is `fixInfo`.
    fix: fixSummary,
    fixInfo: {
      summary: fixSummary,
      // No stack-specific fix data ships yet: say so honestly.
      certainty: 'generic',
      code: null,
      steps,
      verify: { command: ctx.rerunCommand, expect: 'no entry in findings[] has this occurrence key' },
      effort: null,
    },
    notAVulnerabilityIf: null,
    suppressed: f.suppressed ?? false,
    suppressionState: f.suppressionState ?? (f.suppressed ? 'suppressed' : 'active'),
    origin: ctx.rulebookRuleIds.has(f.id) ? 'rulebook' : 'general',
    matcherType: f.matcherType ?? null,
    aiCodeTarget: f.aiCodeTarget ?? false,
    // Additive: true when an agent may fix this warning on its own (see agentFixable).
    agentFixable: agentFixable(f),
    cwe: f.cwe ?? [],
    // Deprecated alias (whole 0.13.x line): fix.summary plus fix.steps as one string.
    recommendation: [fixSummary, ...steps].filter(Boolean).join(' '),
  }
}

export function sortFindings(findings: Finding[]): Finding[] {
  return [...findings].sort((a, b) => {
    if (a.blocking !== b.blocking) return a.blocking ? -1 : 1
    const sev = (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9)
    if (sev !== 0) return sev
    const conf = (CONFIDENCE_RANK[a.confidence ?? ''] ?? 3) - (CONFIDENCE_RANK[b.confidence ?? ''] ?? 3)
    if (conf !== 0) return conf
    if (a.file !== b.file) return a.file < b.file ? -1 : 1
    return (a.line ?? 0) - (b.line ?? 0)
  })
}

// ---------------------------------------------------------------------------
// Loop state: consecutive runs that still show the same blocking OCCURRENCE.
// ---------------------------------------------------------------------------
export interface SinceLastRun {
  runId: string
  treeChanged: boolean
  fixed: string[]
  new: string[]
  unchanged: Array<{ id: string; occurrence: string; runs: number }>
}

export interface LastRunState {
  runId: string
  treeDigest: string | null
  /** blocking occurrence -> rule id and how many consecutive runs (including the first) showed it. */
  seen: Record<string, { id: string; count: number }>
}

export function blockingOccurrences(findings: Finding[]): Map<string, string> {
  const m = new Map<string, string>()
  for (const f of findings) if (f.blocking && !f.suppressed) m.set(occurrenceKey(f.id, f.file), f.id)
  return m
}

/** Pure: compare this run's blocking occurrences with the previous state. */
export function computeSinceLastRun(
  prev: LastRunState | null,
  current: { runId: string; treeDigest: string | null; blocking: Map<string, string> },
): { since: SinceLastRun | null; next: LastRunState } {
  const seen: LastRunState['seen'] = {}
  for (const [occ, id] of current.blocking) {
    seen[occ] = { id, count: (prev?.seen[occ]?.count ?? 0) + 1 }
  }
  const next: LastRunState = { runId: current.runId, treeDigest: current.treeDigest, seen }
  if (!prev) return { since: null, next }
  const since: SinceLastRun = {
    runId: prev.runId,
    treeChanged: prev.treeDigest !== current.treeDigest,
    fixed: Object.keys(prev.seen).filter((o) => !(o in seen)),
    new: Object.keys(seen).filter((o) => !(o in prev.seen)),
    unchanged: Object.keys(seen)
      .filter((o) => o in prev.seen)
      .map((o) => ({ id: seen[o].id, occurrence: o, runs: seen[o].count - 1 })),
  }
  return { since, next }
}

const LAST_RUN_FILE = '.shipguard/last-run.json'

export function readLastRun(cwd: string, warn: (m: string) => void): LastRunState | null {
  const p = join(cwd, LAST_RUN_FILE)
  if (!existsSync(p)) return null
  try {
    const j = JSON.parse(readFileSync(p, 'utf-8')) as LastRunState
    if (typeof j?.runId !== 'string' || typeof j.seen !== 'object' || j.seen === null) throw new Error('unexpected shape')
    return j
  } catch (err) {
    warn(`Could not read ${LAST_RUN_FILE} (${err instanceof Error ? err.message : err}); the repeat count starts again.`)
    return null
  }
}

export function writeLastRun(cwd: string, state: LastRunState, warn: (m: string) => void): void {
  const p = join(cwd, LAST_RUN_FILE)
  if (refuseWrite(cwd, LAST_RUN_FILE, 'the repeat count')) return
  ensureShipguardDirIgnored(cwd)
  try {
    mkdirSync(dirname(p), { recursive: true })
    writeFileAtomic(p, JSON.stringify(state), 0o600)
  } catch (err) {
    if (!saveProblem(err)) warn(`Could not write ${LAST_RUN_FILE} (${err instanceof Error ? err.message : err}); repeat detection is off for this run.`)
  }
}

// ---------------------------------------------------------------------------
// Coverage + degraded reasons
// ---------------------------------------------------------------------------
/** `class`: stop = degrades the verdict (DO_NOT_SHIP), note = listed, REVIEW_BEFORE_SHIP at most, info = listed only (known binaries, special files). `counts` = class is stop. */
export interface NotScannedEntry { file: string | null; code: string; bytes: number | null; counts: boolean; class: 'stop' | 'note' | 'info' }

export function buildNotScanned(coverage: ScanCoverage | undefined, _reasons: DegradeReason[]): NotScannedEntry[] {
  const out: NotScannedEntry[] = []
  if (!coverage) return out
  const add = (files: string[], code: string): void => {
    const cls = degradeClassOf(code)
    for (const file of files) out.push({ file: cleanPath(file), code, bytes: null, counts: cls === 'stop', class: cls })
  }
  const outside = new Set(coverage.files.symlinkOutside ?? [])
  add(coverage.files.tooLarge, 'FILE_TOO_LARGE')
  add(coverage.files.unknownBinary, 'UNSCANNED_UNKNOWN_BINARY')
  add(coverage.files.keysOnly ?? [], 'FILE_KEYS_ONLY')
  add(coverage.files.symlink.filter((f) => !outside.has(f)), 'SYMLINK_SKIPPED')
  add([...outside], 'SYMLINK_OUTSIDE_ROOT')
  add(coverage.files.invalidUtf8 ?? [], 'INVALID_UTF8')
  add(coverage.files.unreadable ?? [], 'UNREADABLE_FILE')
  // Known binaries and special files never degrade the verdict: listed, not counted.
  for (const file of coverage.files.binary) out.push({ file: cleanPath(file), code: 'BINARY', bytes: null, counts: false, class: 'info' })
  for (const file of coverage.files.special) out.push({ file: cleanPath(file), code: 'SPECIAL_FILE', bytes: null, counts: false, class: 'info' })
  return out
}

/** The JSON `degradedReasons`: the STOP-class reasons only, so it is non-empty exactly when `degraded` is true. Notes are in `coverage.notScanned`. */
export function buildDegradedReasons(reasons: DegradeReason[], coverage: ScanCoverage | undefined): Array<Record<string, unknown>> {
  return reasons.filter((r) => degradeClassOf(r.code) === 'stop').map((r) => {
    const code = r.code
    const info = DEGRADED_INFO[DEGRADED_CODE_RENAME[code] ?? code]
    const files = info?.coverageKey && coverage ? (coverage.files[info.coverageKey] ?? []).map(cleanPath) : []
    return {
      code,
      files,
      detail: r.detail ?? null,
      fix: info?.fix ?? null,
      command: null,
      askUser: info?.askUser ?? false,
    }
  })
}

export function buildCoverageJson(
  coverage: ScanCoverage | undefined,
  reasons: DegradeReason[],
  filesScanned: number,
  ignoredTestValues: number,
): Record<string, unknown> {
  // Every 0.12 `coverage` key keeps its name, type and meaning (counts, decoded, files, ignoredByDefault as
  // objects, ignoredByUser as a count); the 0.13 keys are added beside them.
  // `files` holds file names from the repo: each list leaves with its hidden characters shown as visible escapes.
  const named = coverage
    ? { ...coverage, files: Object.fromEntries(Object.entries(coverage.files).map(([k, list]) => [k, Array.isArray(list) ? list.map(cleanPath) : list])) }
    : { discovered: filesScanned, scanned: filesScanned, truncated: false, mode: 'full' }
  return {
    ...named,
    // Stop-class reasons only (the same set that makes `degraded` true): a note-class file (unknown binary, symlink) stays
    // listed in `notScanned` with class "note" and does not make coverage incomplete, so complete:false never goes with proceed.
    complete: reasons.every((r) => degradeClassOf(r.code) !== 'stop'),
    notScanned: buildNotScanned(coverage, reasons),
    ignoredTestValues,
  }
}

// ---------------------------------------------------------------------------
// nextSteps + agentAction
// ---------------------------------------------------------------------------
export interface NextStep {
  order: number
  kind: NextStepKind
  label: string
  command: string | null
  safe: boolean
  blocking: boolean
  [extra: string]: unknown
}

export interface InstallHint {
  /** The coding agent detected for this run (claude, codex, cursor), or null. */
  agent: string | null
  gateInstalled: boolean
  hookStale: boolean
}

export interface OutcomeInput {
  value: Recommendation
  blockingFindings: Finding[]
  /** Findings that pass agentFixable(): one fix_warning step per occurrence. Absent = none. */
  fixableWarnings?: Finding[]
  degraded: boolean
  degradedReasons: Array<Record<string, unknown>>
  notScanned: NotScannedEntry[]
  sinceLastRun: SinceLastRun | null
  warnings: Array<{ code: string; message: string; command: string | null }>
  rerunCommand: string
  install?: InstallHint | null
  reportMarkdown: string
}

export const REPEAT_LABELS = {
  changed: 'Same blocking result. Re-read the Verify step of this finding in the report (.shipguard/reports/latest.md), then fix and re-run.',
  unchangedScan: 'Same blocking result on the same content. If you changed a file, save it, then re-run.',
  stop: 'Repeated blocking result. Stop and ask the user; do not ignore or bypass it (shipguard ignore, --no-verify) on your own.',
} as const

const FIRST_CATEGORIES = ['payments', 'auth']

function fixOrder(a: Finding, b: Finding): number {
  const secretA = a.category === 'secrets' ? 0 : 1
  const secretB = b.category === 'secrets' ? 0 : 1
  if (secretA !== secretB) return secretA - secretB
  const sev = (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9)
  if (sev !== 0) return sev
  const catA = FIRST_CATEGORIES.includes(a.category) ? 0 : 1
  const catB = FIRST_CATEGORIES.includes(b.category) ? 0 : 1
  if (catA !== catB) return catA - catB
  if (a.file !== b.file) return a.file < b.file ? -1 : 1
  return (a.line ?? 0) - (b.line ?? 0)
}

export function maxRepeatRuns(since: SinceLastRun | null): number {
  return since ? since.unchanged.reduce((m, u) => Math.max(m, u.runs), 0) : 0
}

export function buildNextSteps(i: OutcomeInput): NextStep[] {
  const steps: Array<Omit<NextStep, 'order'>> = []
  const runs = maxRepeatRuns(i.sinceLastRun)
  const incomplete = i.degraded

  // One fix step per blocking occurrence (two matches of one rule in one file share one key).
  const seenOcc = new Set<string>()
  for (const f of [...i.blockingFindings].sort(fixOrder)) {
    const occ = occurrenceKey(f.id, f.file)
    if (seenOcc.has(occ)) continue
    seenOcc.add(occ)
    steps.push({
      kind: 'fix', findingId: f.id, occurrence: occ, label: visibleEscapes(f.title), file: cleanPath(f.file), line: f.line ?? null,
      command: null, safe: false, blocking: true,
    })
  }

  // Coverage: one step per unscanned file; a reason-less step for gaps with no file.
  const reasonByCode = new Map(i.degradedReasons.map((r) => [String(r.code), r]))
  const namedCodes = new Set<string>()
  for (const n of i.notScanned.filter((x) => x.counts && x.file)) {
    const r = reasonByCode.get(n.code)
    const askUser = Boolean(r?.askUser)
    namedCodes.add(n.code)
    steps.push({
      kind: 'coverage', file: n.file, code: n.code, label: `${cleanPath(n.file ?? '')}: ${String(r?.fix ?? 'resolve this file')}`,
      command: null, safe: false, blocking: true, askUser,
    })
  }
  for (const r of i.degradedReasons) {
    const code = String(r.code)
    if (namedCodes.has(code) || (Array.isArray(r.files) && r.files.length > 0)) continue
    steps.push({
      kind: 'coverage', code, label: String(r.fix ?? r.detail ?? 'resolve this gap'),
      command: null, safe: false, blocking: true, askUser: Boolean(r.askUser),
    })
  }
  // Files listed as not scanned for a note-class reason (unknown binary, in-root symlink, file over the ceiling):
  // named, never blocking, never a question for the user.
  const noteFiles = i.notScanned.filter((x) => x.class === 'note' && x.file)
  for (const n of noteFiles) {
    const info = DEGRADED_INFO[DEGRADED_CODE_RENAME[n.code] ?? n.code]
    steps.push({
      kind: 'coverage', file: n.file, code: n.code, label: `${cleanPath(n.file ?? '')}: not scanned; ${info?.fix ?? 'listed in the report'}`,
      command: null, safe: true, blocking: false, askUser: false, note: true,
    })
  }

  // Warnings an agent can fix: after every blocking step, never blocking, never an ignore.
  const seenWarn = new Set<string>()
  for (const f of [...(i.fixableWarnings ?? [])].sort(fixOrder)) {
    const occ = occurrenceKey(f.id, f.file)
    if (seenWarn.has(occ)) continue
    seenWarn.add(occ)
    steps.push({
      kind: 'fix_warning', findingId: f.id, occurrence: occ, label: visibleEscapes(f.title), file: cleanPath(f.file), line: f.line ?? null,
      fix: visibleEscapes((f.fix ?? '').trim()), note: FIX_WARNING_NOTE,
      command: null, safe: false, blocking: false,
    })
  }

  for (const w of i.warnings) {
    steps.push({ kind: w.code === 'HOOK_STALE' ? 'update_hook' : 'rerun_gate', label: w.message, command: w.command, safe: true, blocking: false })
  }

  if (i.blockingFindings.length > 0 && runs >= 2) {
    steps.push({ kind: 'review', label: REPEAT_LABELS.stop, command: null, safe: false, blocking: true, askUser: true })
  } else {
    if (i.blockingFindings.length > 0 && runs === 1) {
      const unchangedTree = i.sinceLastRun?.treeChanged === false
      steps.push({
        kind: 'rerun', label: unchangedTree ? REPEAT_LABELS.unchangedScan : REPEAT_LABELS.changed,
        command: i.rerunCommand, safe: true, blocking: false,
      })
    }
    const total = i.blockingFindings.length + steps.filter((s) => s.kind === 'coverage' && s.blocking).length
    if (i.value === 'SAFE_TO_SHIP' && !incomplete) {
      // A clean scan's first step comes from the agent and install state.
      if (i.install?.hookStale) {
        // A HOOK_STALE warning already added this step (above); never twice.
        if (!steps.some((s) => s.kind === 'update_hook')) steps.unshift({ kind: 'update_hook', label: 'Update the installed hook', command: 'shipguard setup --agent claude', safe: false, blocking: false })
      } else if (i.install && !i.install.gateInstalled && i.install.agent) {
        steps.unshift({ kind: 'setup', label: `Install the ${i.install.agent} gate`, command: `shipguard setup --agent ${i.install.agent}`, safe: false, blocking: false })
      } else {
        steps.push({ kind: 'rerun', label: 'Nothing to fix. Re-check after changes', command: i.rerunCommand, safe: true, blocking: false })
      }
    } else if (i.value === 'REVIEW_BEFORE_SHIP' && !incomplete) {
      steps.push({ kind: 'review', label: `Read the ${noteFiles.length > 0 ? 'findings and the files not scanned' : 'findings'} in the report (${i.reportMarkdown})`, command: null, safe: true, blocking: false })
      steps.push({ kind: 'rerun', label: 'Re-run after reviewing', command: i.rerunCommand, safe: true, blocking: false, expect: 'exit 0' })
    } else {
      steps.push({
        kind: 'rerun',
        label: total > 0 ? `Re-run after fixing all ${total}` : 'Re-run after fixing the cause',
        command: i.rerunCommand,
        expect: 'exit 0 once every blocker and coverage gap is resolved',
        safe: true, blocking: false,
      })
    }
  }

  return steps.map((s, idx) => ({ order: idx + 1, ...s }) as NextStep)
}

/** The one agentAction rule: the FIRST row that applies, top to bottom. */
export function decideAgentAction(i: {
  value: Recommendation
  blockingCount: number
  degraded: boolean
  steps: NextStep[]
  sinceLastRun: SinceLastRun | null
}): AgentAction {
  if (maxRepeatRuns(i.sinceLastRun) >= 2 && i.blockingCount > 0) return 'ask_human'
  if (i.degraded) return i.steps.some((s) => s.kind === 'coverage' && s.askUser === true) ? 'ask_human' : 'fix_and_rerun'
  if (i.value === 'DO_NOT_SHIP') return 'fix_and_rerun'
  return 'proceed'
}

// ---------------------------------------------------------------------------
// Verdict, exit, plan
// ---------------------------------------------------------------------------
export type VerdictReason = 'BLOCKING_FINDINGS' | 'INCOMPLETE_SCAN' | 'REVIEW_BEFORE_SHIP' | 'SAFE_TO_SHIP'

export function buildVerdictJson(i: {
  value: Recommendation
  blockingCount: number
  findingCount: number
  degraded: boolean
  filesScanned: number
  /** Files that could not be scanned: the SAME number the screen prints (collectNotScanned().fileCount). */
  notScannedCount: number
  rulebookFallback: boolean
}): Record<string, unknown> {
  const reason: VerdictReason = i.degraded
    ? 'INCOMPLETE_SCAN'
    : i.blockingCount > 0 || i.value === 'DO_NOT_SHIP'
      ? 'BLOCKING_FINDINGS'
      : i.value
  const summary = i.degraded
    ? i.notScannedCount > 0
      ? `${i.notScannedCount} of ${i.filesScanned + i.notScannedCount} files were not scanned, ${i.findingCount} findings in the other ${i.filesScanned}`
      : `the scan did not finish, ${i.findingCount} findings in ${i.filesScanned} files`
    : i.blockingCount > 0
      ? `${i.blockingCount} blocking finding${i.blockingCount === 1 ? '' : 's'} in ${i.filesScanned} files`
      : i.notScannedCount > 0
        ? `${i.notScannedCount} file${i.notScannedCount === 1 ? '' : 's'} not scanned (listed; nothing blocks), ${i.findingCount} finding${i.findingCount === 1 ? '' : 's'} in ${i.filesScanned} files`
        : `${i.findingCount} finding${i.findingCount === 1 ? '' : 's'} in ${i.filesScanned} files`
  return {
    value: i.value,
    reason,
    blockingCount: i.blockingCount,
    findingCount: i.findingCount,
    complete: !i.degraded,
    summary,
    meaning:
      'Scan finished. DO_NOT_SHIP means a rule matched or coverage was incomplete. SAFE_TO_SHIP only means no rule matched, not that the app is secure.' +
      (i.rulebookFallback ? ' Verdict covers general rules only.' : ''),
  }
}

// ---- plan block: the verified server block  rendered once for JSON ----

// One display-name map for every output (plan lines, fix lines, JSON): it lives in fix-guidance.ts.
export { stackDisplayName } from './fix-guidance.js'

export interface PlanInput {
  plan: PlanBlock
  signedIn: boolean
  /** This run's verified account status, else the LAST verified one, else null. */
  accountStatus: AccountStatus | null
  /** Frameworks detected for this scan (not 'generic'). */
  stacks: DetectedStack[]
  /** `rules.applied` of a general run: the bundled general rules (a run-time count). */
  generalRuleCount: number
  complete: boolean
  blockingCount: number
  /** `rules.fallback` is set (the rulebook was not used). */
  fallbackActive: boolean
  ci: boolean
  safeMode: boolean
  muted: boolean
  /** The JSON counters (per channel) allow telling an agent now. */
  jsonPitchDue: boolean
  usageJsonDue: boolean
  receiptJsonDue: boolean
  /** The first-Pro receipt of this run (null unless a rulebook run added rules). */
  receipt: Receipt | null
  /** Agent config files this scan found (a local count, never sent); null/absent = not counted. */
  agentFiles?: number | null
}

export interface PlanJsonResult {
  json: Record<string, unknown>
  /** Which counters the caller must mark as used (the JSON read told an agent). */
  mark: { pitch: boolean; usage: boolean; receipt: boolean }
}

export function buildPlanJson(i: PlanInput): PlanJsonResult {
  const recommendation = decideRecommendation({
    plan: i.plan,
    signedIn: i.signedIn,
    accountStatus: i.accountStatus,
    detected: i.stacks,
    rulesApplied: i.generalRuleCount,
    scanComplete: i.complete,
    blocking: i.blockingCount > 0,
    fallbackActive: i.fallbackActive,
    ci: i.ci,
    hookOrGate: false,
    safeMode: i.safeMode,
    muted: i.muted,
    recentlyShown: !i.jsonPitchDue,
    agentFiles: i.agentFiles,
  })
  const quietContext = i.ci || i.safeMode
  const usage = usageNote(i.plan, { quietContext, jsonDue: i.usageJsonDue })
  const receiptN = receiptNote({ receipt: i.receipt, plan: i.plan, quietContext, jsonDue: i.receiptJsonDue })
  return {
    json: planJson({ plan: i.plan, recommendation, usageNote: usage, receiptNote: receiptN }),
    mark: { pitch: recommendation.relay, usage: usage.relay, receipt: receiptN.relay },
  }
}

// ---------------------------------------------------------------------------
// Envelopes
// ---------------------------------------------------------------------------
export interface ExtraErrorFields {
  path?: string
  file?: string
  line?: number
  argument?: string
  retryAfterSeconds?: number
  log?: string
}

export interface ErrorEnvelope {
  schemaVersion: string
  cliVersion: string
  runId: string | null
  ok: false
  error: {
    code: string
    message: string
    cause: string
    fix: string
    command: string | null
  } & ExtraErrorFields
  agentAction: AgentAction
  exit: { code: number }
}

export function buildErrorEnvelope(input: {
  code: ErrorCode
  message: string
  cliVersion: string
  runId?: string | null
  cause?: string
  fix?: string
  command?: string | null
  exitCode?: number
  agentAction?: AgentAction
  extra?: ExtraErrorFields
}): ErrorEnvelope {
  const entry: ErrorCodeEntry = ERROR_CODES[input.code]
  return {
    schemaVersion: SCHEMA_VERSION,
    cliVersion: input.cliVersion,
    runId: input.runId ?? null,
    ok: false,
    error: {
      code: input.code,
      message: input.message,
      cause: input.cause ?? entry.cause,
      fix: input.fix ?? entry.fix,
      command: input.command === undefined ? entry.command : input.command,
      ...input.extra,
    },
    agentAction: input.agentAction ?? entry.agentAction,
    exit: { code: input.exitCode ?? entry.exit },
  }
}

/**
 * The one error template, printed to stderr for every error of every command:
 *   ✗ <CODE>: <what happened>
 *     Cause: <why>
 *     Fix: <one concrete step>
 *     Run: <command>     (only when a command fixes it AND the Fix line does not already contain it)
 */
export function errorTemplateLines(env: ErrorEnvelope): { head: string; rest: string[] } {
  const e = env.error
  const rest: string[] = []
  if (e.cause && !e.message.includes(e.cause)) rest.push(`  Cause: ${e.cause}`)
  rest.push(`  Fix: ${e.fix}`)
  if (e.command && !e.fix.includes(e.command)) rest.push(`  Run: ${e.command}`)
  return { head: `${e.code}: ${e.message}`, rest }
}

/** The whole template as one string (the first line carries the red ✗). */
export function renderErrorTemplate(env: ErrorEnvelope): string {
  const { head, rest } = errorTemplateLines(env)
  return [`${chalk.red('✗')} ${head}`, ...rest].join('\n')
}

export interface ScanEnvelopeInput {
  cliVersion: string
  runId: string
  timestamp: string
  elapsedMs: number
  verdictValue: Recommendation
  verdict: Record<string, unknown>
  exitCode: number
  strict: boolean
  strictWouldExit: number
  agentAction: AgentAction
  report: { markdown: string; json: string } | null
  stack: { detected: string[]; supported: boolean; manifest?: string | null }
  rules: Record<string, unknown>
  plan: Record<string, unknown>
  findings: Finding[]
  findingCtx: FindingContext
  coverage: Record<string, unknown>
  degraded: boolean
  degradedReasons: Array<Record<string, unknown>>
  warnings: Array<{ code: string; message: string; command: string | null }>
  nextSteps: NextStep[]
  telemetry: 'on' | 'off' | undefined
  regressions: unknown[]
  coverageChanged: unknown[]
  sinceLastRun: SinceLastRun | null
  /** "Verified by rescan": earlier blocking findings fixed, new, ignored (fingerprints only). */
  verified: Record<string, unknown>
  treeDigest: string | undefined
  riskScore: RiskScore
  policyUsed: string
  scanIdReused: boolean
  /** Engine modules on or off for this run (modules/index.ts). Absent = no module on, none off: the key is left out. */
  modules?: ModulesReport
  /** The agent-setup facts and change line (agent-inventory module). Absent = the module is not on: the key is left out. */
  agentSetup?: AgentSetupReport
  /** The machine check (modules/agent-inventory/machine.ts): `consent`, what was read, the warnings kept apart from the repo findings. Always present on a scan. */
  machine?: MachineReport
  /** The view this run was: code, pr or full (additive; `scan agents` has its own object). */
  mode?: string
  /** One entry per screen area: counts only (additive). */
  areas?: readonly unknown[]
  /** `full` only: the agent setup object, as `scan agents --json` prints it. */
  agentsReport?: unknown
  /** Result fields kept as additive 0.12 keys (stateStatus etc.). */
  legacy: {
    stateStatus?: string
    regressionCheckSkipped?: boolean
    regressionCheckSkippedReason?: string
    creditsWarning: boolean
    filesScanned: number
    exitMeaning: string
    rulesVersion?: string
    rulesApplied?: number
    rulesBreakdown?: Record<string, number>
    aiCodeIssues?: number
  }
}

export function buildScanEnvelope(i: ScanEnvelopeInput): Record<string, unknown> {
  const out: Record<string, unknown> = {
    schemaVersion: SCHEMA_VERSION,
    cliVersion: i.cliVersion,
    runId: i.runId,
    ok: true,
    timestamp: i.timestamp,
    elapsedMs: i.elapsedMs,
    verdict: i.verdict,
    exit: { code: i.exitCode, strict: i.strict, strictWouldExit: i.strictWouldExit },
    agentAction: i.agentAction,
    report: i.report,
    stack: i.stack,
    rules: i.rules,
    plan: i.plan,
    findings: sortFindings(i.findings).map((f) => buildFindingJson(f, i.findingCtx)),
    coverage: i.coverage,
    degraded: i.degraded,
    degradedReasons: i.degradedReasons,
    warnings: i.warnings,
    nextSteps: i.nextSteps,
    telemetry: i.telemetry,
    regressions: i.regressions,
    coverageChanged: i.coverageChanged,
    sinceLastRun: i.sinceLastRun,
    verified: i.verified,
    treeDigest: i.treeDigest,
    policyUsed: i.policyUsed,
    scanIdReused: i.scanIdReused,
    scanIdReusedReason: i.scanIdReused ? 'Same folder content and options as an earlier run: this run reused its scan id.' : null,
    ...(i.modules ? { modules: i.modules } : {}),
    ...(i.agentSetup ? { agentSetup: i.agentSetup } : {}),
    ...(i.machine ? { machine: i.machine } : {}),
    ...(i.mode !== undefined ? { mode: i.mode } : {}),
    ...(i.areas !== undefined ? { areas: i.areas } : {}),
    ...(i.agentsReport !== undefined ? { agentsReport: i.agentsReport } : {}),
    // Deprecated aliases for the whole 0.13.x line (gone in schema "8").
    recommendation: i.verdictValue,
    riskScore: i.riskScore,
    stateStatus: i.legacy.stateStatus,
    regressionCheckSkipped: i.legacy.regressionCheckSkipped,
    ...(i.legacy.regressionCheckSkippedReason ? { regressionCheckSkippedReason: i.legacy.regressionCheckSkippedReason } : {}),
    // Deprecated 0.12 aliases, same values as before: read `exit` and `verdict` instead.
    exitMeaning: i.legacy.exitMeaning,
    creditsWarning: i.legacy.creditsWarning,
    filesScanned: i.legacy.filesScanned,
    ...(i.legacy.rulesVersion !== undefined ? { rulesVersion: i.legacy.rulesVersion } : {}),
    ...(i.legacy.rulesApplied !== undefined ? { rulesApplied: i.legacy.rulesApplied } : {}),
    ...(i.legacy.rulesBreakdown !== undefined ? { rulesBreakdown: i.legacy.rulesBreakdown } : {}),
    ...(i.legacy.aiCodeIssues !== undefined ? { aiCodeIssues: i.legacy.aiCodeIssues } : {}),
  }
  return out
}


/** The words after `Exit 1: --strict stopped this run:` on the screen. No pass or fail words. */
export function strictStopReason(i: { regressionBlocks: boolean; blockingCount: number; degraded: boolean }): string {
  if (i.regressionBlocks) return '--check-regressions found that a rule that was clear before now has a finding'
  if (i.blockingCount > 0) return `${i.blockingCount} blocking ${i.blockingCount === 1 ? 'finding' : 'findings'}`
  // The verdict can only block on a blocking finding or an unfinished scan, so nothing else reaches here.
  return 'the scan did not finish'
}
