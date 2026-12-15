/**
 * agents-rows.ts: the one place `agents` asks the server for rows (the I/O around the pure row engine).
 *
 * - Free or signed out: no request, nothing printed (state `off`).
 * - Signed in: ask through the same signed rules fetch the Pro scan uses. The reply is verified there; a reply that does not
 *   verify, a refusal or a network failure gives NO rows and one plain line (state `not-loaded`). Never a partial list.
 * - The rows stay in memory. They are matched against what this run read from the machine and printed; nothing is written.
 * - Which rows exist, their thresholds and their words are data in the signed reply, not text in this program.
 */
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { loadCredentials } from '../core/auth.js'
import { DEFAULT_API_URL } from '../core/plan-client.js'
import { fetchProRules, ProFetchError, type ProFetchErrorCode } from '../core/pro-scanner.js'
import { acctFromAccessToken, hasPaidPlan, readAccountCache, type PlanRead } from '../core/plan.js'
import type { PlanServerBlock } from '../core/plan-types.js'
import { getConfigDir, isSafeMode } from '../core/telemetry-config.js'
import type { AccountView } from '../modules/report/index.js'
import { evaluateServedRows, type LocalFacts } from '../modules/fact-rows/index.js'
import { switchIsOn, withTokens } from '../modules/token.js'
import { REQUEST_TIMEOUT_SECONDS } from '../core/request-timeout.js'
import type { PaidRowsView } from '../modules/agent-card/screen.js'
import { logger } from '../utils/logger.js'

/** The module token that asks the server for the rows list (see src/modules/token.ts). */
export const ROWS_TOKEN = 'sgmod-fact-rows'

/** What the signed fetch hands back that this file reads: each rule's id and patterns. */
export type FetchedRule = { id: string; matcher: { patterns: string[] } }

/** What the default fetch saw beyond the rules: the signed plan document that came with the reply, or why the fetch failed. */
export interface RowsSink {
  plan?: PlanRead | null
  errorCode?: ProFetchErrorCode
  /** True when the failure was the request limit (the code is then SERVER_ERROR). */
  timedOut?: boolean
}

export interface RowsDeps {
  /** true when this person is signed in (a stored sign-in or an API key). Default: look at the machine. */
  signedIn?: () => boolean
  /** The signed rules fetch. Default: the Pro scan's own. Must throw on any verification failure. */
  fetchRules?: (frameworks: string[], apiUrl: string, scanId: string) => Promise<readonly FetchedRule[]>
  apiUrl?: string
  /** Filled by the default fetch (the plan document of the reply, or the failure code). Read by `readAccountView`. */
  sink?: RowsSink
  /** Replaces the read of the cached plan document (tests). Default: the verified cache in the config folder. */
  cachedPlan?: () => Promise<PlanRead | null>
}

const REASONS: Readonly<Partial<Record<ProFetchErrorCode, string>>> = {
  AUTH_FAILED: 'sign-in was not accepted',
  INSUFFICIENT_CREDITS: 'no scans left on this plan',
  ALLOWANCE_USED: 'no scans left on this plan',
  PLAN_INACTIVE: 'no active Pro plan',
  RATE_LIMITED: 'too many requests, try again later',
  BUNDLE_INVALID: 'the reply could not be verified',
  FRESHNESS_EXPIRED: 'the reply could not be verified',
  NO_ACTIVE_RELEASE: 'no rules are published right now',
  PLATFORM_UNAVAILABLE: 'the service is unavailable right now',
  SERVER_ERROR: 'the service could not be reached',
}

/**
 * The sign-in belongs to this account's own home folder. A run pointed at another home folder (a test, a sandbox) is never
 * treated as signed in, so it can never ask for rows with the real account.
 */
function defaultSignedIn(homeDir: string | undefined): boolean {
  if (homeDir !== undefined && homeDir !== homedir()) return false
  if ((process.env['SHIPGUARD_API_KEY'] ?? '') !== '') return true
  try {
    return loadCredentials() !== null
  } catch (err) {
    logger.warn(`agents: sign-in file could not be read, no paid rows will be requested: ${(err as Error).message}`)
    return false
  }
}

async function defaultFetch(frameworks: string[], apiUrl: string, scanId: string, sink?: RowsSink): Promise<readonly FetchedRule[]> {
  const r = await fetchProRules(frameworks, undefined, apiUrl, scanId, undefined, { rowsOnly: true })
  if (sink) sink.plan = r.plan
  return r.rules
}

/**
 * The rows out of a verified rule list that carried the rows switch: matched against what this machine showed. Used by `scan agents`
 * (its own request) and by `scan full` (the one rulebook request of the scan). The caller checks the switch first.
 */
export function paidRowsFromRules(rules: readonly FetchedRule[], local: LocalFacts): PaidRowsView {
  const result = evaluateServedRows(rules, local)
  return { state: 'loaded', open: result.open, clear: result.clear, ignored: result.ignored, skipped: result.skipped, ...(result.overCap !== undefined && { overCap: result.overCap }) }
}

/** Ask for the rows (when signed in), check them against what this machine showed, and say what happened. Never throws. */
export async function loadPaidRows(local: LocalFacts, deps: RowsDeps = {}, homeDir?: string): Promise<PaidRowsView> {
  // Safe mode means nothing leaves this machine beyond signing in: no request for rows either.
  if (isSafeMode()) return { state: 'off' }
  if (!(deps.signedIn ?? (() => defaultSignedIn(homeDir)))()) return { state: 'off' }
  try {
    // Rows only: the token alone, no general rule set. It still uses one monthly scan: every Pro rulebook download does (a Free run never uses one).
    const frameworks = withTokens([], [ROWS_TOKEN]).frameworks
    const rules = await (deps.fetchRules ?? ((f, u, s) => defaultFetch(f, u, s, deps.sink)))(frameworks, deps.apiUrl ?? DEFAULT_API_URL, randomUUID())
    // The module's own switch rule must be in the verified reply; without it the rows are not used at all.
    if (!switchIsOn(ROWS_TOKEN, rules)) {
      logger.warn('agents: the reply has no rows switch, no paid rows will be shown')
      return { state: 'not-loaded', reason: 'no rows are published right now' }
    }
    return paidRowsFromRules(rules, local)
  } catch (err) {
    const code = err instanceof ProFetchError ? err.code : null
    const timedOut = err instanceof ProFetchError && err.timedOut
    if (deps.sink && code) deps.sink.errorCode = code
    if (deps.sink && timedOut) deps.sink.timedOut = true
    logger.warn(`agents: paid rows were not loaded${code ? ` [${code}]` : ''}: ${(err as Error).message}`)
    return { state: 'not-loaded', reason: timedOut ? `the service did not answer within ${REQUEST_TIMEOUT_SECONDS} seconds` : (code && REASONS[code]) || 'the reply could not be read' }
  }
}

/** The verified cached plan document of the signed-in account, or null. Never throws, never asks the network. */
async function defaultCachedPlan(): Promise<PlanRead | null> {
  try {
    const creds = loadCredentials()
    const acct = creds ? acctFromAccessToken(creds.accessToken) : null
    if (acct === null) return null
    return await readAccountCache(getConfigDir(), { acct, now: Date.now() })
  } catch (err) {
    logger.debug(`agents: cached plan not read: ${(err as Error).message}`)
    return null
  }
}

/**
 * Who is running this: signed out, signed in on Free, signed in on Pro, or signed in with a plan that is not known.
 * The plan comes from the signed plan document (the reply of this run, else the verified cache) and never from a guess:
 * rows that loaded mean Pro; otherwise the document's own account status decides; a refusal for no active plan means Free.
 * The plan name and the usage sentence are the server's own words. Used/allowance numbers are passed only when the signed
 * document carries both as whole numbers; else the usage sentence stays. No email, id or key is read.
 */
export async function readAccountView(paid: PaidRowsView, deps: RowsDeps = {}, homeDir?: string): Promise<AccountView> {
  if (!(deps.signedIn ?? (() => defaultSignedIn(homeDir)))()) return { signedIn: false, plan: null }
  let read: PlanRead | null = deps.sink?.plan ?? null
  if (read === null && !isSafeMode()) read = await (deps.cachedPlan ?? (deps.signedIn ? async () => null : defaultCachedPlan))()
  const server = read?.block.server ?? null
  const status = server?.account?.status
  let plan: AccountView['plan'] = null
  if (paid.state === 'loaded') plan = 'pro'
  else if (status !== undefined && status !== 'unsupported') plan = hasPaidPlan(status) ? 'pro' : 'free'
  else if (deps.sink?.errorCode === 'PLAN_INACTIVE') plan = 'free'
  const proAreas = server?.proAdds?.areas.length
  if (plan !== 'pro') {
    // A plan that could not be read because the request timed out or was refused for volume says so, not "offline".
    const notVerified = plan === null ? (deps.sink?.timedOut ? 'timeout' : deps.sink?.errorCode === 'RATE_LIMITED' ? 'rate-limited' : undefined) : undefined
    return { signedIn: true, plan, ...(notVerified ? { notVerified } : {}), ...(proAreas !== undefined && proAreas > 0 ? { proAreas } : {}) }
  }
  return proAccountView(server)
}

/** The account of a signed-in Pro plan from the signed plan data: the plan's own name, its usage words and (only when both are given) the two scan numbers. */
export function proAccountView(server: PlanServerBlock | null): AccountView {
  return {
    signedIn: true,
    plan: 'pro',
    ...(server?.label ? { planName: server.label } : {}),
    ...(server?.usage?.text ? { usageText: server.usage.text } : {}),
    // The two whole numbers, only when the signed document carried both (plan.ts keeps them as a pair or not at all).
    ...(server?.usage?.used !== undefined && server.usage.allowance !== undefined ? { scansUsed: server.usage.used, scansAllowance: server.usage.allowance } : {}),
  }
}
