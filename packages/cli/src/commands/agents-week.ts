/**
 * agents-week.ts: `shipguard agents --week`, the look-back over the last 7 days of the coding agent's own session files.
 *
 * Own consent (session-history-read), asked on a terminal only: `--json`, a pipe and a coding agent never ask (a stored yes counts).
 * Counts and names only: no session text is kept; the findings file keeps counts only (no names); nothing is sent. The Codex reader is not built and says so.
 * Stops at the 120 second budget or the 5,000 file cap and says "partial week".
 */
import { homedir } from 'node:os'
import { join } from 'node:path'
import { hasConsent, recordConsent } from '../modules/consent.js'
import { detectAgent } from '../core/telemetry.js'
import { logger } from '../utils/logger.js'
import { UPGRADE_COMMAND } from '../modules/report/account.js'
import { DEFAULT_LIMITS, compareWeeks, readCodexSessions, readSessions, summarizeWeek } from '../modules/session-history/index.js'
import type { CodexRead } from '../modules/session-history/index.js'
import type { ReadReport, SetupFacts, WeekComparison, WeekSummary } from '../modules/session-history/index.js'
import type { SessionReader } from '../modules/session-history/index.js'

const DAY_MS = 24 * 60 * 60 * 1000
/** The folder Claude Code keeps its session files in, under the home folder. */
export const SESSIONS_DIR = '.claude/projects'

export interface WeekDeps {
  homeDir?: string
  now?: () => Date
  /** Replaces the question (tests). Default: the stored consent, else the terminal question (never with --json). */
  consent?: () => Promise<boolean>
  reader?: SessionReader
  /** The answer to the same question already given in this run (the history question): asked once, never twice. */
  asked?: { ok: boolean; reason: string }
  /** The settings folder the consent is kept in (tests). Default: the user's own. */
  consentDir?: string
  /** Replaces the read limits (tests). */
  limits?: { maxFiles?: number; timeBudgetMs?: number }
  /** Replaces the clock the read budget runs on, in ms (tests). */
  clock?: () => number
}

export interface WeekOptions {
  json?: boolean
  /** The plan is Pro: the details (names, used versus allowed, the week before) are included. Default: a Free run, counts only. */
  pro?: boolean
}

export interface Coverage {
  filesRead: number
  partial: boolean
  /** Why the week is partial, in plain words; null when it is not. */
  why: string | null
  filesOverLimit: number
  filesNotReached: number
}

/** What a Free run gets in place of the details: the counts are there; the names and the comparison are not. */
export const FREE_DETAILS = { included: false, how: UPGRADE_COMMAND } as const

export type LookBack =
  | { status: 'no-consent'; reason: string; message: string }
  | { status: 'not-read'; message: string }
  | { status: 'no-data'; coverage: Coverage; codex: CodexRead }
  | {
    status: 'read'
    window: { since: string; until: string }
    coverage: Coverage
    /** Free: the counts only (no tool, server, hook or sub-agent name, no used-versus-allowed list). */
    thisWeek: WeekSummary | Pick<WeekSummary, 'totals'>
    lastWeek: WeekSummary | null
    comparison: WeekComparison | null
    /** Present on a Free run only: the details are not included, and how to get them. */
    details?: typeof FREE_DETAILS
    codex: CodexRead
  }

/**
 * The look-back as it is kept in the findings file: the status, the window, the coverage and the counts. No server, tool, hook or
 * sub-agent name and no comparison is written, so the look-back stores nothing beyond counts.
 */
export function lookBackForDisk(look: LookBack): unknown {
  if (look.status !== 'read') return look
  const { window, coverage, details, codex } = look
  return {
    status: look.status, window, coverage, thisWeek: { totals: look.thisWeek.totals },
    ...(look.lastWeek !== null ? { lastWeek: { totals: look.lastWeek.totals } } : {}),
    ...(details !== undefined ? { details } : {}), codex,
  }
}

export interface LookBackResult {
  lookBack: LookBack
  /** The one weekly line for the report; null when there is no weekly data (nothing is printed then). */
  line: string | null
  /** A plain line when the question was refused or could not be asked; null otherwise. */
  note: string | null
}

const REFUSED: Record<string, string> = {
  AGENT_MODE: 'a coding agent started this run, and an agent cannot answer for you. Run `shipguard agents --week` yourself in a terminal.',
  NOT_A_TERMINAL: 'the question needs a person at a terminal. Run `shipguard agents --week` yourself in a terminal.',
  DECLINED: 'you answered no.',
  TIMED_OUT: 'no answer was given.',
  WRITE_FAILED: 'your answer could not be saved.',
}

/** How a configured name looks inside a tool call: any character a call cannot carry becomes an underscore. */
const callForm = (name: string): string => name.replace(/[^A-Za-z0-9_-]/g, '_')

/**
 * The tool servers configured, by the name a call carries. A call to a claude.ai connector is `claude_ai_<name>` and a call to a plugin's
 * server is `plugin_<plugin>_<server>`: a called name is counted as configured when the connector or the plugin server is.
 */
export function mappedServers(configured: readonly string[], called: readonly string[]): string[] {
  const forms = configured.map(callForm)
  const out = new Set<string>(forms)
  for (const c of called) {
    if (c.startsWith('claude_ai_') && forms.includes(c.slice('claude_ai_'.length))) out.add(c)
    else if (c.startsWith('plugin_') && forms.some((f) => f.length > 0 && c.length > 'plugin_'.length + f.length && c.endsWith(`_${f}`))) out.add(c)
  }
  return [...out]
}

function coverageOf(report: ReadReport, maxFiles: number, budgetMs: number): Coverage {
  const over = report.skipped.filesOverLimit
  const notReached = report.skipped.filesNotReached
  const timeStop = report.stoppedBy === 'time'
  const why = timeStop ? `stopped at the ${Math.max(1, Math.round(budgetMs / 1000))} second limit` : over > 0 ? `only the newest ${maxFiles} session files were read` : null
  return { filesRead: report.filesRead, partial: why !== null, why, filesOverLimit: over, filesNotReached: notReached }
}

const plural = (n: number, one: string, many: string): string => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`

function movement(now: number, before: number): string {
  return now > before ? 'up' : now < before ? 'down' : 'the same'
}

/** The weekly line: counts only. Null when there is no weekly data. A Free run (`pro` false) names no detail and says how to get it. */
export function weekLine(week: WeekSummary, last: WeekSummary | null, cov: Coverage, pro = true): string | null {
  if (week.totals.sessions === 0) return null
  const t = week.totals
  const parts = [
    plural(t.sessions, 'session', 'sessions'), plural(t.toolCalls, 'tool call', 'tool calls'),
    plural(t.permissionRefusals, 'permission refusal', 'permission refusals'), plural(t.hookDenials, 'hook refusal', 'hook refusals'),
  ]
  const vs = last !== null && last.totals.sessions > 0 ? `; tool calls ${movement(t.toolCalls, last.totals.toolCalls)} on the week before` : ''
  const coverage = `Read ${plural(cov.filesRead, 'session file', 'session files')}${cov.partial ? `; partial week: ${cov.why}` : ''}.`
  if (!pro) return `Last 7 days: ${parts.join(', ')}. ${coverage} Counts only. For the details by tool, server and hook: ${UPGRADE_COMMAND}`
  return `Last 7 days: ${parts.join(', ')}${vs}. ${coverage} Counts and names only.`
}

/** Runs the look-back. Never throws: a read problem is a plain line and no weekly data. */
export async function runLookBack(setup: SetupFacts, o: WeekOptions, deps: WeekDeps = {}): Promise<LookBackResult> {
  let refused: string | null = null
  const ask =
    deps.consent ??
    (async (): Promise<boolean> => {
      const dir = deps.consentDir !== undefined ? { dir: deps.consentDir } : {}
      if (hasConsent('session-history-read', dir)) return true
      if (deps.asked !== undefined) {
        if (!deps.asked.ok) refused = deps.asked.reason
        return deps.asked.ok
      }
      if (detectAgent() !== 'none') {
        refused = 'AGENT_MODE'
        return false
      }
      const r = await recordConsent('session-history-read', { ...dir, ...(o.json ? { isTerminal: () => false } : {}) })
      if (!r.ok) refused = r.reason
      return r.ok
    })
  if (!(await ask())) {
    const reason = refused ?? 'DECLINED'
    const message = `Look-back not read: ${REFUSED[reason] ?? 'no consent.'}`
    return { lookBack: { status: 'no-consent', reason: reason.toLowerCase().replace(/_/g, '-'), message }, line: null, note: message }
  }
  const nowMs = (deps.now ? deps.now() : new Date()).getTime()
  const maxFiles = deps.limits?.maxFiles ?? DEFAULT_LIMITS.maxFiles
  const budget = deps.limits?.timeBudgetMs ?? DEFAULT_LIMITS.timeBudgetMs
  const root = join(deps.homeDir ?? homedir(), SESSIONS_DIR)
  const common = { roots: [root], ...(deps.reader ? { reader: deps.reader } : {}), ...(deps.clock ? { now: deps.clock } : {}) }
  const clock = deps.clock ?? Date.now
  const started = clock()
  try {
    const week = await readSessions({ ...common, since: nowMs - 7 * DAY_MS, until: nowMs, limits: { maxFiles, timeBudgetMs: budget } })
    const coverage = coverageOf(week.report, maxFiles, budget)
    const called = week.sessions.flatMap((s) => Object.keys(s.mcp))
    const facts: SetupFacts = { ...setup, serversConfigured: mappedServers(setup.serversConfigured, called) }
    const thisWeek = summarizeWeek(week.sessions, facts)
    // Last week only when time is left of the same budget: a partial week is never compared as if it were whole.
    const left = budget - (clock() - started)
    let lastWeek: WeekSummary | null = null
    // A Free run has no week-on-week comparison, so it does not read the week before.
    if (o.pro === true && !coverage.partial && left > 1000) {
      const prev = await readSessions({ ...common, since: nowMs - 14 * DAY_MS, until: nowMs - 7 * DAY_MS, limits: { maxFiles, timeBudgetMs: left } })
      if (!coverageOf(prev.report, maxFiles, left).partial) lastWeek = summarizeWeek(prev.sessions, facts)
    }
    const codex = readCodexSessions()
    // No weekly line, but a person who asked for --week is still told Codex use is not checked.
    if (thisWeek.totals.sessions === 0) return { lookBack: { status: 'no-data', coverage, codex }, line: null, note: codex.reason }
    const window = { since: new Date(nowMs - 7 * DAY_MS).toISOString(), until: new Date(nowMs).toISOString() }
    if (o.pro !== true) {
      return { lookBack: { status: 'read', window, coverage, thisWeek: { totals: thisWeek.totals }, lastWeek: null, comparison: null, details: FREE_DETAILS, codex }, line: weekLine(thisWeek, null, coverage, false), note: null }
    }
    const comparison = lastWeek !== null ? compareWeeks(thisWeek, lastWeek) : null
    return { lookBack: { status: 'read', window, coverage, thisWeek, lastWeek, comparison, codex }, line: `${weekLine(thisWeek, lastWeek, coverage) ?? ''} ${codex.reason}`.trim(), note: null }
  } catch (err) {
    logger.debug(`agents --week: look-back failed: ${(err as Error).message}`)
    const message = 'Look-back not read: the session files could not be read.'
    return { lookBack: { status: 'not-read', message }, line: null, note: message }
  }
}
