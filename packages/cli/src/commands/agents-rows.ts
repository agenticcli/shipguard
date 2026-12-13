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
import { isSafeMode } from '../core/telemetry-config.js'
import { evaluateServedRows, type LocalFacts } from '../modules/fact-rows/index.js'
import { switchIsOn, withTokens } from '../modules/token.js'
import type { PaidRowsView } from '../modules/agent-card/screen.js'
import { logger } from '../utils/logger.js'

/** The module token that asks the server for the rows list (see src/modules/token.ts). */
export const ROWS_TOKEN = 'sgmod-fact-rows'

/** What the signed fetch hands back that this file reads: each rule's id and patterns. */
export type FetchedRule = { id: string; matcher: { patterns: string[] } }

export interface RowsDeps {
  /** true when this person is signed in (a stored sign-in or an API key). Default: look at the machine. */
  signedIn?: () => boolean
  /** The signed rules fetch. Default: the Pro scan's own. Must throw on any verification failure. */
  fetchRules?: (frameworks: string[], apiUrl: string, scanId: string) => Promise<readonly FetchedRule[]>
  apiUrl?: string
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

async function defaultFetch(frameworks: string[], apiUrl: string, scanId: string): Promise<readonly FetchedRule[]> {
  const r = await fetchProRules(frameworks, undefined, apiUrl, scanId)
  return r.rules
}

/** Ask for the rows (when signed in), check them against what this machine showed, and say what happened. Never throws. */
export async function loadPaidRows(local: LocalFacts, deps: RowsDeps = {}, homeDir?: string): Promise<PaidRowsView> {
  // Safe mode means nothing leaves this machine beyond signing in: no request for rows either.
  if (isSafeMode()) return { state: 'off' }
  if (!(deps.signedIn ?? (() => defaultSignedIn(homeDir)))()) return { state: 'off' }
  try {
    const frameworks = withTokens(['generic'], [ROWS_TOKEN]).frameworks
    const rules = await (deps.fetchRules ?? defaultFetch)(frameworks, deps.apiUrl ?? DEFAULT_API_URL, randomUUID())
    // The module's own switch rule must be in the verified reply; without it the rows are not used at all.
    if (!switchIsOn(ROWS_TOKEN, rules)) {
      logger.warn('agents: the reply has no rows switch, no paid rows will be shown')
      return { state: 'not-loaded', reason: 'no rows are published right now' }
    }
    const result = evaluateServedRows(rules, local)
    return { state: 'loaded', open: result.open, clear: result.clear, ignored: result.ignored, skipped: result.skipped }
  } catch (err) {
    const code = err instanceof ProFetchError ? err.code : null
    logger.warn(`agents: paid rows were not loaded${code ? ` [${code}]` : ''}: ${(err as Error).message}`)
    return { state: 'not-loaded', reason: (code && REASONS[code]) || 'the reply could not be read' }
  }
}
