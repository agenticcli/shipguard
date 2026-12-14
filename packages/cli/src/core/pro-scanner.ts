import * as path from 'node:path'
import * as os from 'node:os'

import { getAuthToken, RefreshUnavailableError } from './auth.js'
import { requestSignal, isTimeoutError, timeoutLine, RequestTimedOutError } from './request-timeout.js'
import { clientHelloHeaders, newNonce, acctFromAccessToken, readAccountReply, type PlanRead } from './plan.js'
import { cleanPath, safeServerText, TEXT_CAPS } from './safe-text.js'
import { logger } from '../utils/logger.js'
import { acceptGuidance, manifestGuidanceDigests } from './guidance.js'
import { CLI_VERSION } from './telemetry.js'
// The verifyAndDecryptBundle and verifyRuleBundle imports were removed (retired paths).
// Both functions are permanently disabled tombstones. Any call to them throws
// 'legacy-bundle-rejected: attestation required'. The import is removed so any
// accidental re-introduction fails at compile time.
import { verifyBundleResponse } from './release-verify.js'
import type { QualityGateRule, FileInfo, Policy, Finding, Confidence } from '@agenticcli/shared'
import { minimatch } from 'minimatch'
import { DEFAULT_IGNORE, isDirectoryRule } from './ignore.js'
import { runCoderefRules, type CoderefRule, type DispatchTable, type ChecksumManifest } from './coderef-dispatch.js'
// Shared suppression helper  — the SUPPRESS_RE / isLineSuppressed
// logic now lives in suppression.ts so free-tier checks honor it too. Behavior here
// is byte-identical to the inlined version it replaces.
import { canBeDismissedByEdit, isLineSuppressed } from './suppression.js'
import { assertTrustedApiUrl } from '../utils/trust.js'
// Phase D.1 — re2js-v1 adapter (ReDoS-immune linear-time engine) replaces native-v1 as default.
// native-v1 is retained as a fallback export but no longer the active executor.
// parseFlags is still imported for atomic bundle compile validation (Phase B.3).
import { re2jsV1Executor, nativeV1Executor, parseFlags } from '@agenticcli/matcher-contract'
import { installRe2jsCompileCache, compileCached } from './re2js-compile-cache.js'
import type { PatternMatcher, FilePresenceMatcher, FileRelationshipMatcher, ExecCtx, AntiPatternScope } from '@agenticcli/matcher-contract'
import { RE2JS } from 're2js'
import { buildPrefilter, FileProbe, mayMatch, prefilterControl, type RulePrefilter } from './rule-prefilter.js'

// The active executor for pro-rule evaluation. re2js-v1 provides linear-time
// ReDoS-immune matching on all RE2-compatible patterns (222/222 corpus rules pass
// Gate B RE2-compatibility check). native-v1 is available as a fallback.
// Perf wrapper OUTSIDE the frozen re2js-v1 adapter (which must stay byte-identical so
// RE2JS_V1_RUNTIME_ID and published Pro bundles remain valid). See re2js-compile-cache.ts.
installRe2jsCompileCache()
const activeExecutor = re2jsV1Executor

// Default floor file path — persisted in the user's home directory.
// Callers may override via the floorPath parameter (for tests and custom installs).
const DEFAULT_FLOOR_PATH = path.join(os.homedir(), '.shipguard', 'release-floor.json')

/**
 * a HARD, NON-DEGRADABLE uncheckable-scan error. The server fail-closed because it would
 * have signed an EMPTY rule bundle (NO_RULES_APPLIED, HTTP 422). A scan that applied ZERO rules
 * checked nothing and MUST NOT be reported green: the CLI surfaces this as exit 3 (RUNTIME_ERROR),
 * NOT a degraded free scan (which, under the A1 contract, completes with exit 0 +
 * `degraded`/`degradedReasons` in the JSON output). This is the §11.1 contract — "Pro-fetch
 * failure → loud error + exit 3; do NOT degrade to a free scan and report green". Distinct from
 * a transient outage (network/503), which legitimately degrades.
 *
 * UNCHANGED by the fix below: NoRulesAppliedError already always fails loud
 * (exit 3) regardless of --allow-degraded — that invariant predates this change and is out of
 * scope for it.
 */
export class NoRulesAppliedError extends Error {
  readonly code = 'NO_RULES_APPLIED' as const
  constructor(message: string) {
    super(message)
    this.name = 'NoRulesAppliedError'
  }
}

/**
 * Stable, distinct-per-failure-class codes for every OTHER way an explicit `--pro` rule fetch
 * can fail (auth, credits, rate limit, server/network, a structurally-invalid bundle, or the
 * server having no rule release to serve at all).
 *
 * prior to this change, every one of these classes was caught by scan.ts,
 * collapsed into a single generic message, and silently degraded to a free scan with exit 0 —
 * an agent that explicitly requested the pro gate saw exit 0 exactly when that gate did NOT run.
 * ProFetchError gives the caller (scan.ts) enough structure to fail loud (exit 3) by default,
 * with distinct machine-readable `code`s, while `--allow-degraded` remains available to opt back
 * into the old free-scan fallback.
 *
 * NO_ACTIVE_RELEASE added. Root cause: the rules backend throws a structured `NO_ACTIVE_RELEASE` ConvexError when no rule
 * release has ever been activated. Before this fix that code was NOT in this list, so it fell
 * through to the generic `SERVER_ERROR` bucket below — indistinguishable from a transient
 * outage, and silently degradable to a green free scan via `--allow-degraded`. This is exactly
 * why a real launch-day server-wide outage (no release ever activated since 2026-07-19) was
 * invisible: the CLI could not tell "retry me" apart from "nobody can get Pro rules right now."
 *
 * platform-unavailable-20261018: PLATFORM_UNAVAILABLE added. The hosted backend answers HTTP 503
 * `{"error": "...", "code": "PLATFORM_UNAVAILABLE"}` (+ `Retry-After`, `X-Platform-Status:
 * unavailable`, and NO `X-Credits-Remaining`) when it is over its plan limits or its deployment is
 * disabled. That is temporary and entirely on the server's side. Unmapped it fell into the generic
 * SERVER_ERROR bucket, so the user saw "Pro rules request failed [SERVER_ERROR]" and could not
 * tell it from their own network trouble.
 *
 * FRESHNESS_EXPIRED: the signed freshness token that comes with the Pro rules has run out. Pro rules
 * cannot be trusted right now; the user sees one plain "temporarily unavailable" message (exit 3).
 */
export type ProFetchErrorCode =
  | 'AUTH_FAILED'
  | 'INSUFFICIENT_CREDITS'
  | 'RATE_LIMITED'
  | 'SERVER_ERROR'
  | 'BUNDLE_INVALID'
  | 'NO_ACTIVE_RELEASE'
  | 'PLATFORM_UNAVAILABLE'
  | 'FRESHNESS_EXPIRED'
  /** 0.13: the server's own refusal codes (402). The allowance is used up / the account has no active plan. */
  | 'ALLOWANCE_USED'
  | 'PLAN_INACTIVE'

/** What a failed rulebook request still tells the caller: the verified plan read, the account, the server's own words. */
export interface ProFetchContext {
  /** The plan document that arrived with the refusal (verified against THIS request), or null. */
  plan: PlanRead | null
  /** `acct` hash of the signed-in account (for the account cache), or null. */
  acct: string | null
  /** The server's own error code (unsigned: it can only make an explicit --pro stricter). */
  serverCode: string | null
  /** The server's wording, already through safe-text. */
  serverText: string | null
}

export class ProFetchError extends Error {
  readonly code: ProFetchErrorCode
  /** Only populated for RATE_LIMITED and PLATFORM_UNAVAILABLE, when the server sends a usable `Retry-After` header. */
  readonly retryAfterSeconds?: number
  /** 0.13 plan data that came with the failure (the 402 refusals carry a signed account document). */
  context?: ProFetchContext
  /** True when the service did not answer within the request limit (the code stays SERVER_ERROR). */
  readonly timedOut: boolean
  constructor(code: ProFetchErrorCode, message: string, opts?: { retryAfterSeconds?: number; context?: ProFetchContext; timedOut?: boolean }) {
    super(message)
    this.name = 'ProFetchError'
    this.code = code
    this.retryAfterSeconds = opts?.retryAfterSeconds
    this.context = opts?.context
    this.timedOut = opts?.timedOut === true
  }
}

import {
  PlatformUnavailableError,
  isPlatformUnavailable,
  parseRetryAfterSeconds,
  PLATFORM_UNAVAILABLE_DEFAULT_MESSAGE,
  PRO_RULES_UNAVAILABLE_MESSAGE,
} from './platform-status.js'

/**
 * Reads `X-Credits-Remaining`. A missing, empty or non-numeric header means "balance unknown"
 * (e.g. the platform-unavailable response never carries it) — return undefined, never NaN and
 * never a made-up 0.
 */
function parseCreditsRemaining(headers: Headers): number | undefined {
  const raw = headers.get('X-Credits-Remaining')
  if (raw === null || raw.trim() === '') return undefined
  const credits = Number(raw.trim())
  return Number.isFinite(credits) ? credits : undefined
}

/**
 * A rule title from the signed rulebook, through safe-text once, here, so every channel (screen, JSON, SARIF, report, gate text)
 * gets the clean form. A title with nothing printable left falls back to the rule id, and says so.
 */
function cleanRuleTitle(id: string, title: unknown): string {
  const clean = safeServerText(title, TEXT_CAPS.title, { keepFileNames: true })
  if (clean !== null) return clean
  logger.warn(`[shipguard] Rule ${cleanPath(id)} has no printable title; its id is shown instead.`)
  return cleanPath(id)
}

/**
 * Server-provided error wording (a body `error` field, an HTTP reason phrase) passes safe-text before it is kept in an
 * error message: no escape sequences, no links, bounded length. A value with nothing printable left becomes `fallback`.
 */
/**
 * A served rule arrives without its category (the signed manifest does not carry it), but its id is
 * `<framework>.<category segment>.<slug>`. The segment maps onto the CLI's closed category union the same way the
 * bundled corpus does (the first group below is the bundle build's map), so path sense and the key rules treat a
 * served finding exactly like a bundled one. The second group maps the served-only segments by the defect class
 * they describe. An unknown segment returns null: the caller keeps its fallback and nothing is skipped on a guess.
 */
const CATEGORY_BY_RULE_SEGMENT: Readonly<Record<string, QualityGateRule['category']>> = {
  // as the bundled corpus
  secrets: 'secrets', auth: 'auth', injection: 'injection', crypto: 'crypto', config: 'config',
  cors: 'deployment', tls: 'config', xss: 'injection', rls: 'database',
  // categories that already are CLI categories
  payments: 'payments', database: 'database', deployment: 'deployment', 'supply-chain': 'supply-chain',
  // served-only segments, by defect class
  sqli: 'injection', 'code-injection': 'injection', ssrf: 'injection', traversal: 'injection', path: 'injection',
  xxe: 'injection', deserialization: 'injection', prototype: 'injection', 'prototype-pollution': 'injection', redirect: 'injection',
  csrf: 'auth', jwt: 'auth', roles: 'auth', middleware: 'auth',
}

export function categoryFromRuleId(ruleId: string): QualityGateRule['category'] | null {
  const segment = ruleId.split('.')[1]
  return segment !== undefined && Object.prototype.hasOwnProperty.call(CATEGORY_BY_RULE_SEGMENT, segment) ? CATEGORY_BY_RULE_SEGMENT[segment] : null
}

function safeServerError(value: unknown, fallback: string): string {
  return safeServerText(value, TEXT_CAPS.limit) ?? fallback
}

/**
 * The only things a failed matcher may say about itself: the rule id and one of these codes. The pattern text, the
 * flags and the engine's own message never leave this file (PG8: a served rule's expression is memory-only and is
 * never written to a finding, a warning, a report or a log).
 */
export type MatcherErrorCode =
  | 'MATCHER_FLAGS_INVALID'
  | 'MATCHER_PATTERN_INVALID'
  | 'MATCHER_ANTI_PATTERN_INVALID'
  | 'MATCHER_REQUIRES_PATTERN_INVALID'
  | 'MATCHER_ENGINE_ERROR'

const matcherError = (ruleId: string, code: MatcherErrorCode): string => `Rule ${ruleId}: ${code}`

/** What a served rulebook request returns (0.13 additions beside the rules: the plan read and the partial flag). */
export interface ProFetchResult {
  rules: QualityGateRule[]
  creditsRemaining: number | undefined
  rulesVersion?: string
  /** The signed plan document that arrived with this reply (verified against this request's nonce and scan id). */
  plan: PlanRead | null
  /** `acct` hash of the signed-in account, or null. */
  acct: string | null
  /** Envelope v2: the served tiers are narrower than the rulebook this request should get (RULEBOOK_PARTIAL). */
  partial: boolean
  /** Envelope v2: the tiers that were served (open tokens). Null for an envelope v1 reply. */
  tiersApplied: string[] | null
  /** Per-rule area names (`area` in the signed rule list), for the first-Pro receipt. */
  areaByRuleId: Record<string, string>
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** `fix` and `why` of a checked guidance entry, as the keys a rule carries; nothing for a rule without one. */
const guidanceFields = (g: { fix?: string; why?: string } | undefined): { fix?: string; why?: string } => ({
  ...(g?.fix !== undefined ? { fix: g.fix } : {}),
  ...(g?.why !== undefined ? { why: g.why } : {}),
})

export async function fetchProRules(
  frameworks: string[],
  categories: string[] | undefined,
  apiUrl: string,
  scanId?: string,
  floorPath?: string,
  options?: {
    /** The agent setup report asks for its fact rows only: check the answer against those rules alone (see verifyBundleResponse). */
    rowsOnly?: boolean
  },
): Promise<ProFetchResult> {
  assertTrustedApiUrl(apiUrl)
  // pass apiUrl through so a raw SHIPGUARD_API_KEY is exchanged for an
  // access token against the SAME configured API base this call targets.
  // The token refresh and the API-key exchange can ALSO receive the platform-unavailable 503
  // (review 2026-10-18, finding 1): that is not an auth problem, so it must not become
  // "Run `shipguard login`". The auth layer throws PlatformUnavailableError; re-wrap it here.
  let token: string | null
  try {
    token = await getAuthToken(apiUrl)
  } catch (err) {
    if (err instanceof PlatformUnavailableError) {
      throw new ProFetchError('PLATFORM_UNAVAILABLE', err.message, { retryAfterSeconds: err.retryAfterSeconds })
    }
    // Refresh rate limited / 5xx / unreachable after retries: a wait-and-retry problem, not a login problem (exit 3).
    if (err instanceof RefreshUnavailableError) {
      // A refresh that did not answer in time is a time-out, not a rate limit.
      if (err.timedOut) throw new ProFetchError('SERVER_ERROR', err.message, { timedOut: true })
      throw new ProFetchError('RATE_LIMITED', err.message, { retryAfterSeconds: err.retryAfterSeconds })
    }
    if (err instanceof RequestTimedOutError) throw new ProFetchError('SERVER_ERROR', err.message, { timedOut: true })
    throw err
  }
  if (!token) throw new ProFetchError('AUTH_FAILED', 'Not authenticated. Run `shipguard login` first.')
  // 0.13 client hello: asks for envelope v2 and a signed plan document bound to this request (a nonce nobody can replay).
  // A server that ignores the hello answers as before (legacy reply), which this function handles as well.
  const acct = acctFromAccessToken(token)
  const nonce = newNonce()

  // ScanId idempotency (scanId idempotency): send the CLI's stable scanId BOTH in the body AND as the
  // HTTP-idiomatic Idempotency-Key header, on EVERY attempt (a retry of the same scan reuses
  // the same scanId — runScan mints it once per logical scan). The server keys its credit
  // reservation on (userId, scanId), so a dropped-response retry re-fetches the already-paid
  // bundle instead of consuming a SECOND credit. Without this the server minted a fresh UUID
  // per request and every retry double-charged (money bug).
  let res: Response
  try {
    res = await fetch(`${apiUrl}/api/rules/fetch`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...clientHelloHeaders(CLI_VERSION, nonce),
        ...(scanId ? { 'Idempotency-Key': scanId } : {}),
      },
      body: JSON.stringify({ frameworks, categories, ...(scanId ? { scanId } : {}), wantsGuidance: true }),
      signal: requestSignal(),
    })
  } catch (networkErr: unknown) {
    if (isTimeoutError(networkErr)) throw new ProFetchError('SERVER_ERROR', timeoutLine('The rulebook service'), { timedOut: true })
    // fetch() itself threw (DNS failure, connection refused, timeout, TLS error, etc.) —
    // this is a SERVER_ERROR-class failure from the caller's perspective (transient,
    // worth a retry), not a distinct code of its own.
    const msg = networkErr instanceof Error ? networkErr.message : String(networkErr)
    throw new ProFetchError('SERVER_ERROR', `Network error contacting pro rules API: ${msg}`)
  }

  if (!res.ok) {
    // Read the JSON body ONCE, defensively, BEFORE any of the
    // status-specific branches below. A structured `code` field (e.g. NO_ACTIVE_RELEASE) can
    // legitimately arrive on ANY non-2xx status — the platform team, not this file, owns which
    // HTTP status a given ConvexError code gets mapped to (see the platform's
    // error-status mapping) — so we classify by CODE first and fall back to STATUS only when no
    // recognized code is present. A non-JSON/unparsable body is a normal case for some failure
    // classes (e.g. a bare 5xx from an upstream proxy) — errorBody stays undefined and
    // status-based classification below proceeds exactly as before.
    let errorBody: { code?: string; error?: string; account?: unknown } | undefined
    try {
      errorBody = await res.json() as { code?: string; error?: string; account?: unknown }
    } catch (parseErr: unknown) {
      const msg = parseErr instanceof Error ? parseErr.message : String(parseErr)
      console.error(
        `[shipguard] Pro-fetch error response body was not parsable JSON — falling back to ` +
        `HTTP-status classification: ${msg}`,
      )
    }

    // NO_ACTIVE_RELEASE — thrown by the rules backend when no rule
    // release has EVER been activated. This is a server-wide configuration gap (nobody's Pro scan
    // can get real rules right now), not a transient per-request blip, so it is classified by its
    // own distinct code ahead of every status-based branch below — see the ProFetchErrorCode
    // doc comment above for the full RCA.
    if (errorBody?.code === 'NO_ACTIVE_RELEASE') {
      throw new ProFetchError(
        'NO_ACTIVE_RELEASE',
        safeServerError(errorBody.error, 'No rule release has ever been activated on the server — Pro rules ' +
        'genuinely cannot be served right now (a server-side activation gap, not a transient outage).'),
      )
    }

    // PLATFORM_UNAVAILABLE — the hosted backend is over its plan limits or its deployment is
    // disabled (temporary, server-side). Detected by the body `code` on any status, or by the
    // `X-Platform-Status: unavailable` header on a 503 when the body is unreadable. Checked
    // before the status branches so it never falls into the generic 5xx SERVER_ERROR bucket.
    if (isPlatformUnavailable(res, errorBody)) {
      throw new ProFetchError(
        'PLATFORM_UNAVAILABLE',
        safeServerError(errorBody?.error, PLATFORM_UNAVAILABLE_DEFAULT_MESSAGE),
        { retryAfterSeconds: parseRetryAfterSeconds(res.headers) },
      )
    }

    if (res.status === 401) throw new ProFetchError('AUTH_FAILED', 'Auth expired. Run `shipguard login` again.')
    // 503 TOKEN_CHECK_UNAVAILABLE: the server cannot read its token revocation list. That is "the server is
    // unavailable" (retry later), never "sign in again" (that is 401).
    if (res.status === 503 && errorBody?.code === 'TOKEN_CHECK_UNAVAILABLE') {
      throw new ProFetchError('SERVER_ERROR', 'The rulebook service could not check your sign-in right now. Retry in a minute.', {
        retryAfterSeconds: parseRetryAfterSeconds(res.headers),
      })
    }
    if (res.status === 402) {
      // The server refused the rulebook and said why. With the hello the reply also carries a signed account
      // document: verified against THIS request (nonce and scan id), it is the only thing that can soften an
      // explicit --pro (decision v21-prolimit). Unsigned or unverified data can only make a run stricter.
      const plan = errorBody?.account === undefined ? null : await readAccountReply(errorBody.account, { acct, nonce, scanId: scanId ?? null, now: Date.now() })
      const serverCode = typeof errorBody?.code === 'string' && /^[A-Z_]{1,40}$/.test(errorBody.code) ? errorBody.code : null
      const serverText = safeServerText(errorBody?.error, TEXT_CAPS.limit)
      const code: ProFetchErrorCode = serverCode === 'ALLOWANCE_USED' ? 'ALLOWANCE_USED' : serverCode === 'PLAN_INACTIVE' ? 'PLAN_INACTIVE' : 'INSUFFICIENT_CREDITS'
      throw new ProFetchError(code, serverText ?? 'The server did not provide the rulebook for this scan.', {
        context: { plan, acct, serverCode, serverText },
      })
    }
    if (res.status === 429) {
      throw new ProFetchError(
        'RATE_LIMITED',
        `Rate limited (429): too many pro rule fetches.`,
        { retryAfterSeconds: parseRetryAfterSeconds(res.headers) },
      )
    }
    // 409 — scanId conflict/idempotency clash at the server. Not one of the named classes;
    // treated as SERVER_ERROR (transient — a fresh scanId/retry resolves it).
    if (res.status === 409) throw new ProFetchError('SERVER_ERROR', `Rule fetch conflict (409): ${safeServerError(res.statusText, 'conflict')}`)
    // a 422 with code NO_RULES_APPLIED is the server's fail-closed "I refused to sign an
    // empty bundle" signal. This is NOT a transient failure to degrade past — throw a HARD error
    // that the scan command maps to exit 3 and that SUPPRESSES the free-rule fallback.
    if (res.status === 422) {
      if (errorBody?.code === 'NO_RULES_APPLIED') {
        throw new NoRulesAppliedError(
          safeServerError(errorBody.error, 'Pro rule fetch resolved zero rules — the scan checked nothing (fail-closed). This is NOT a clean pass.'),
        )
      }
      const detail = safeServerError(errorBody?.error ?? res.statusText, 'unprocessable')
      throw new ProFetchError('BUNDLE_INVALID', `Rule fetch failed (422): ${detail}`)
    }
    if (res.status >= 500) throw new ProFetchError('SERVER_ERROR', `Rule fetch failed (${res.status}): ${safeServerError(res.statusText, 'server error')}`)
    throw new ProFetchError('SERVER_ERROR', `Rule fetch failed: ${safeServerError(res.statusText, 'server error')}`)
  }

  const credits = parseCreditsRemaining(res.headers)
  const rulesVersion = res.headers.get('X-Rules-Version') ?? undefined

  // Hardening: read the raw response text FIRST, then run duplicate-key
  // detection via parseStrictNoDup before any JSON.parse. Using res.json() directly
  // silently deduplicates keys before any detection can occur, making the duplicate-key check illusory.
  // We must use the CONTRACT'S parseStrictNoDup (from canonical.ts) on the COMPLETE
  // raw response string so that duplicate-key injection is rejected before crypto.
  let rawText: string
  try {
    rawText = await res.text()
  } catch (readErr: unknown) {
    // The answer started but did not finish within the limit.
    if (isTimeoutError(readErr)) throw new ProFetchError('SERVER_ERROR', timeoutLine('The rulebook service'), { timedOut: true })
    throw readErr
  }
  let responseJson: unknown
  try {
    const { parseStrictNoDup: parseStrict } = await import('@agenticcli/matcher-contract')
    responseJson = parseStrict(rawText)
  } catch {
    // The parser's message can quote the start of the response body: fixed wording and a code only.
    throw new ProFetchError(
      'BUNDLE_INVALID',
      'Rule fetch response rejected — duplicate-key or malformed JSON detected (RESPONSE_NOT_VALID_JSON)',
    )
  }

  // Phase C: attested format detection.
  // If the response contains a 'fullManifest' key, it is the new attested format.
  // Route through verifyBundleResponse for full cryptographic verification.
  if (responseJson && typeof responseJson === 'object' && 'fullManifest' in responseJson) {
    const bundleResponse = responseJson as {
      fullManifest: unknown
      corpusAttestation: unknown
      freshnessTok: unknown
      selectedRules: unknown
      bundleEnvelope: unknown
      account?: unknown
      /** Rule id to {fix, why}: only used when its digest equals the signed `guidanceDigest` of that manifest entry. */
      guidance?: unknown
    }

    const effectiveFloorPath = floorPath ?? DEFAULT_FLOOR_PATH
    const effectiveScanId = scanId ?? ''

    // The signed plan document (top-level sibling `account`): verified FIRST against this request's nonce and scan id.
    // Not verified or absent = no plan data (plain Free display); the bundle is judged on its own signatures below.
    const planRead = await readAccountReply(bundleResponse.account, { acct, nonce, scanId: effectiveScanId === '' ? null : effectiveScanId, now: Date.now() })

    // Envelope v2 (the server answered the hello): the request digest covers the categories THIS CLI sent, in the
    // order sent (`{}` with none), and the signed selection must equal them. Envelope v1: digest over `{}`, as ever.
    const rawEnvelope = bundleResponse.bundleEnvelope
    const isV2 = isRecord(rawEnvelope) && rawEnvelope['protocolVersion'] === '2'
    const sentCategories = categories !== undefined && categories.length > 0 ? categories : null

    const verifyResult = await verifyBundleResponse(
      bundleResponse,
      {
        scanId: effectiveScanId,
        frameworks,
        options: isV2 && sentCategories !== null ? { categories: sentCategories } : {},
        isPro: true,
        categories: sentCategories,
        // A verified LIVE plan document's tiers: a served selection narrower than these is RULEBOOK_PARTIAL.
        verifiedRulebookTiers: planRead.live ? (planRead.block.server?.capabilities?.rulebookTiers ?? null) : null,
        ...(options?.rowsOnly === true ? { rowsOnly: true } : {}),
      },
      effectiveFloorPath,
    )

    if (!verifyResult.ok) {
      if (verifyResult.freshnessExpired) {
        throw new ProFetchError(
          'FRESHNESS_EXPIRED',
          `${PRO_RULES_UNAVAILABLE_MESSAGE} (${verifyResult.reason})`,
        )
      }
      throw new ProFetchError(
        'BUNDLE_INVALID',
        `Attested bundle verification failed: ${verifyResult.reason}` +
        (verifyResult.nonSafe ? ' [non-safe exit]' : ''),
      )
    }

    // fix and why texts: each entry is checked against the digest in the signed manifest; a mismatch is dropped with one
    // stderr line and never fails the scan. No `guidance` key (an older server) = nothing to check, nothing printed.
    let guidanceById = new Map<string, { fix?: string; why?: string }>()
    if (bundleResponse.guidance !== undefined) {
      const checked = acceptGuidance(bundleResponse.guidance, manifestGuidanceDigests(bundleResponse.fullManifest))
      guidanceById = checked.accepted
      if (checked.dropped > 0) {
        console.error(`[shipguard] Ignored ${checked.dropped} fix/why ${checked.dropped === 1 ? 'text' : 'texts'} that did not match the signed release; the scan is not affected.`)
      }
    }

    // Map ExecutableRule[] → QualityGateRule[] for the existing scan pipeline.
    // use r.blocking for the blocking decision (not r.severity === 'error').
    //   The old code coerced blocking from the 3-value severity enum; that caused
    //   every signed rule to map to action='warn' since 'error' is not in the new
    //   5-value enum (critical|high|medium|low|info) and the condition was never true.
    // propagate ALL matcher fields from the ExecutableRule to QualityGateRule.
    //   The old code hardcoded fileGlob:'**/*' and dropped presenceRule/requiresFile/
    //   requiresPattern, causing file-presence and file-relationship rules to behave
    //   as if they had no targeting or context.
    // WHY 'as unknown as Record': ExecutableRule from the contract has no index signature —
    // it is a strict typed interface and does not allow arbitrary field access.
    // The delivered wire object carries all fields from the 20-field 0.5.0 schema
    // (including fileGlob, presenceRule, antiPatternScope, boundary) but the TypeScript
    // type only exposes the 14 originally typed fields. Going through unknown is the
    // safe, intentional approach for dynamic field access on a validated contract object.
    const rules = verifyResult.selectedRules.map(r => {
      const rAny = r as unknown as Record<string, unknown>

      // use r.action directly (the author's signed intent) rather than
      // reconstructing action from r.blocking. The prior code:
      //   action: (r.blocking === true ? 'block' : 'warn')
      // was wrong for medium-severity rules with action:block (e.g. a redirect rule with
      // severity:medium → blocking:false at build time (old severity-based derivation) →
      // reconstructed as action:'warn' here → production silently downgrades a BLOCK rule).
      // In build-manifest.ts, blocking = (action === 'block'), so both fields
      // are consistent. Using r.action directly is the correct single source of truth.
      const action = (rAny['action'] as string | undefined) ?? (r.blocking ? 'block' : 'warn')

      return {
        id: r.id,
        // Server wording: cleaned once here, so the JSON, SARIF, report and gate text all get the clean form.
        title: cleanRuleTitle(r.id, r.title),
        severity: r.severity as 'critical' | 'high' | 'medium' | 'low' | 'info',
        category: (r.categories?.[0] ?? categoryFromRuleId(r.id) ?? 'security') as QualityGateRule['category'],
        explanation: cleanRuleTitle(r.id, r.title),
        recommendation: '',
        action: action as QualityGateRule['action'],
        // Per-rule confidence (hardcoded-confidence fix): carry the rule's REAL signed confidence.
        // verifyBundleResponse has already fail-closed if any rule lacks confidence, so
        // r.confidence is guaranteed present here — never a silent HIGH default. Corpus
        // governance calibrates action to this value, and
        // deriveBlocking() + CLI output/JSON depend on it being the author's signed intent.
        confidence: r.confidence,
        matcher: {
          type: r.matcherType === 'pattern' ? 'pattern' : r.matcherType,
          // fileGlob: all 20 fields are hashed in 0.5.0 and delivered on the wire.
          fileGlob: (rAny['fileGlob'] as string | undefined) ?? '**/*',
          patterns: r.pattern ? [r.pattern] : [],
          antiPatterns: r.antiPattern ? [r.antiPattern] : [],
          flags: r.flags,
          // antiPatternScope and boundary are now part of the 20-field
          // hash preimage (contract 0.5.0) and ARE delivered on the wire ExecutableRule.
          // They were missing from this mapping, causing runProRules to always default to
          // antiPatternScope:'statement' / boundary:'none' — ignoring the corpus values.
          // 55 corpus rules set non-default scope/boundary; this was a gate-C ≠ production
          // divergence. Copy them into matcher so runProRules picks them up correctly.
          ...(rAny['antiPatternScope'] !== undefined && { antiPatternScope: rAny['antiPatternScope'] }),
          ...(rAny['boundary'] !== undefined && { boundary: rAny['boundary'] }),
          // Preserve presenceRule for file-presence matchers.
          ...(r.matcherType === 'file-presence' && {
            presenceRule: ((rAny['presenceRule'] as string | undefined) ?? 'must-not-exist'),
          }),
          // Preserve context for file-relationship matchers.
          // A `pattern` rule also carries requiresPattern ("only files that contain X"); dropping it made
          // such rules fire on clean files (0.13.2 false alarms). See runProRules for how it is applied.
          ...buildMatcherContext(r.matcherType, r.requiresFile, r.requiresPattern),
        },
        // Propagate the framework for routing
        framework: r.framework,
        // The checked fix and why text of this rule, when the release carried one.
        ...guidanceFields(guidanceById.get(r.id)),
      }
    }) as unknown as QualityGateRule[]

    // Per-rule area names (the server's own words) for the receipt: read from the signed rule list when it carries one.
    const areaByRuleId: Record<string, string> = {}
    for (const r of verifyResult.selectedRules) {
      const area = safeServerText((r as unknown as Record<string, unknown>)['area'], TEXT_CAPS.item)
      if (area !== null) areaByRuleId[r.id] = area
    }

    return {
      rules,
      creditsRemaining: credits,
      rulesVersion,
      plan: planRead,
      acct,
      partial: verifyResult.partial === true,
      tiersApplied: verifyResult.selection ? verifyResult.selection.tiers : null,
      areaByRuleId,
    }
  }

  // If we reach here, the response lacked 'fullManifest'.
  // Legacy bundles (AES-GCM encrypted or JWT) are PERMANENTLY REFUSED. Non-safe exit.
  // The server MUST deliver a BundleResponse with fullManifest + corpusAttestation
  // (attested-release protocol).
  throw new ProFetchError(
    'BUNDLE_INVALID',
    'legacy-bundle-rejected: attestation required — server response lacks fullManifest. ' +
    'The server must deliver a BundleResponse with fullManifest + corpusAttestation ' +
    '(attested-release protocol). Exit non-safe.',
  )
}

// ---------------------------------------------------------------------------
// Atomic bundle compile validation (Phase B.3 fail-open fix)
//
// DESIGN: Before running ANY rule, validate that EVERY pattern, anti-pattern,
// and flag in the ENTIRE rule set compiles successfully. If ANY compile fails,
// the WHOLE bundle is degraded and we REFUSE to run a partially-compiled rule.
//
// This kills the fail-open bug at compileRules:62-85 where a dropped anti-pattern
// let the rule still fire — a rule running without its anti-pattern guard is
// silently weakened (false-negative risk).
//
// Returns: { ok: true } if all rules compile; { ok: false, reason } if any fail.
// ---------------------------------------------------------------------------

function toRe2jsFlags(flags: Set<'i' | 'm' | 's'>): number {
  // Import RE2JS flag constants at runtime — same as the re2js-v1 adapter.
  let bits = 0
  if (flags.has('i')) bits |= RE2JS.CASE_INSENSITIVE
  if (flags.has('m')) bits |= RE2JS.MULTILINE
  if (flags.has('s')) bits |= RE2JS.DOTALL
  return bits
}

/**
 * Exported (2026-08-04) so the OFFLINE bundle path can fail loud instead of quiet.
 *
 * `runProRules` reacts to a compile failure by logging and returning `[]`. For the pro path
 * that is fine — `runProRulesWithDispatch` turns it into a `degraded` scan. The bundled-corpus
 * path calls `runProRules` directly, where an empty result is indistinguishable from "the code
 * was clean", so a bundle that failed to compile would produce a confident all-clear over zero
 * corpus rules. That is precisely the failure this bundle exists to remove, so `bundled-rules.ts`
 * calls this once at load and throws rather than letting it happen.
 */
function validateBundleCompile(
  rules: QualityGateRule[],
): { ok: true } | { ok: false; reason: string } {
  for (const rule of rules) {
    // A file-relationship rule's requiresPattern is compiled later by the frozen executor, which logs the expression
    // when it does not compile. Compile it here first (same engine, no flags) so a bad one degrades the bundle with
    // the rule id and a code only, and never reaches the executor's logger.
    if (rule.matcher.type === 'file-relationship') {
      const req = rule.matcher.context?.requiresPattern
      if (req !== undefined) {
        try {
          compileCached(req, 0)
        } catch {
          return { ok: false, reason: matcherError(rule.id, 'MATCHER_REQUIRES_PATTERN_INVALID') }
        }
      }
    }

    const rawFlags = rule.matcher.flags ?? ''

    // 1. Validate the flag string via the contract's strict enum validator.
    //    This catches 'g', 'y', 'u', 'x', duplicates, and unknown chars.
    const flagsResult = parseFlags(rawFlags)
    if (!flagsResult.ok) {
      return { ok: false, reason: matcherError(rule.id, 'MATCHER_FLAGS_INVALID') }
    }

    // Compute the re2js flag bitmask (same as re2js-v1 adapter).
    const re2jsFlags = toRe2jsFlags(flagsResult.flags)

    // 2. Try to compile every primary pattern with re2js (EXACT same engine as the
    //    executor). use re2js, not native RegExp — a pattern that passes
    //    native compilation but fails re2js would previously pass preflight then be
    //    silently skipped at runtime (zero findings). Now we catch it here.
    for (const p of rule.matcher.patterns) {
      try {
        // compileCached, not RE2JS.compile: this validation pass and the executor's own
        // compilation now share one cache, so a bundle is compiled once per process rather
        // than twice. Behaviour is identical — a compile failure still throws here, every
        // time, because failures are deliberately not cached.
        compileCached(p, re2jsFlags)
      } catch {
        // The engine's message quotes the expression: only the rule id and the code leave this function.
        return { ok: false, reason: matcherError(rule.id, 'MATCHER_PATTERN_INVALID') }
      }
    }

    // 3. Try to compile every anti-pattern with re2js.
    //    An invalid anti-pattern is NOT silently dropped — it degrades the bundle.
    //    Using re2js here ensures preflight is consistent with runtime execution.
    for (const ap of rule.matcher.antiPatterns) {
      try {
        compileCached(ap, re2jsFlags)
      } catch {
        // The whole bundle is degraded rather than running the rule without its anti-pattern guard (atomic compile).
        return { ok: false, reason: matcherError(rule.id, 'MATCHER_ANTI_PATTERN_INVALID') }
      }
    }
  }

  return { ok: true }
}

/**
 * Matcher context from a signed rule: file-relationship rules keep requiresFile + requiresPattern,
 * pattern rules keep requiresPattern (when set). Other types carry no context.
 */
export function buildMatcherContext(
  matcherType: string,
  requiresFile: string | undefined,
  requiresPattern: string | undefined,
): { context?: { requiresFile?: string; requiresPattern?: string } } {
  if (matcherType === 'file-relationship') return { context: { requiresFile, requiresPattern } }
  if (matcherType === 'pattern' && requiresPattern !== undefined) return { context: { requiresPattern } }
  return {}
}

/**
 * Exported so the history store's ruleOutcomes can compute "is this rule blocking in
 * the CURRENT scan's corpus" using the exact same rule → blocking derivation the scanner
 * itself uses to set Finding.blocking — keeping the two in lockstep without duplicating the
 * precedence logic (action field wins; falls back to confidence/severity heuristics).
 */
export function deriveBlocking(rule: QualityGateRule): boolean {
  if (rule.action === 'block') return true
  if (rule.action === 'warn' || rule.action === 'monitor') return false
  if (rule.confidence === 'HIGH') return true
  return rule.severity === 'critical' || rule.severity === 'high'
}

// ---------------------------------------------------------------------------
// runProRules — declarative regex engine using re2js-v1 adapter (Phase D.1)
//
// CHANGED from Phase B.2 baseline:
//   - compileRules() removed; replaced by validateBundleCompile() + re2js-v1 executor
//   - Atomic compile: any invalid pattern/anti-pattern/flag → returns empty findings
//     + logs an error (callers detect via runProRulesWithDispatch's degraded flag)
//   - Per-occurrence line-level anti-pattern suppression via the adapter (fixes
//     file-wide anti-pattern bug)
//   - evidence is now populated from CanonicalFinding.evidence (was not populated
//     for pro findings previously)
//   - column is populated from CanonicalFinding.column
//   - suppressionState and matcherType are populated (new Finding fields)
//
// PHASE D.1 CHANGES (re2js engine swap):
//   - Active executor switched from native-v1 to re2js-v1 (linear-time, ReDoS-immune)
//   - All 222 corpus rules are RE2-compatible (Gate B pre-validates this)
//   - native-v1 remains importable as a fallback but is no longer the default
//
// PHASE C.3 CHANGES (crypto-fix):
//   - Finding 3: ALL matcher types (pattern, file-presence, file-relationship) are
//     now dispatched to the re2js-v1 executor. Previously file-presence and
//     file-relationship rules were silently skipped (continue), producing false
//     negatives on a cryptographically-verified bundle. A fully unsupported matcher
//     type now throws a sentinel error that causes the caller to mark the scan
//     non-safe rather than returning partial findings.
//   - Finding 4: Engine execution exceptions are no longer swallowed with continue.
//     Any exception during matcher.evaluate() throws a sentinel error so the caller
//     (runProRulesWithDispatch) marks the complete scan non-safe/degraded.
//
// UNCHANGED:
//   - Public signature: (rules, files, _policy) => Finding[]
//   - Glob pre-filter via minimatch
//   - deriveBlocking logic
//   - shipguard-ignore comment suppression (isLineSuppressed)
//   - All 13 existing test assertions (except the one that tested the OLD
//     fail-open behavior: "does not throw on invalid patterns" — updated to
//     assert the CORRECT atomic-compile degradation behavior)
// ---------------------------------------------------------------------------

/**
 * Sentinel error thrown by runProRules when execution must fail closed:
 *   - An unsupported matcher type exists in the verified bundle (F3).
 *   - A matcher/engine execution exception occurs (F4).
 * Caught by runProRulesWithDispatch, which then marks the scan degraded+non-safe.
 */
export class RunProRulesFatalError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RunProRulesFatalError'
  }
}

/** Agent-setup places where a `**` glob also crosses dot-folders: at any depth, plus the root file `.mcp.json`. */
const DOT_MATCH_FOLDERS = new Set(['.claude', '.codex', '.devcontainer'])
const DOT_MATCH_ROOT_FILES = new Set(['.mcp.json'])
/** Folders the file walk ignores by default (node_modules, .next, .venv ...); never matched under those places, at any depth. */
const IGNORED_FOLDERS = new Set(DEFAULT_IGNORE.filter(isDirectoryRule).map((p) => p.slice(0, -3)))

/**
 * Does a rule's fileGlob match this project-relative path? Plain minimatch (no dot option) everywhere, except under
 * the agent-setup places above, where `dot: true` lets `**` reach files like `.devcontainer/docker-compose.yml`.
 * A file inside an ignored folder under those places never matches.
 */
export function fileGlobMatches(relativePath: string, fileGlob: string): boolean {
  const dirs = relativePath.split('/').slice(0, -1)
  const inPlace = dirs.some((d) => DOT_MATCH_FOLDERS.has(d)) || DOT_MATCH_ROOT_FILES.has(relativePath)
  if (!inPlace) return minimatch(relativePath, fileGlob)
  if (dirs.some((d) => IGNORED_FOLDERS.has(d))) return false
  return minimatch(relativePath, fileGlob, { dot: true })
}

export function runProRules(
  rules: QualityGateRule[],
  files: FileInfo[],
  _policy: Policy,
): Finding[] {
  // Atomic compile gate: validate the entire bundle before executing any rule.
  // Any compile failure degrades the whole bundle — NEVER run a partially-compiled rule.
  const compileCheck = validateBundleCompile(rules)
  if (!compileCheck.ok) {
    // Log loudly (no silent failures).
    console.error(
      `[shipguard] Pro rule bundle failed atomic compile — refusing to run degraded bundle.\n` +
      `  Reason: ${compileCheck.reason}\n` +
      `  Action: The caller must mark the scan result DEGRADED + non-safe.`,
    )
    // Return empty findings with a special sentinel rule entry so the caller
    // (runProRulesWithDispatch) can detect compile failure via the degraded flag.
    // The sentinel is NOT emitted as a Finding — it is only used to communicate
    // the compile failure reason via the warnings array.
    return []
  }

  // Finding 3 pre-check: all matcher types in this verified bundle must be supported.
  // native-v1 implements: 'pattern', 'file-presence', 'file-relationship'.
  // Any other type in a signed bundle is a fatal bundle error → reject non-safe.
  const SUPPORTED_TYPES = new Set(['pattern', 'file-presence', 'file-relationship'])
  for (const rule of rules) {
    if (!SUPPORTED_TYPES.has(rule.matcher.type)) {
      throw new RunProRulesFatalError(
        `Bundle contains unsupported matcher type "${safeServerText(rule.matcher.type, TEXT_CAPS.item) ?? 'unknown'}" ` +
        `on rule "${rule.id}" — whole bundle rejected (non-safe). ` +
        `Only pattern/file-presence/file-relationship are supported by re2js-v1.`,
      )
    }
  }

  const allRelativePaths = files.map((f) => f.relativePath)

  // Pre-attestation releaseId placeholder — replaced by Phase C with the real
  // attested bundle releaseId once Layer-1 is active.
  const ctx: ExecCtx = {
    allRelativePaths,
    releaseId: 'pre-attestation',
  }

  // Everything that depends only on the rule (not on the file) is prepared ONCE, in rule order.
  const prepared = rules.map((rule) => prepareRule(rule))

  // Files are the OUTER loop so per-file work (the prefilter's text probe, line split for
  // suppression) is done at most once per file, not once per rule. Findings are collected per rule
  // and joined in rule order at the end, so the output order is the same as the old
  // rules-outer / files-inner loop (rule, then file, then occurrence).
  for (const file of files) {
    const probe = new FileProbe(file.content)
    let lines: string[] | undefined

    for (const p of prepared) {
      const { rule } = p
      // Glob pre-filter: skip files that don't match the rule's fileGlob.
      if (!fileGlobMatches(file.relativePath, rule.matcher.fileGlob)) continue

      // Cheap required-text check: skip the regex engine when this rule provably cannot match the
      // file (see rule-prefilter.ts). Never applied to the fail-closed requiresPattern path, which
      // reports every glob-matched file whatever its content.
      if (p.prefilter !== undefined && p.requiresFailClosed === undefined && prefilterControl.enabled) {
        if (!mayMatch(p.prefilter, probe)) continue
      }

      // A `pattern` rule may carry context.requiresPattern ("only files that contain X", e.g. "use server").
      if (p.requiresRe !== undefined && !p.requiresRe.matcher(file.content).find()) continue

      // Run the re2js-v1 executor against this file (linear-time, ReDoS-immune).
      // The executor returns CanonicalFinding[] — one entry per match occurrence.
      let canonicalFindings
      try {
        canonicalFindings = p.requiresFailClosed !== undefined
          ? ([{
              line: 1,
              column: 1,
              evidence: `${p.requiresFailClosed} (rule prerequisite did not compile — fail closed)`,
              suppressionState: 'active',
              matcherType: 'pattern',
            }] as unknown as ReturnType<typeof activeExecutor.evaluate>)
          : activeExecutor.evaluate(
          p.matcher,
          { relativePath: file.relativePath, content: file.content },
          ctx,
        )
      } catch {
        // Finding 4: Engine exception → fail closed. Any execution exception on a
        // signed rule must make the COMPLETE scan non-safe (not just skip the rule).
        // Partial findings from remaining rules CANNOT be returned as a clean scan.
        // The engine's message can quote the rule's expression: log and throw the rule id and the code only.
        console.error(`[shipguard] ${matcherError(rule.id, 'MATCHER_ENGINE_ERROR')} — scan non-safe (Finding 4 fail-closed)`)
        throw new RunProRulesFatalError(matcherError(rule.id, 'MATCHER_ENGINE_ERROR'))
      }

      // Map CanonicalFinding → Finding, injecting the real rule-level fields
      // (id, severity, blocking, category, title, explanation, recommendation)
      // that the stub values in the adapter don't know about.
      for (const cf of canonicalFindings) {
        // Per-occurrence suppression: check the shipguard-ignore comment mechanism
        // (isLineSuppressed) on top of the adapter's per-line anti-pattern suppression.
        lines ??= file.content.split('\n')
        const lineIndex = cf.line - 1
        const commentSuppressed = lineIndex >= 0 && canBeDismissedByEdit({ severity: rule.severity })
          ? isLineSuppressed(lines, lineIndex, rule.id)
          : false

        // The adapter returns suppressionState 'suppressed' when an anti-pattern
        // matched the occurrence's line. We also check the comment suppression.
        const isSuppressed = cf.suppressionState === 'suppressed' || commentSuppressed

        p.findings.push({
          id: rule.id,
          // A Pro rule carries its own signed title: use it whole. Only a rule with no title (the bundled
          // corpus) falls back to its first sentence.
          title: (rule as QualityGateRule & { title?: string }).title ?? rule.explanation.split('.')[0],
          severity: rule.severity,
          category: rule.category,
          file: file.relativePath,
          line: cf.line,
          column: cf.column,
          evidence: scrubRequiresPattern(cf.evidence ?? undefined, rule),
          explanation: rule.explanation,
          recommendation: rule.recommendation,
          blocking: isSuppressed ? false : deriveBlocking(rule),
          suppressed: isSuppressed,
          // New fields from contract integration
          suppressionState: isSuppressed ? 'suppressed' : 'active',
          matcherType: cf.matcherType,
          // releaseId: 'pre-attestation' — not set on Finding until Phase C wires
          // the real attested releaseId into the bundle response.
          // New fields from QualityGateRule
          fix: rule.fix,
          ...(rule.why !== undefined ? { why: rule.why } : {}),
          confidence: rule.confidence as Confidence | undefined,
          aiCodeTarget: rule.aiCodeTarget,
          cwe: rule.cwe,
        })
      }
    }
  }

  return prepared.flatMap((p) => p.findings)
}

/**
 * The executor's fail-closed evidence for a file-relationship rule quotes the rule's requiresPattern. That expression
 * is memory-only (PG8): it never reaches a finding, so the quoted text is replaced by a fixed word.
 */
function scrubRequiresPattern(evidence: string | undefined, rule: QualityGateRule): string | undefined {
  const rp = rule.matcher.context?.requiresPattern
  if (evidence === undefined || rp === undefined || rp === '') return evidence
  return evidence.split(`requiresPattern "${rp}"`).join('requiresPattern (expression not shown)')
}

interface PreparedRule {
  rule: QualityGateRule
  matcher: PatternMatcher | FilePresenceMatcher | FileRelationshipMatcher
  /** Compiled context.requiresPattern of a `pattern` rule (a per-file prerequisite). */
  requiresRe?: RE2JS
  /** Set when requiresPattern did not compile: the rule then fails closed on every glob-matched file. */
  requiresFailClosed?: MatcherErrorCode
  /** Required-text check for `pattern` rules; undefined = always run the rule. */
  prefilter?: RulePrefilter
  findings: Finding[]
}

function prepareRule(rule: QualityGateRule): PreparedRule {
  // Build the correct Matcher shape for the native-v1 executor based on type.
  // Finding 3: ALL signed matcher types are dispatched — no silent skips.
  let matcherForExecutor: PatternMatcher | FilePresenceMatcher | FileRelationshipMatcher

  if (rule.matcher.type === 'pattern') {
    // read antiPatternScope and boundary from the delivered rule.
    // In contract 0.5.0, these fields are part of the hash preimage and
    // delivered in the wire ExecutableRule. Read them dynamically — QualityGateRule
    // doesn't have typed accessors for these contract-level fields.
    const ruleAny = rule.matcher as unknown as Record<string, unknown>
    const antiPatternScope = ruleAny['antiPatternScope'] as AntiPatternScope | undefined
    const boundary = ruleAny['boundary'] as 'none' | 'word' | 'token' | undefined
    matcherForExecutor = {
      type: 'pattern',
      fileGlob: rule.matcher.fileGlob,
      patterns: rule.matcher.patterns,
      antiPatterns: rule.matcher.antiPatterns,
      flags: rule.matcher.flags ?? '',
      // pass through delivered values; executor defaults to 'none'/'statement'.
      ...(boundary !== undefined && { boundary }),
      ...(antiPatternScope !== undefined && { antiPatternScope }),
    } satisfies PatternMatcher
  } else if (rule.matcher.type === 'file-presence') {
    // file-presence: the fileGlob is the dangerous-file glob; presenceRule defaults
    // to 'must-not-exist' (standard corpus semantic: "this file must not be committed").
    // WHY 'as any': QualityGateRule.matcher does not carry presenceRule (it is an
    // ExecutableRule field); we default to must-not-exist which is the only corpus use.
    const presenceRule = (rule.matcher as unknown as { presenceRule?: string }).presenceRule
      ?? 'must-not-exist'
    matcherForExecutor = {
      type: 'file-presence',
      fileGlob: rule.matcher.fileGlob,
      presenceRule: presenceRule as 'must-exist' | 'must-not-exist',
    } satisfies FilePresenceMatcher
  } else if (rule.matcher.type === 'file-relationship') {
    // For requiresPattern-only (no requiresFile) rules, the executor evaluates
    // requiresPattern as a self-referential prerequisite on the primary file, then
    // runs primary patterns + antiPatterns. Forward those fields so the executor
    // can perform the content-based evaluation (FIX: requiresPattern self-referential).
    const frAny = rule.matcher as unknown as Record<string, unknown>
    const frFlags = (frAny['flags'] as string | undefined) ?? ''
    const frPatterns = (rule.matcher.patterns as string[] | undefined) ?? []
    const frAntiPatterns = (rule.matcher.antiPatterns as string[] | undefined) ?? []
    // Build the matcher with extended optional fields (read by evaluateFileRelationship
    // when performing the self-referential pattern evaluation).
    // WHY 'as unknown as FileRelationshipMatcher': FileRelationshipMatcher contract type
    // does not carry patterns/antiPatterns/flags — these are extra fields the executor
    // reads dynamically via Record cast to implement the self-referential semantics.
    matcherForExecutor = {
      type: 'file-relationship',
      fileGlob: rule.matcher.fileGlob,
      context: {
        requiresFile: rule.matcher.context?.requiresFile,
        requiresPattern: rule.matcher.context?.requiresPattern,
      },
      // Extended fields for self-referential requiresPattern evaluation:
      patterns: frPatterns,
      antiPatterns: frAntiPatterns,
      flags: frFlags,
    } as unknown as FileRelationshipMatcher
  } else {
    // Should be unreachable — pre-check above guards this.
    throw new RunProRulesFatalError(
      `Unreachable: unsupported matcher type "${safeServerText((rule.matcher as { type: string }).type, TEXT_CAPS.item) ?? 'unknown'}" ` +
      `on rule "${rule.id}"`,
    )
  }

  // A `pattern` rule may carry context.requiresPattern ("only files that contain X", e.g. "use server").
  // The pattern executor ignores it, so the rule fired on every file the glob matched (the 2026-11-09
  // clean-control noise). It is applied per file in runProRules; fail closed on a bad pattern.
  let requiresRe: RE2JS | undefined
  let requiresFailClosed: MatcherErrorCode | undefined
  if (rule.matcher.type === 'pattern') {
    const reqPattern = (rule.matcher.context as { requiresPattern?: string } | undefined)?.requiresPattern
    if (reqPattern !== undefined) {
      try {
        requiresRe = compileCached(reqPattern, 0)
      } catch {
        // A malformed prerequisite is a corpus error. Fail closed exactly like the executor does for
        // file-relationship rules: keep every glob-matched file and report one finding per file, so the
        // error is visible and the scan is never silently clean (and never a crash).
        console.error(`[shipguard] ${matcherError(rule.id, 'MATCHER_REQUIRES_PATTERN_INVALID')} — fail closed`)
        requiresFailClosed = 'MATCHER_REQUIRES_PATTERN_INVALID'
      }
    }
  }

  const prefilter = rule.matcher.type === 'pattern'
    ? buildPrefilter(rule.matcher.patterns, rule.matcher.flags ?? '')
    : undefined

  return { rule, matcher: matcherForExecutor, requiresRe, requiresFailClosed, prefilter, findings: [] }
}

// ---------------------------------------------------------------------------
// runProRulesWithDispatch — Suricata-model orchestrator (registry engine)
//
// Partitions rules by implType:
//   - "coderef" (or implType present and === "coderef") → coderef-dispatch
//   - anything else (undefined, "declarative", legacy) → runProRules
//
// The existing runProRules signature and test assertions are UNCHANGED.
// ---------------------------------------------------------------------------

export interface ProRulesDispatchResult {
  findings: Finding[]
  /** True when ≥1 coderef rule was skipped due to minCliVersion > installed. */
  degraded: boolean
  /** Human-readable warning messages for skip events. */
  warnings: string[]
}

/**
 * Orchestrator that routes coderef rules to bundled CheckModule functions and
 * declarative rules to the existing regex engine (runProRules).
 *
 * @param rules      All pro rules from the registry.
 * @param files      Scanned files.
 * @param policy     Active policy.
 * @param cliVersion Installed CLI version (injectable for tests).
 * @param table      Coderef dispatch table (injectable for tests).
 * @param manifest   Optional checksum manifest (injectable for tests).
 */
export function runProRulesWithDispatch(
  rules: QualityGateRule[],
  files: FileInfo[],
  policy: Policy,
  cliVersion?: string,
  table?: DispatchTable,
  manifest?: ChecksumManifest,
): ProRulesDispatchResult {
  // Cast to CLI-local augmented type — WHY: implType/codeRef are Phase-1 fields
  // not yet in @agenticcli/shared (the concurrent Convex schema agent owns that).
  const augmented = rules as CoderefRule[]

  // Partition: coderef rules → dispatch; everything else → declarative regex engine.
  const coderefs = augmented.filter(r => r.implType === 'coderef')
  const declaratives = augmented.filter(r => r.implType !== 'coderef') as QualityGateRule[]

  // Declarative path — atomic compile validated inside runProRules.
  // runProRules may throw RunProRulesFatalError (Finding 3: unsupported type;
  // Finding 4: engine execution exception). Catch those and propagate as degraded.
  let declarativeFindings: Finding[] = []
  let fatalErrorReason: string | undefined

  if (declaratives.length > 0) {
    try {
      declarativeFindings = runProRules(declaratives, files, policy)
    } catch (err: unknown) {
      if (err instanceof RunProRulesFatalError) {
        // Fatal error: unsupported matcher type or engine execution exception.
        // The scan is non-safe — propagate as degraded with the reason.
        fatalErrorReason = err.message
        console.error(
          `[shipguard] runProRules fatal error — scan non-safe: ${err.message}`,
        )
      } else {
        // Unexpected error: re-throw (not a controlled degradation)
        throw err
      }
    }
  }

  // Detect whether the declarative path degraded.
  // Priority: fatal errors (Finding 3/4) > compile failures (Finding B.3).
  const compileResult = fatalErrorReason === undefined && declaratives.length > 0
    ? validateBundleCompile(declaratives)
    : { ok: true as const }
  const compileDegraded = !compileResult.ok
  const fatalDegraded = fatalErrorReason !== undefined

  const compileWarnings: string[] = compileDegraded
    ? [`Pro rule bundle compile failure: ${(compileResult as { ok: false; reason: string }).reason}`]
    : fatalDegraded
    ? [`Pro rule bundle fatal execution error: ${fatalErrorReason}`]
    : []

  // Coderef dispatch path
  const dispatchArgs: Parameters<typeof runCoderefRules> = [
    coderefs as QualityGateRule[],
    files,
    policy,
  ]
  if (cliVersion !== undefined) dispatchArgs.push(cliVersion)
  if (table !== undefined) dispatchArgs.push(table)
  if (manifest !== undefined) dispatchArgs.push(manifest)

  const { findings: coderefFindings, degraded: coderefDegraded, warnings: coderefWarnings } = runCoderefRules(...dispatchArgs)

  return {
    findings: [...declarativeFindings, ...coderefFindings],
    degraded: compileDegraded || fatalDegraded || coderefDegraded,
    warnings: [...compileWarnings, ...coderefWarnings],
  }
}

// ---------------------------------------------------------------------------
// Internal export for testing atomic compile validation
// (allows tests to verify the fail-open fix without going through the full scan)
// ---------------------------------------------------------------------------
export { validateBundleCompile }
