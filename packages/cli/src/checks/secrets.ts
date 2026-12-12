// Free-tier checks. The rule source of truth is migrating to a hosted rule registry.
// Phase D.4: migrated to re2js engine via compileDetectorRegex() (ReDoS-immune, engine-consistent).
import type { CheckModule, FileInfo, Finding, Policy } from '@agenticcli/shared'
import { compileDetectorRegex, type DetectorExecResult } from '../core/re2-detector-engine.js'
import { foldContent } from '../core/rule-prefilter.js'
// Single definition of the masked-secret format lives in core/redact.ts (also used centrally
// by scan() for corpus/Pro findings): evidence is `<type>, <length> characters, value hidden`.
import { maskSecret, stampFindingIdentity } from '../core/redact.js'
import { classifyPathRole, isEnvTemplatePath, type PathRole } from '../core/path-role.js'
import { isGithubTokenPrefix, isTwilioApiKeyShape, looksHumanChosen, shannonEntropy, validateKey, validatePrivateKeyBlock, type KeyKind, type KeyVerdict } from '../core/key-validators.js'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const SECRET_SEVERITY_RANK: Readonly<Record<string, number>> = { critical: 4, high: 3, medium: 2, low: 1, info: 0 }

/**
 * One issue = one finding, for every `hardcoded_secret` emitter in this file.
 *
 * Several patterns can hit the SAME secret on one line, each capturing a different-length
 * slice of it (e.g. `JWT Secret` captures the whole value, `High-Entropy Secret String`
 * captures the first 64 characters of it). Reported evidence is the type and length only, so
 * the output cannot tell "two patterns, one secret" from "two secrets" — only the check, which
 * still holds the raw text and the match offsets, can.
 *
 * RULE (span-based, offsets are available from the matcher — no prefix fallback is used):
 *   - two matches on one line whose [start, end) spans OVERLAP are the same secret;
 *   - two matches with an IDENTICAL raw value are the same secret repeated (the fix is the same:
 *     remove/rotate that value), even at non-overlapping offsets;
 *   - anything else (disjoint spans, different values) is a distinct secret and keeps its own
 *     finding — e.g. two different AWS keys on one line stay two findings.
 * The survivor is the one with the stronger evidence (see evidenceRank), then the higher severity (first one
 * wins a tie), and replaces the earlier one in place, so finding order is stable.
 */
interface SecretSpan { start: number; end: number; value: string; idx: number; rank: number }

/**
 * Strength of the evidence behind one finding, for "the survivor keeps the stronger evidence":
 * 3 = a validator proved the format (checksum, key parse, decoded claim) · 2 = a provider-shaped key (plausible,
 * or proven a look-alike: either way a provider rule judged this exact value) · 1 = a variable name or a generic
 * shape decided it. A generic name-based hit on the same value therefore never displaces, or un-does, the
 * provider rule's verdict; severity only breaks a tie.
 */
function evidenceRank(verdict: KeyVerdict | null): number {
  return verdict === 'valid' ? 3 : verdict === null ? 1 : 2
}

class SecretDedupe {
  private readonly byLine = new Map<number, SecretSpan[]>()

  /** Returns true when the finding was folded into an existing one (do not push it). */
  fold(findings: Finding[], lineIdx: number, start: number, value: string, candidate: Finding, rank: number): boolean {
    const end = start + value.length
    let spans = this.byLine.get(lineIdx)
    if (!spans) {
      spans = []
      this.byLine.set(lineIdx, spans)
    }
    const hit = spans.find((sp) => (start < sp.end && sp.start < end) || sp.value === value)
    if (!hit) {
      spans.push({ start, end, value, idx: findings.length, rank })
      return false
    }
    const candSev = SECRET_SEVERITY_RANK[candidate.severity] ?? 0
    const keptSev = SECRET_SEVERITY_RANK[findings[hit.idx].severity] ?? 0
    if (rank > hit.rank || (rank === hit.rank && candSev > keptSev)) {
      findings[hit.idx] = candidate
      hit.rank = rank
    }
    // Grow the tracked span so a later slice overlapping either half still folds in.
    hit.start = Math.min(hit.start, start)
    hit.end = Math.max(hit.end, end)
    return true
  }
}

/** Start offset of the captured secret within its line (falls back to the match start). */
function secretStart(lineMatch: { match: string; index: number }, secretValue: string): number {
  const off = lineMatch.match.indexOf(secretValue)
  return lineMatch.index + (off >= 0 ? off : 0)
}

// Path classifier regexes — compiled with re2js for engine consistency.
// These scan file paths (not user content) so ReDoS risk is low, but compiling
// them via the engine helper keeps secrets.ts fully native-regex-free.
const SAFE_EXCLUSIONS_RE = compileDetectorRegex(`\\.(example|sample|template|dist|tmpl|test)$`, 'i')
const FRONTEND_PATH_RE = compileDetectorRegex(`^(app|pages|components|src\\/(app|pages|components))\\/`)

/** Check if a .env filename should be flagged (not .example / .sample etc.) */
function isDotEnvFile(relativePath: string): boolean {
  const basename = relativePath.split('/').pop() ?? relativePath
  // Match .env, .env.local, .env.production, .env.development, .env.staging, etc.
  // But NOT .env.example, .env.sample, .env.template, .env.dist, .env.tmpl
  if (!basename.startsWith('.env')) return false
  return !SAFE_EXCLUSIONS_RE.test(basename)
}

/** Check if a path is in a frontend directory where NEXT_PUBLIC_ rules apply */
function isFrontendFile(relativePath: string): boolean {
  return FRONTEND_PATH_RE.test(relativePath)
}

// ---------------------------------------------------------------------------
// High-Entropy Secret String: keyword-anchored search
// ---------------------------------------------------------------------------

// Generic assignment: VAR = "long-base64/alphanumeric string" (see the pattern entry below).
// Exported for the tests only.
export const HIGH_ENTROPY_RE = compileDetectorRegex(
  `(?:api[_\\-]?key|secret|token|password|passwd|auth[_\\-]?key|access[_\\-]?key)\\s*[=:]\\s*['"]?([a-zA-Z0-9\\/+_\\-]{32,64})['"]?`,
  'im',
)

// Every match starts with one of these words (written as foldContent writes them: lower case). Order does not matter.
const HIGH_ENTROPY_WORDS = [
  'api_key', 'api-key', 'apikey', 'secret', 'token', 'password', 'passwd',
  'auth_key', 'auth-key', 'authkey', 'access_key', 'access-key', 'accesskey',
]
// After the word a match reads: spaces, one `=` or `:`, spaces, then at most 1 quote + 64 key characters + 1 quote.
// A few extra characters of slack keep the window clearly longer than any match.
const HIGH_ENTROPY_TAIL = 1 + 64 + 1 + 4

// The pattern's \s is a space or a control character; skipping every character up to 0x20 is a superset, so a window
// is never cut short.
function skipSpace(text: string, from: number): number {
  let i = from
  while (i < text.length && text.charCodeAt(i) <= 0x20) i++
  return i
}

/**
 * Same result as HIGH_ENTROPY_RE.matchAll(line), without reading the whole line with the regex. A match must start at
 * one of the words above, so the words are found with a plain text search on the folded line and the regex runs on a
 * short window that starts at each one (word, spaces, `=`, spaces, quote and 64 characters). A match is kept only if it
 * starts at the window start; any other match in the window belongs to a later word and is found from that word's own
 * window. Words are searched even where they overlap (`secretoken`), and a word inside the previous match is skipped,
 * as matchAll continues after the end of a match. `folded` must be foldContent(line); when folding changes the length
 * (a capital I with a dot) positions would not line up, so the whole line is given to the regex as before.
 */
export function highEntropyMatches(line: string, folded: string): DetectorExecResult[] {
  if (folded.length !== line.length) return HIGH_ENTROPY_RE.matchAll(line)
  // position * 16 + word length, so a numeric sort orders by position
  const hits: number[] = []
  for (const word of HIGH_ENTROPY_WORDS) {
    for (let at = folded.indexOf(word); at !== -1; at = folded.indexOf(word, at + 1)) hits.push(at * 16 + word.length)
  }
  // Windows would add up to at least the whole line (a keyword every few characters): the whole-line search is cheaper.
  if (hits.length * HIGH_ENTROPY_TAIL >= line.length) return HIGH_ENTROPY_RE.matchAll(line)
  hits.sort((a, b) => a - b)
  const out: DetectorExecResult[] = []
  let next = 0
  for (const hit of hits) {
    const start = Math.floor(hit / 16)
    if (start < next) continue
    const afterWord = skipSpace(line, start + (hit % 16))
    const afterSep = skipSpace(line, afterWord + 1)
    const found = HIGH_ENTROPY_RE.exec(line.slice(start, Math.min(line.length, afterSep + HIGH_ENTROPY_TAIL)))
    if (found === null || found.index !== 0) continue
    out.push({ match: found.match, index: start, groups: found.groups })
    next = start + found.match.length
  }
  return out
}

// ---------------------------------------------------------------------------
// Pattern definitions — compiled with re2js (ReDoS-immune)
// ---------------------------------------------------------------------------

interface SecretPattern {
  id: 'hardcoded_secret' | 'exposed_env'
  name: string
  /**
   * True when the match is decided by a VARIABLE NAME or a generic shape, not by a provider prefix (sk_live_, AKIA...).
   * Those are skipped in test, example and docs files and when the value is a stand-in; a provider-prefixed key is
   * judged by its value alone, wherever it sits.
   */
  nameBased?: boolean
  /**
   * Which offline format rule judges a match of this pattern (core/key-validators.ts). Set only on provider-prefixed
   * keys. A pattern without it is judged the old way (name-based) and is never scanned inside comment lines.
   */
  kindOf?: (value: string) => KeyKind
  compiled: ReturnType<typeof compileDetectorRegex>
  severity: Finding['severity']
  confidence: Finding['confidence']
  explanation: string
  recommendation: string
  /**
   * Optional post-exec filter: when set, a match is suppressed when this
   * function returns true. The argument is the rest of the line starting at
   * the character immediately after the match end (may be an empty string when
   * the match ends at the line boundary). Used as a re2js-safe alternative to
   * negative-lookahead exclusions that re2js cannot compile.
   *
   * Implementations must use only plain string operations — no native RegExp.
   * post-exclusion is applied AFTER exec and inspects a bounded suffix, so it
   * is safe from ReDoS.
   */
  postExcludeFollowedBy?: (restAfterMatch: string) => boolean
}

// ---------------------------------------------------------------------------
// D.4 DIFFERENTIAL NOTE — pattern-by-pattern re2js compatibility:
//
//  #1  sk-proj-...          → no lookahead/backref → compiled as-is
//  #2  openai...sk-...      → no lookahead/backref → compiled as-is
//  #3  sk-ant-...           → no lookahead/backref → compiled as-is
//  #4  sk_live_...          → no lookahead/backref → compiled as-is
//  #5  sk_test_...          → no lookahead/backref → compiled as-is
//  #6  AKIA...              → no lookahead/backref → compiled as-is
//  #7  aws secret key       → no lookahead/backref → compiled as-is
//  #8  AIza...              → no lookahead/backref → compiled as-is
//  #9  ghp_/github_pat_     → no lookahead/backref → compiled as-is
//  #10 razorpay             → no lookahead/backref → compiled as-is
//  #11 jwt secret           → [^'"] is valid in RE2 → compiled as-is
//  #12 database URL         → no lookahead/backref → compiled as-is
//  #13 high-entropy string  → REWRITTEN: removed lookahead (?!\s*\+|\.)
//                             Added postExcludeFollowedBy() for equivalent behavior.
//                             Before: ['"](...){32,64}['"](?!\s*\+|\.)
//                             After:  ['"](...){32,64}['"]  + post-exclusion check
//                             Why: RE2 does not support negative lookahead.
//                             Equivalence: postExcludeFollowedBy() receives the
//                             REST of the line after the match end and replicates
//                             the lookahead exactly:
//                             - immediate '.' at rest[0] -> suppress (matches \.)
//                             - skip JS \s* chars; if first non-ws = '+' -> suppress
//                             - otherwise -> KEEP (flag the secret)
//                             This is a FULL replication, not a single-char check,
//                             so '...' followed by whitespace then non-'+' is KEPT
//                             (the bug that motivated this fix).
// ---------------------------------------------------------------------------

const SECRET_PATTERNS: SecretPattern[] = [
  // OpenAI — sk-proj-... (new format)
  {
    id: 'hardcoded_secret',
    name: 'OpenAI API Key',
    kindOf: () => 'random-token',
    compiled: compileDetectorRegex(`['"]?(sk-proj-[a-zA-Z0-9_\\-]{20,})['"]?`, 'm'),
    severity: 'high',
    confidence: 'HIGH',
    explanation: 'Hardcoded OpenAI API key detected. Leaking this key allows unauthorized use of your OpenAI account, incurring charges.',
    recommendation: 'Remove the key from source code. Use process.env.OPENAI_API_KEY and store the value in a .env file that is gitignored.',
  },
  // OpenAI — sk-... (legacy format) via variable name context
  {
    id: 'hardcoded_secret',
    name: 'OpenAI Legacy API Key',
    kindOf: () => 'random-token',
    compiled: compileDetectorRegex(
      `(?:openai[_\\-]?(?:api[_\\-]?)?key|OPENAI[_\\-]?(?:API[_\\-]?)?KEY)\\s*[=:]\\s*['"]?(sk-[a-zA-Z0-9]{20,})['"]?`,
      'im',
    ),
    severity: 'high',
    confidence: 'HIGH',
    explanation: 'Hardcoded OpenAI API key detected. Leaking this key allows unauthorized use of your OpenAI account, incurring charges.',
    recommendation: 'Remove the key from source code. Use process.env.OPENAI_API_KEY and store the value in a .env file that is gitignored.',
  },
  // Anthropic — sk-ant-api03-...
  {
    id: 'hardcoded_secret',
    name: 'Anthropic API Key',
    kindOf: () => 'random-token',
    compiled: compileDetectorRegex(`['"]?(sk-ant-(?:api\\d+-)?[a-zA-Z0-9_\\-]{20,})['"]?`, 'im'),
    severity: 'high',
    confidence: 'HIGH',
    explanation: 'Hardcoded Anthropic API key detected. Leaking this key allows unauthorized use of Anthropic Claude, incurring charges.',
    recommendation: 'Remove the key from source code. Use process.env.ANTHROPIC_API_KEY and store the value in a .env file that is gitignored.',
  },
  // Stripe live secret key
  {
    id: 'hardcoded_secret',
    name: 'Stripe Live Secret Key',
    kindOf: () => 'stripe-secret',
    compiled: compileDetectorRegex(`['"]?((?:sk|rk)_live_[a-zA-Z0-9]{24,})['"]?`, 'im'),
    severity: 'critical',
    confidence: 'HIGH',
    explanation: 'Hardcoded Stripe live secret key detected. This key can be used to make charges, refunds, and access customer data in your live Stripe account.',
    recommendation: 'Remove immediately. Use process.env.STRIPE_SECRET_KEY. Rotate the key in the Stripe Dashboard.',
  },
  // Stripe test secret key
  {
    id: 'hardcoded_secret',
    name: 'Stripe Test Secret Key',
    compiled: compileDetectorRegex(`['"]?(sk_test_[a-zA-Z0-9]{24,})['"]?`, 'im'),
    severity: 'medium',
    confidence: 'HIGH',
    explanation: 'Hardcoded Stripe test secret key detected. While test keys cannot process real payments, committing them is a bad practice that often leads to live key exposure.',
    recommendation: 'Remove from source code. Use process.env.STRIPE_SECRET_KEY with a .env file that is gitignored.',
  },
  // AWS access key ID
  {
    id: 'hardcoded_secret',
    name: 'AWS Access Key ID',
    kindOf: () => 'aws-access-key-id',
    compiled: compileDetectorRegex(`['"]?((?:AKIA|ASIA)[0-9A-Z]{16})['"]?`, 'm'),
    severity: 'high',
    confidence: 'HIGH',
    explanation: 'Hardcoded AWS Access Key ID detected. Combined with the secret key, this allows full AWS API access under your account.',
    recommendation: 'Remove and rotate immediately via IAM. Use environment variables or AWS credential profiles instead.',
  },
  // AWS secret access key
  {
    id: 'hardcoded_secret',
    name: 'AWS Secret Access Key',
    nameBased: true,
    compiled: compileDetectorRegex(
      `(?:aws[_\\-]?secret[_\\-]?(?:access[_\\-]?)?key|AWS_SECRET_ACCESS_KEY)\\s*[=:]\\s*['"]?([a-zA-Z0-9\\/+]{40})['"]?`,
      'im',
    ),
    severity: 'high',
    confidence: 'HIGH',
    explanation: 'Hardcoded AWS Secret Access Key detected. This credential enables full programmatic access to AWS services.',
    recommendation: 'Remove and rotate immediately via IAM. Use environment variables or AWS credential profiles instead.',
  },
  // Google API key
  {
    id: 'hardcoded_secret',
    name: 'Google API Key',
    kindOf: () => 'random-token',
    compiled: compileDetectorRegex(`['"]?(AIza[0-9A-Za-z\\-_]{35})['"]?`, 'm'),
    severity: 'high',
    confidence: 'HIGH',
    explanation: 'Hardcoded Google API key detected. This key can be used to access Google Cloud services or Google Maps, incurring charges.',
    recommendation: 'Remove from source code. Restrict key usage in the Google Cloud Console and use environment variables.',
  },
  // GitHub personal access token (classic ghp_ and fine-grained github_pat_)
  {
    id: 'hardcoded_secret',
    name: 'GitHub Personal Access Token',
    kindOf: (v) => (v.startsWith('github_pat_') ? 'github-fine-grained' : 'github-token'),
    compiled: compileDetectorRegex(`['"]?(gh[pousr]_[a-zA-Z0-9]{36}|github_pat_[a-zA-Z0-9_]{82})['"]?`, 'm'),
    severity: 'high',
    confidence: 'HIGH',
    explanation: 'Hardcoded GitHub Personal Access Token detected. This token grants access to GitHub repositories and actions under your account.',
    recommendation: 'Remove and revoke the token at github.com/settings/tokens. Use environment variables.',
  },
  // Hugging Face access token (`hf_` + 34 characters). The corpus has the same rule (generic.secrets.huggingface-token,
  // already mapped to this check in core/legacy-corpus-map.ts) but only for code and env files; this one judges the
  // value in any file, with the same verdict as every other provider key.
  {
    id: 'hardcoded_secret',
    name: 'Hugging Face Access Token',
    kindOf: () => 'random-token',
    compiled: compileDetectorRegex(`['"]?\\b(hf_[a-zA-Z0-9]{34})\\b['"]?`, 'm'),
    severity: 'high',
    confidence: 'HIGH',
    explanation: 'Hardcoded Hugging Face access token detected. This token grants access to private models, datasets and inference endpoints under your account.',
    recommendation: 'Remove from source code and revoke the token at huggingface.co/settings/tokens. Use process.env.HF_TOKEN and a gitignored .env file.',
  },
  // Stripe webhook signing secret: `whsec_` + 32..64 letters and digits.
  {
    id: 'hardcoded_secret',
    name: 'Stripe Webhook Signing Secret',
    kindOf: () => 'random-token',
    compiled: compileDetectorRegex(`['"]?\\b(whsec_[A-Za-z0-9]{32,64})\\b['"]?`, 'm'),
    severity: 'high',
    confidence: 'HIGH',
    explanation: 'Hardcoded Stripe webhook signing secret detected. Anyone holding it can forge webhook events that your server will trust.',
    recommendation: 'Remove from source code and roll the secret in the Stripe Dashboard. Use process.env.STRIPE_WEBHOOK_SECRET and a gitignored .env file.',
  },
  // Twilio API key SID: `SK` + 32 lowercase hex characters.
  {
    id: 'hardcoded_secret',
    name: 'Twilio API Key',
    kindOf: () => 'twilio-api-key',
    compiled: compileDetectorRegex(`['"]?\\b(SK[0-9a-f]{32})\\b['"]?`, 'm'),
    severity: 'high',
    confidence: 'HIGH',
    explanation: 'Hardcoded Twilio API key detected. Together with its secret it lets anyone send messages and make calls on your Twilio account.',
    recommendation: 'Remove from source code and delete the key in the Twilio console. Use process.env and a gitignored .env file.',
  },
  // Keys the 0.13.3 free bundle stopped on that had no built-in value pattern (a bare key passed to its SDK, no secret-sounding
  // variable name). Same corpus rule ids as above in core/legacy-corpus-map.ts; same format verdict as every provider key.
  // Resend API key: `re_` + 6..12 + `_` + 20..40.
  {
    id: 'hardcoded_secret',
    name: 'Resend API Key',
    kindOf: () => 'random-token',
    compiled: compileDetectorRegex(`['"]?\\b(re_[A-Za-z0-9]{6,12}_[A-Za-z0-9]{20,40})\\b['"]?`, 'm'),
    severity: 'critical',
    confidence: 'HIGH',
    explanation: 'Hardcoded Resend API key detected. Anyone who can read the repository can send email as your domain through your Resend account.',
    recommendation: 'Remove from source code and revoke the key in the Resend dashboard. Use process.env.RESEND_API_KEY and a gitignored .env file.',
  },
  // Slack token: xoxb- (bot), xoxp- (user), xoxa-, xoxr-, xoxs-, xoxo-.
  {
    id: 'hardcoded_secret',
    name: 'Slack Token',
    kindOf: () => 'random-token',
    compiled: compileDetectorRegex(`['"]?\\b(xox[bpoasr]-[0-9a-zA-Z-]{10,120})['"]?`, 'm'),
    severity: 'high',
    confidence: 'HIGH',
    explanation: 'Hardcoded Slack token detected. It lets anyone read and post in your workspace with the permissions of the bot or user.',
    recommendation: 'Remove from source code and revoke the token in the Slack app settings. Use process.env.SLACK_BOT_TOKEN and a gitignored .env file.',
  },
  // Bare keys of four more providers (a token alone, in a comment, in a committed .npmrc or in JSON): same format verdict as every provider key.
  {
    id: 'hardcoded_secret',
    name: 'npm Access Token',
    kindOf: () => 'random-token',
    compiled: compileDetectorRegex(`['"]?\\b(npm_[A-Za-z0-9]{36})\\b['"]?`, 'm'),
    severity: 'high',
    confidence: 'HIGH',
    explanation: 'Hardcoded npm access token detected. Anyone who can read the repository can use it with the permissions of its owner.',
    recommendation: 'Remove it from the repository and revoke the token on npmjs.com. Use a CI secret or a gitignored .npmrc.',
  },
  {
    id: 'hardcoded_secret',
    name: 'DigitalOcean Personal Access Token',
    kindOf: () => 'random-token',
    compiled: compileDetectorRegex(`['"]?\\b(dop_v1_[0-9a-f]{64})\\b['"]?`, 'm'),
    severity: 'high',
    confidence: 'HIGH',
    explanation: 'Hardcoded DigitalOcean access token detected. Anyone who can read the repository can use it with the permissions of its owner.',
    recommendation: 'Remove it from the repository and revoke the token in the DigitalOcean control panel. Use a secret store.',
  },
  {
    id: 'hardcoded_secret',
    name: 'Shopify Admin API Token',
    kindOf: () => 'random-token',
    compiled: compileDetectorRegex(`['"]?\\b(shpat_[0-9a-f]{32})\\b['"]?`, 'm'),
    severity: 'high',
    confidence: 'HIGH',
    explanation: 'Hardcoded Shopify Admin API token detected. Anyone who can read the repository can use it with the permissions of its owner.',
    recommendation: 'Remove it from the repository and rotate the token in the Shopify admin. Use a secret store.',
  },
  {
    id: 'hardcoded_secret',
    name: 'PyPI API Token',
    kindOf: () => 'random-token',
    compiled: compileDetectorRegex(`['"]?\\b(pypi-[A-Za-z0-9_\\-]{50,1000})\\b['"]?`, 'm'),
    severity: 'high',
    confidence: 'HIGH',
    explanation: 'Hardcoded PyPI API token detected. Anyone who can read the repository can use it with the permissions of its owner.',
    recommendation: 'Remove it from the repository and revoke the token on pypi.org. Use trusted publishing or a CI secret.',
  },
  // OpenAI legacy key: `sk-` + 48 letters and digits (the sk-proj- and variable-name forms are above).
  {
    id: 'hardcoded_secret',
    name: 'OpenAI Legacy API Key (bare)',
    kindOf: () => 'random-token',
    compiled: compileDetectorRegex(`['"]?\\b(sk-[a-zA-Z0-9]{48})\\b['"]?`, 'm'),
    severity: 'high',
    confidence: 'HIGH',
    explanation: 'Hardcoded OpenAI API key detected. Leaking this key allows unauthorized use of your OpenAI account, incurring charges.',
    recommendation: 'Remove the key from source code. Use process.env.OPENAI_API_KEY and store the value in a .env file that is gitignored.',
  },
  // Azure storage account key, as written in a connection string or config: `AccountKey=` + 86 base64 characters + `==`.
  {
    id: 'hardcoded_secret',
    name: 'Azure Storage Account Key',
    kindOf: () => 'azure-storage-key',
    compiled: compileDetectorRegex(`AccountKey\\s*=\\s*([A-Za-z0-9+/]{86}==)`, 'm'),
    severity: 'high',
    confidence: 'HIGH',
    explanation: 'Hardcoded Azure storage account key detected. It gives full access to every blob, queue, table and file in the storage account.',
    recommendation: 'Remove from source code and rotate the key in the Azure portal. Use a managed identity or process.env and a gitignored .env file.',
  },
  // Razorpay live secret key
  {
    id: 'hardcoded_secret',
    name: 'Razorpay Secret Key',
    nameBased: true,
    compiled: compileDetectorRegex(
      `(?:razorpay[_\\-]?(?:key[_\\-]?)?secret|RAZORPAY_KEY_SECRET)\\s*[=:]\\s*['"]?([a-zA-Z0-9]{20,})['"]?`,
      'im',
    ),
    severity: 'high',
    confidence: 'HIGH',
    explanation: 'Hardcoded Razorpay secret key detected. This allows unauthorized access to your Razorpay payment account.',
    recommendation: 'Remove from source code. Use process.env.RAZORPAY_KEY_SECRET and store in a gitignored .env file.',
  },
  // JWT secret
  // Free-tier secret gaps: the opening quote used to be MANDATORY (`['"]([^'"]{16,})`),
  // which only matches source-file assignment style (`const x = "value"`). A .env
  // file's `JWT_SECRET=value` line has no quotes at all, so this pattern never
  // matched .env content. Quotes are now optional on both sides, and the capture
  // class excludes whitespace/quotes/`#` (env comment marker) so an unquoted value
  // still terminates correctly at end-of-value instead of swallowing trailing
  // content. Quoted-value behavior (source files) is unchanged.
  {
    id: 'hardcoded_secret',
    name: 'JWT Secret',
    nameBased: true,
    compiled: compileDetectorRegex(
      `(?:jwt[_\\-]?secret|JWT_SECRET)\\s*[=:]\\s*['"]?([^\\s'"#]{16,})['"]?`,
      'im',
    ),
    severity: 'high',
    confidence: 'HIGH',
    explanation: 'Hardcoded JWT secret detected. Exposing this allows attackers to forge valid JWT tokens and bypass authentication.',
    recommendation: 'Remove from source code. Generate a strong random secret, store it in environment variables.',
  },
  // Supabase service-role key — current key format (2025+ rotation: sb_secret_...)
  // Free-tier secret gaps: the free tier had no Supabase-specific service-role pattern at
  // all — a variable literally named SERVICE_ROLE_KEY matched none of the generic
  // secret-name keywords (api_key/secret/token/password/auth_key/access_key) below,
  // per a miss seen on a real project.
  // This prefix match covers the current opaque key format; the legacy JWT format
  // (pre-2025 projects) is handled separately by checkSupabaseServiceRoleJwt below,
  // which decodes the payload rather than pattern-matching the shape.
  {
    id: 'hardcoded_secret',
    name: 'Supabase Service-Role Key',
    kindOf: () => 'random-token',
    compiled: compileDetectorRegex(`['"]?(sb_secret_[a-zA-Z0-9_\\-]{20,})['"]?`, 'm'),
    severity: 'critical',
    confidence: 'HIGH',
    explanation: 'Hardcoded Supabase service-role key detected (current sb_secret_ key format). This key bypasses Row Level Security entirely and grants full read/write access to every table.',
    recommendation: 'Remove from source code and any .env file committed to git. Use process.env.SUPABASE_SERVICE_ROLE_KEY server-side only — never a NEXT_PUBLIC_/VITE_/EXPO_PUBLIC_-prefixed variable. Rotate the key in the Supabase dashboard (Project Settings → API).',
  },
  // Database URL with embedded credentials
  {
    id: 'hardcoded_secret',
    name: 'Database URL with Credentials',
    nameBased: true,
    compiled: compileDetectorRegex(
      `(?:(?:database[_\\-]?url|DATABASE_URL|db[_\\-]?url|DB_URL|connection[_\\-]?string|CONNECTION_STRING)\\s*[=:]\\s*)?['"]?((?:postgres|postgresql|mysql|mongodb|mongodb\\+srv|redis|amqp|rabbitmq|mssql|sqlserver):\\/\\/[^:'"]+:[^@'"]+@[^'"]+)['"]?`,
      'im',
    ),
    severity: 'critical',
    confidence: 'HIGH',
    explanation: 'Database URL with embedded credentials detected. This exposes the database host, username, and password directly.',
    recommendation: 'Remove credentials from the URL. Use environment variables and ensure the .env file is gitignored.',
  },
  // Generic assignment: VAR = "long-base64/alphanumeric string"
  // D.4 REWRITE: Removed native negative-lookahead (?!\s*\+|\.) — not supported by re2js.
  // Equivalent behavior is achieved via postExcludeFollowedBy() which checks the
  // character immediately after the closing quote. See DIFFERENTIAL NOTE above.
  // Free-tier secret gaps: both quotes used to be MANDATORY (`['"](...)['"]`), which only
  // matches source-file assignment style (`const x = "value"`) and never a .env file's
  // unquoted `TOKEN=value` line — confirmed by a miss seen on a real project (INTERNAL_DEPLOY_TOKEN
  // caught when moved into config.ts, not when left in .env). Quotes are now optional;
  // the capture class already excludes whitespace and quote characters, so an unquoted
  // .env value still terminates correctly instead of over-capturing.
  {
    id: 'hardcoded_secret',
    name: 'High-Entropy Secret String',
    nameBased: true,
    compiled: HIGH_ENTROPY_RE,
    severity: 'medium',
    confidence: 'MEDIUM',
    explanation: 'A variable with a secret-sounding name is assigned a long literal string that resembles an API key or token.',
    recommendation: 'Move this value to a .env file and reference it via process.env. Never hardcode credentials.',
    // Exact equivalent of native negative-lookahead (?!\s*\+|\.) — suppress the
    // match iff the text immediately following it matches EITHER:
    //   (a) \s*\+ — zero or more JS-whitespace chars then a literal '+'
    //   (b) \. — an IMMEDIATE dot (no leading whitespace; the alternation has no \s*)
    // Algorithm uses plain string operations only (no native RegExp, no ReDoS risk):
    //   1. Immediate dot -> suppress.
    //   2. Skip JS \s chars (code points: 0x09 0x0a 0x0b 0x0c 0x0d 0x20 0xa0
    //      0x1680 0x2000-0x200a 0x2028 0x2029 0x202f 0x205f 0x3000 0xfeff);
    //      if the first non-ws char is '+' -> suppress.
    //   3. Otherwise -> KEEP (flag the secret).
    postExcludeFollowedBy: (restAfterMatch: string): boolean => {
      if (restAfterMatch.length === 0) return false          // end-of-line: KEEP
      if (restAfterMatch[0] === '.') return true             // immediate dot: suppress
      // Skip optional JS whitespace chars (replicates \s* in the native lookahead)
      let i = 0
      while (i < restAfterMatch.length) {
        const cp = restAfterMatch.codePointAt(i) ?? 0
        if (
          cp === 0x09 || cp === 0x0a || cp === 0x0b || cp === 0x0c || cp === 0x0d ||
          cp === 0x20 || cp === 0xa0 || cp === 0x1680 ||
          (cp >= 0x2000 && cp <= 0x200a) ||
          cp === 0x2028 || cp === 0x2029 || cp === 0x202f || cp === 0x205f ||
          cp === 0x3000 || cp === 0xfeff
        ) {
          i++ // all these code points are in BMP (single UTF-16 char unit)
        } else {
          break
        }
      }
      return restAfterMatch[i] === '+'                       // first non-ws = '+': suppress
    },
  },
]

// Private key block pattern (PEM headers) — compiled with re2js
const PRIVATE_KEY_RE = compileDetectorRegex(
  `-----BEGIN\\s(?:RSA\\s|EC\\s|DSA\\s|OPENSSH\\s|ENCRYPTED\\s)?PRIVATE KEY-----`,
  'm',
)

/** How much text after a private key header the validator may read (a 4096-bit RSA key is about 3.3 KB). */
const PRIVATE_KEY_LOOKAHEAD_CHARS = 16 * 1024 + 64

// NEXT_PUBLIC_ environment variable pattern — compiled with re2js
const NEXT_PUBLIC_SECRET_RE = compileDetectorRegex(
  `NEXT_PUBLIC_(?:[A-Z_]*(?:KEY|SECRET|TOKEN|PASSWORD|AUTH)[A-Z_]*)=['"']?([a-zA-Z0-9\\/+_\\-]{16,})['"']?`,
  'm',
)

// Env variable reference-only pattern (process.env.X) — compiled with re2js
// Used to skip lines that only reference env vars, not assign literal values.
const ENV_REFERENCE_ONLY_RE = compileDetectorRegex(`process\\.env\\.[A-Z_]+`)

// Literal-assignment guard — used alongside ENV_REFERENCE_ONLY_RE
const LITERAL_ASSIGN_RE = compileDetectorRegex(`=\\s*['"]`)

// Comment-skip patterns — applied per-line to filter out comment lines
// These two are also compiled with re2js for engine consistency.
const LINE_COMMENT_RE = compileDetectorRegex(`^\\s*(\\/\\/|#)`, 'm')

// ---------------------------------------------------------------------------
// Supabase service-role key — legacy JWT format (free-tier secret gaps)
// ---------------------------------------------------------------------------
//
// Pre-2025-key-rotation Supabase projects issue the `anon` and `service_role`
// keys as HS256 JWTs (header.payload.signature, each segment base64url —
// e.g. `eyJhbGci...`). Both keys share the EXACT same shape; the only
// structural difference is the `role` claim inside the base64url-decoded
// payload ("anon" vs "service_role"). A shape-only regex cannot tell them
// apart — this is exactly what the 2026-07-20 comparison article documented
// every scanner getting wrong: gitleaks' generic `jwt` rule "fires on BOTH
// service-role and anon keys — no role distinction" (a match without a
// meaning), TruffleHog and ShipGuard both missed it outright, and GitHub only
// documents the new sb_secret_ format.
//
// The precision guard here is a REAL decode, not a shape guess: base64url-
// decode the payload segment and JSON.parse it, and flag ONLY when the parsed
// `role` claim is EXACTLY "service_role". An anon-role JWT, an authenticated-
// role JWT, or any eyJ-shaped string that fails to decode/parse as JSON never
// fires — this is the specific false-positive class the article called out,
// and it's why this differs from (and is more precise than) a generic JWT
// pattern. Decoding base64 + parsing JSON is string/data parsing, not code
// AST parsing — compliant with the V1 regex/string-only, no-AST contract.
const JWT_SHAPE_RE = compileDetectorRegex(
  `(eyJ[A-Za-z0-9_\\-]{5,})\\.(eyJ[A-Za-z0-9_\\-]{5,})\\.([A-Za-z0-9_\\-]{10,})`,
)

/** Base64url-decode a JWT segment. Returns null (never throws) if it isn't valid base64url/UTF-8. */
function base64UrlDecodeJwtSegment(segment: string): string | null {
  try {
    const decoded = Buffer.from(segment, 'base64url').toString('utf8')
    // Buffer.from() never throws on non-base64url chars — it silently drops them,
    // which could turn garbage into an empty/short string. Guard against that.
    return decoded.length > 0 ? decoded : null
  } catch {
    return null
  }
}

/**
 * Returns the JWT payload's `role` claim, or null when this candidate isn't a
 * decodable JWT payload at all (not base64url, not valid JSON, or no string
 * `role` field). null is a filter signal, not an error — most eyJ-shaped
 * matches in a scan are legitimate non-Supabase JWTs (session tokens, etc.)
 * and this is expected to return null for the overwhelming majority of them.
 */
function extractJwtRoleClaim(payloadSegment: string): string | null {
  return extractJwtStringClaim(payloadSegment, 'role')
}

/** One string claim of a JWT payload, or null when the payload does not decode or the claim is not a string. */
function extractJwtStringClaim(payloadSegment: string, claim: string): string | null {
  const decoded = base64UrlDecodeJwtSegment(payloadSegment)
  if (decoded === null) return null
  try {
    const parsed = JSON.parse(decoded) as Record<string, unknown>
    return typeof parsed[claim] === 'string' ? (parsed[claim] as string) : null
  } catch {
    return null // not valid JSON -> not a JWT payload we recognize; not an error condition
  }
}

/** The service-role key the Supabase docs and `supabase start` hand out to everyone (issuer `supabase-demo`). */
const SUPABASE_DEMO_ISSUER = 'supabase-demo'

// ---------------------------------------------------------------------------
// Public (publishable) keys and placeholder text are not leaked secrets (0.12 trust fixes)
// ---------------------------------------------------------------------------
//
// A key that is MEANT to ship to the browser is not a leak, and flagging it as a critical secret
// on the first scan of every Supabase / Stripe / Clerk app teaches the user to ignore the tool:
//   - Stripe and Clerk publishable keys: pk_live_ / pk_test_ (Stripe docs: publishable keys "can be
//     publicly accessible in your web or mobile app's client-side code").
//   - Supabase anon key: a JWT whose decoded payload says role "anon" (decoded, not guessed), and the
//     newer sb_publishable_ key. The service_role JWT and sb_secret_ are NEVER treated as public.
// Placeholder text in a README or .env.example (sk_live_xxxx..., your-api-key, REPLACE_ME) is not a key.
const PUBLISHABLE_PREFIX_RE = compileDetectorRegex(`^(?:pk_(?:live|test)_|sb_publishable_|phc_)[A-Za-z0-9_\\-]+$`)
const PLACEHOLDER_VALUE_RE = compileDetectorRegex(
  // Every alternative is anchored to the WHOLE value (or, for a URL, to the whole password part).
  `^(?:[a-z]{1,6}[_-]){0,3}x{3,}(?:[_-]x{3,})*$|\\*{3,}|\\.{3}|\u2026|^(?:[a-z0-9]{1,8}[_\\-]){0,3}your[_\\- ].*$|^.*[_\\-]here$|^(?:[a-z0-9]{1,8}[_\\-]){0,3}(?:replace[_\\-]?me|change[_\\-]?me|placeholder|redacted|dummy|todo|tbd|fixme)(?:[_\\-](?:replace[_\\-]?me|change[_\\-]?me|placeholder|redacted|dummy|todo|tbd|fixme))*$|^(?:changeme|secret|password|passw0rd|test|example|none|null|undefined)$|^<[^>]{1,60}>$|^\\{\\{.*\\}\\}$|^\\$\\{.*\\}$|^\\[[a-z0-9_\\- ]+\\]$|^%[a-z0-9_]+%$|:\\/\\/[^\\s:\\/@]*:(?:<[^>@]{1,40}>|\\$\\{[^}@]+\\}|\\{\\{[^}@]+\\}\\}|%[A-Za-z0-9_]+%|your[_\\-]?password|change[_\\-]?me|\\*+|x{3,})@`,
  'i',
)
const ASSIGNED_LITERAL_RE = compileDetectorRegex(`[=:]\\s*['"\`]?([^\\s'"\`;,]+)`)

/** True when `value` is a key that is designed to be public (see block comment above). Pure. */
/**
 * A Google `AIza...` key inside a Firebase web config object is a public identifier by design
 * (Firebase docs: "Firebase API keys are not secrets"; access is governed by rules, not this key).
 * True only when the key is assigned to `apiKey` and the surrounding lines look like a Firebase
 * client config, and the file does not use the server-side Admin SDK.
 */
const FIREBASE_CONFIG_CONTEXT_RE = compileDetectorRegex(`firebaseConfig|initializeApp|authDomain|messagingSenderId|storageBucket|measurementId`)
const API_KEY_ASSIGN_RE = compileDetectorRegex(`\\bapiKey['"]?\\s*[:=]`)
const FIREBASE_ADMIN_RE = compileDetectorRegex(`firebase-admin|firebase_admin`)
export function isFirebaseWebConfigKey(lines: string[], i: number, content: string): boolean {
  if (!API_KEY_ASSIGN_RE.test(lines[i])) return false
  if (FIREBASE_ADMIN_RE.test(content)) return false
  const window = lines.slice(Math.max(0, i - 12), i + 13).join('\n')
  return FIREBASE_CONFIG_CONTEXT_RE.test(window)
}

export function isPublicKeyValue(value: string): boolean {
  const v = value.trim()
  if (PUBLISHABLE_PREFIX_RE.test(v)) return true
  const parts = v.split('.')
  if (parts.length === 3 && parts[0].startsWith('eyJ') && parts[1].startsWith('eyJ')) {
    return extractJwtRoleClaim(parts[1]) === 'anon'
  }
  return false
}

/** True when `value` is obvious placeholder text, not a real credential. Pure. */
export function isPlaceholderValue(value: string): boolean {
  return PLACEHOLDER_VALUE_RE.test(value)
}

// Words that mark a value as documentation or a stand-in, wherever they sit inside it.
const FAKE_MARKER_RE = compileDetectorRegex(
  'example|sample|dummy|fake|not[_\\-]?real|placeholder|replace[_\\-]?me|change[_\\-]?me|your[_\\-]?(?:api|key|secret|token)|test[_\\-]?key|insert[_\\-]?(?:key|here)',
  'i',
)
// Walks of the alphabet or digits that people type as a stand-in key.
const SEQUENCE_RUNS = [
  '01234567890123456789',
  'abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyz',
  '0123456789abcdef0123456789abcdef',
  'qwertyuiopasdfghjklzxcvbnm',
]

/**
 * True when a key-shaped value is obviously a stand-in: a placeholder (what `isPlaceholderValue`
 * already skips), a documentation marker (`EXAMPLE`, `dummy`...), one or two repeated characters,
 * a short unit repeated end to end (`1234567890` x4), or a plain keyboard/alphabet/digit run.
 * It only ever LOWERS a finding's confidence: a random-looking key is never matched here and no
 * finding is dropped. Pure.
 */
export function looksFakeKey(value: string): boolean {
  const v = value.trim()
  if (v === '') return false
  if (isPlaceholderValue(v) || FAKE_MARKER_RE.test(v)) return true
  // Drop the provider prefix (`sk-proj-`, `sk_live_`, `sk-ant-api03-`) and judge the body.
  let body = v
  for (;;) {
    const dash = body.indexOf('-')
    const under = body.indexOf('_')
    const sep = dash < 0 ? under : under < 0 ? dash : Math.min(dash, under)
    if (sep < 1 || sep > 10) break
    body = body.slice(sep + 1)
  }
  if (body.length < 8) return false
  if (isPlaceholderValue(body)) return true
  if (new Set(body.toLowerCase()).size <= 2) return true
  for (let unit = 1; unit <= 10 && unit * 2 <= body.length; unit++) {
    if (body.length % unit !== 0) continue
    const chunk = body.slice(0, unit)
    if (chunk.repeat(body.length / unit) === body) return true
  }
  const lower = body.toLowerCase()
  return lower.length >= 10 && SEQUENCE_RUNS.some((run) => run.includes(lower))
}

/** The part of a matched value that is the secret: a URL's password, else the value itself. Pure. */
function secretPart(value: string): string {
  if (!value.includes('://')) return value
  return URL_PASSWORD_RE.exec(value)?.groups[0] ?? ''
}

/**
 * True when a value is plainly a stand-in, judged on the WHOLE value: a placeholder or documentation marker
 * (`change-me-...`, `...EXAMPLE...`), one or two repeated characters, a short unit repeated end to end, or a
 * plain alphabet / digit / keyboard run. Narrower than looksFakeKey (which also judges the part after a
 * prefix and only lowers confidence): this one is used to SKIP name-based matches, so it must not catch a
 * human-chosen long secret that merely ends in digits. Pure.
 */
export function isStandInValue(value: string): boolean {
  const v = secretPart(value.trim())
  if (v === '') return false
  if (isPlaceholderValue(v) || FAKE_MARKER_RE.test(v)) return true
  if (v.length < 8) return false
  if (new Set(v.toLowerCase()).size <= 2) return true
  for (let unit = 1; unit <= 10 && unit * 2 <= v.length; unit++) {
    if (v.length % unit === 0 && v.slice(0, unit).repeat(v.length / unit) === v) return true
  }
  const lower = v.toLowerCase()
  return lower.length >= 10 && SEQUENCE_RUNS.some((run) => run.includes(lower))
}

/** The literal written after `=` or `:` in `rest`, up to the next quote, space, `;` or `,` ('' if none). */
function assignedLiteral(rest: string): string {
  const m = ASSIGNED_LITERAL_RE.exec(rest)
  return m ? (m.groups[0] ?? '') : ''
}

/**
 * The format verdict for one provider-prefixed value. A value that only 'plausible' by shape but reads as a
 * stand-in (documentation words, repeated characters, an alphabet run) or was typed by a person (a walk, words, a
 * zero run: looksHumanChosen) is a look-alike. A 'valid' value is never overridden: its checksum or structure is the proof.
 */
function judgeKey(kind: KeyKind, value: string): KeyVerdict {
  const verdict = validateKey(kind, value)
  if (verdict !== 'plausible') return verdict
  return looksFakeKey(withoutChanceWord(value)) || looksHumanChosen(value) ? 'invalid' : verdict
}

// Provider prefixes whose random part has no checksum: judged on the random part and the stand-in words only.
const RANDOM_TOKEN_PREFIXES = [
  'sk-proj-', 'sk-ant-', 'sk-', 'sb_secret_', 'AIza', 'hf_', 're_', 'xoxb-', 'xoxp-', 'xoxa-', 'xoxr-', 'xoxs-', 'xoxo-',
  'npm_', 'glpat-', 'shpat_', 'SG.', 'dop_v1_', 'pypi-', 'whsec_',
]

/** Which format rule judges a bare key value, by its prefix. null = not a provider key shape we know: not judged. Pure. */
function keyKindOf(value: string): KeyKind | null {
  if (isGithubTokenPrefix(value)) return 'github-token'
  if (value.startsWith('github_pat_')) return 'github-fine-grained'
  if (value.startsWith('AKIA') || value.startsWith('ASIA')) return 'aws-access-key-id'
  if (value.startsWith('sk_live_') || value.startsWith('rk_live_')) return 'stripe-secret'
  if (isTwilioApiKeyShape(value)) return 'twilio-api-key'
  return RANDOM_TOKEN_PREFIXES.some((p) => value.startsWith(p)) ? 'random-token' : null
}

// The whole shape (characters and length) of each provider key we know, for the backwards reading below: a prefix
// and some random characters are not enough. One anchored pattern, so a value matches only when it is exactly a key.
const FULL_KEY_SHAPE_RE = compileDetectorRegex(
  '^(?:' + [
    'gh[pousr]_[A-Za-z0-9]{36}', 'github_pat_[A-Za-z0-9_]{82}', '(?:AKIA|ASIA)[0-9A-Z]{16}', '(?:sk|rk)_live_[A-Za-z0-9]{24,99}',
    'sk-(?:proj|svcacct|admin)-[A-Za-z0-9_\\-]{20,200}','sk-ant-(?:api\\d+-)?[A-Za-z0-9_\\-]{20,150}', 'sk-[A-Za-z0-9]{48}', 'AIza[0-9A-Za-z_\\-]{35}',
    'hf_[A-Za-z0-9]{34}', 're_[A-Za-z0-9]{6,12}_[A-Za-z0-9]{20,40}', 'xox[bpoasr]-[0-9A-Za-z\\-]{10,120}', 'sb_secret_[A-Za-z0-9_\\-]{20,150}',
    'whsec_[A-Za-z0-9]{32,64}', 'SK[0-9a-f]{32}', 'npm_[A-Za-z0-9]{36}', 'glpat-[A-Za-z0-9_\\-]{20,64}', 'shpat_[0-9a-f]{32}',
    'SG\\.[A-Za-z0-9_\\-]{22}\\.[A-Za-z0-9_\\-]{43}', 'dop_v1_[0-9a-f]{64}', 'pypi-[A-Za-z0-9_\\-]{50,1000}',
  ].join('|') + ')$',
)

// Longest value read backwards (current OpenAI project and service-account keys run to about 170 characters) and how far
// past a match the quoted value is read. Both are fixed, so reading the value costs the same on a 1 MB line as on a short one.
const MAX_REVERSED_VALUE = 256
const LITERAL_WINDOW = 512

/**
 * The format verdict of a value read backwards, when that reading is exactly a known provider key (its own
 * characters and length) and not a look-alike; else null. Pure.
 */
function reversedKeyVerdict(value: string): KeyVerdict | null {
  if (value.length > MAX_REVERSED_VALUE) return null
  const forwards = [...value].reverse().join('')
  const kind = keyKindOf(forwards)
  if (kind === null || !FULL_KEY_SHAPE_RE.test(forwards)) return null
  const verdict = judgeKey(kind, forwards)
  return verdict === 'invalid' ? null : verdict
}

/** The literal assigned right after a name-based match, read inside a fixed window past the match. */
function literalAfter(line: string, match: { index: number; match: string }): string {
  return assignedLiteral(line.slice(match.index, match.index + match.match.length + LITERAL_WINDOW))
}

/**
 * The format verdict for a bare value a corpus rule matched, by the same rule the
 * built-in patterns use. null when the value has no known provider prefix: it is then not judged here and its finding
 * is left exactly as the rule that found it made it (deny by default: nothing is demoted on a guess). Pure.
 */
export function judgeProviderKey(value: string): KeyVerdict | null {
  const kind = keyKindOf(value)
  return kind === null ? null : judgeKey(kind, value)
}

/**
 * A long random key can hold the four letters `fake` by chance (about 1 key in 10,000 at 100 characters, any
 * case). In a value that is plainly random (30 characters or more, 4.2 bits of entropy per character or
 * more, and not typed by a person: looksHumanChosen) that word alone is not a stand-in signal, so it is blanked
 * before the stand-in check. Camel-case words (`FakeShipGuardFixtureKey...`) have high entropy too, so entropy alone
 * cannot tell them from a random key; looksHumanChosen does. A sentence like `fake-key-for-testing-1234` is far
 * below that entropy and stays a stand-in. The longer markers (`example`, `placeholder`, `your-key`...) are too
 * long to occur by chance and always count.
 */
function withoutChanceWord(value: string): string {
  if (value.length < 30 || shannonEntropy(value) < 4.2 || looksHumanChosen(value)) return value
  const low = value.toLowerCase()
  let out = ''
  let i = 0
  for (;;) {
    const j = low.indexOf('fake', i)
    if (j < 0) return out + value.slice(i)
    out += value.slice(i, j) + '~~~~'
    i = j + 4
  }
}

function checkSupabaseServiceRoleJwt(file: FileInfo, findings: Finding[], policy: Policy, dedupe: SecretDedupe): void {
  const { content, relativePath } = file
  const lines = content.split('\n')

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    // A decoded service-role claim is proof in itself, so a key left in a comment is a leak too.

    for (const m of JWT_SHAPE_RE.matchAll(line)) {
      const payloadSegment = m.groups[1] // groups[0]=header, groups[1]=payload, groups[2]=signature
      if (!payloadSegment) continue
      const role = extractJwtRoleClaim(payloadSegment)
      if (role !== 'service_role') continue // precision guard — anon/authenticated/undecodable: not flagged
      // The public local-development key is a look-alike: shown at LOW, never stops anything.
      const demo = extractJwtStringClaim(payloadSegment, 'iss') === SUPABASE_DEMO_ISSUER

      const id = 'hardcoded_secret'
      const jwtFinding: Finding = {
        id,
        title: 'Supabase Service-Role Key (legacy JWT format)',
        severity: 'critical',
        category: 'secrets',
        file: relativePath,
        line: i + 1,
        evidence: maskSecret('supabase_service_role_key', m.match),
        confidence: demo ? 'LOW' : 'HIGH',
        explanation:
          'A legacy-format Supabase service-role key was found — a JWT whose decoded payload contains "role":"service_role". ' +
          'This key bypasses Row Level Security entirely and grants full read/write access to every table, regardless of any RLS policy.',
        recommendation:
          'Remove immediately, including from any .env file. Never reference it from a NEXT_PUBLIC_/VITE_/EXPO_PUBLIC_-prefixed variable ' +
          'or client-side code. Use it only in server-only code via process.env.SUPABASE_SERVICE_ROLE_KEY, and rotate it in the Supabase ' +
          'dashboard (Project Settings → API) since any repo exposure must be treated as compromised.',
        blocking: policy.block.includes(id) && !demo,
      }
      stampFindingIdentity(jwtFinding, m.match)
      if (!dedupe.fold(findings, i, m.index, m.match, jwtFinding, demo ? evidenceRank('invalid') : evidenceRank('valid'))) findings.push(jwtFinding)
    }
  }
}

// ---------------------------------------------------------------------------
// Main check implementation
// ---------------------------------------------------------------------------

const SECRET_KEY_NAME_RE = compileDetectorRegex(
  `(?:SECRET|PASS|PWD|PRIVATE|TOKEN|API_?KEY|ACCESS_?KEY|SERVICE_?ROLE|CREDENTIAL|DATABASE_URL|DB_URL|CONNECTION_STRING|SALT|SESSION|JWT|COOKIE|SIGNING|WEBHOOK|DSN|AUTH|_KEY$|_PAT$|^KEY$)`,
  'i',
)
const STRONG_SECRET_NAME_RE = compileDetectorRegex(`(?:SECRET|PRIVATE|PASSWORD|PASSWD|SERVICE_?ROLE|SIGNING)`, 'i')
const PUBLIC_PREFIX_KEY_RE = compileDetectorRegex(`^(?:NEXT_PUBLIC|VITE|EXPO_PUBLIC|PUBLIC|REACT_APP|NUXT_PUBLIC|GATSBY)_`)
// Credentials inside a URL: scheme://user:password@host or scheme://:password@host (empty user).
const URL_USERINFO_RE = compileDetectorRegex(`^[a-z][a-z0-9+.\\-]*:\\/\\/([^\\/\\s@?#]*)@`, 'i')
// Shapes that are public or plain configuration, never a secret. Everything else in a tracked .env is flagged.
const PUBLIC_CONFIG_VALUE_RE = compileDetectorRegex(
  `^(?:true|false|yes|no|on|off|0|1|[0-9]{1,5}|development|production|test|staging|preview|local|debug|info|warn|error|trace|silent|[a-z]{2}-[a-z]+-[0-9]|https?:\\/\\/[^\\s@]+|[a-z0-9][a-z0-9.\\-]*\\.[a-z]{2,}(?::[0-9]{1,5})?(?:\\/[^\\s@]*)?|localhost(?::[0-9]{1,5})?|127\\.0\\.0\\.1(?::[0-9]{1,5})?)$`,
  'i',
)

// .env line helpers (re2js; anchored / first-match semantics identical to the former native /^export\s+/ and split(/\s+#/)[0]).
const EXPORT_PREFIX_RE = compileDetectorRegex(`^export\\s+`)
const INLINE_COMMENT_RE = compileDetectorRegex(`\\s+#`)

/** True when the userinfo part of a URL carries a password that is not a whole-token placeholder. Pure. */
function urlHasRealPassword(value: string): boolean {
  const m = URL_USERINFO_RE.exec(value)
  if (!m) return false
  const info = m.groups[0] ?? ''
  const colon = info.indexOf(':')
  if (colon === -1) return false // user only (git@host): no password
  const pw = info.slice(colon + 1)
  if (pw === '') return false
  return !isPlaceholderValue(`://u:${pw}@`)
}

/** The `KEY=value` lines of a .env file with a non-empty value: comments, blank lines and inline comments dropped, quotes removed. Pure. */
function envAssignments(content: string): Array<{ key: string; value: string }> {
  const out: Array<{ key: string; value: string }> = []
  for (const raw of content.split('\n')) {
    const line = raw.trim()
    if (line === '' || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const key = EXPORT_PREFIX_RE.replace(line.slice(0, eq), '').trim()
    let value = line.slice(eq + 1).trim()
    const q = value.charAt(0)
    if ((q === '"' || q === "'") && value.indexOf(q, 1) > 0) value = value.slice(1, value.indexOf(q, 1))
    else {
      const c = INLINE_COMMENT_RE.exec(value)
      value = (c ? value.slice(0, c.index) : value).trim()
    }
    if (value !== '') out.push({ key, value })
  }
  return out
}

/**
 * True when a .env file carries something that could be a secret. Inverted on purpose (fail closed): ANY
 * non-empty value flags the file unless it is a known-public shape (anon JWT, pk_ / sb_publishable_ keys, a
 * NEXT_PUBLIC_-style variable that is not secret-named, booleans, ports, hostnames and URLs without
 * credentials) or a whole-value placeholder. Pure.
 */
export function envFileHasSecret(content: string): boolean {
  for (const { key, value } of envAssignments(content)) {
    if (URL_USERINFO_RE.test(value)) {
      if (urlHasRealPassword(value)) return true
      continue
    }
    if (isPublicKeyValue(value) || isPlaceholderValue(value)) continue
    if (value.includes('hooks.slack.com/') || value.includes('/api/webhooks/')) return true // webhook URLs are secrets
    if (PUBLIC_PREFIX_KEY_RE.test(key) && !STRONG_SECRET_NAME_RE.test(key)) continue // shipped to the browser by design
    if (!SECRET_KEY_NAME_RE.test(key) && PUBLIC_CONFIG_VALUE_RE.test(value)) continue
    return true
  }
  return false
}

/**
 * True when a matched value is a documented test or placeholder value, not a credential: a
 * test-mode Stripe key (`sk_test_`, `rk_test_`) or a placeholder (`your-key-here`, `xxxx`). A value that only
 * looks fake (`...EXAMPLE`, a keyboard run, repeated characters) is NOT skipped: it stays a finding
 * at LOW confidence (looksFakeKey). Such matches are skipped and
 * COUNTED (`coverage.ignoredTestValues`), never reported as findings. Pure.
 */
export function isTestValue(value: string): boolean {
  const v = value.trim()
  // A connection URL is judged by its password only: `example`/`sample` in the HOST name must not
  // hide a real password (`postgres://app:Xk93...@sample-db.example.net/prod`).
  const urlPassword = URL_PASSWORD_RE.exec(v)
  if (v.includes('://')) return isPlaceholderValue(v) || urlPassword?.groups[0] !== undefined && (isPlaceholderValue(urlPassword.groups[0]))
  return TEST_MODE_KEY_RE.test(v) || isPlaceholderValue(v)
}
const URL_PASSWORD_RE = compileDetectorRegex(`://[^\\s:/@]*:([^\\s@]+)@`)
const TEST_MODE_KEY_RE = compileDetectorRegex(`^[rs]k_test_`)

// Passwords that are dev defaults when they sit in a URL for a database on this machine.
const COMMON_DEV_PASSWORDS = new Set([
  'postgres', 'password', 'passwd', 'pass', 'root', 'admin', 'secret', 'changeme', 'test', 'dev', 'mysql', 'redis',
  'example', 'user', 'guest', 'letmein', '123456', '12345678', 'qwerty', 'mongo', 'mongodb', 'docker',
])
const LOCAL_URL_HOST_RE = compileDetectorRegex(`^[a-z][a-z0-9+.\\-]*:\\/\\/[^\\/@\\s]*@(?:localhost|127\\.0\\.0\\.1|0\\.0\\.0\\.0|\\[::1\\]|host\\.docker\\.internal)(?:[:\\/?]|$)`, 'i')

/**
 * True for a database URL on THIS machine whose password is a well-known dev default (`postgres://postgres:postgres@localhost`).
 * A local URL with a strong password, or any remote host, is NOT matched. Pure.
 */
export function isLocalDevDbUrl(value: string): boolean {
  if (!LOCAL_URL_HOST_RE.test(value)) return false
  const m = URL_PASSWORD_RE.exec(value)
  const pw = m?.groups[0]
  if (pw === undefined) return true // no password at all in the URL
  return COMMON_DEV_PASSWORDS.has(pw.toLowerCase()) || pw.length <= 6 || looksFakeKey(pw)
}

// eslint-disable-next-line no-restricted-syntax -- classifies a short captured value
const HAS_DIGIT_RE = /\d/
// eslint-disable-next-line no-restricted-syntax
const HAS_LETTER_RE = /[a-z]/i

/**
 * True when a long value after a secret-sounding name looks like a random token: enough variety per
 * character, and both letters and digits. A word, a sentence run together, or `aaaa...` is not.
 * Used ONLY for the generic name-based rule; provider-prefixed keys never go through it. Pure.
 */
export function looksRandomToken(value: string): boolean {
  if (value.length < 24) return false
  if (HAS_DIGIT_RE.test(value) && HAS_LETTER_RE.test(value)) return shannonEntropy(value) >= 3.3
  return looksRandomLetters(value)
}

// eslint-disable-next-line no-restricted-syntax -- classifies a short captured value
const LETTERS_ONLY_RE = /^[A-Za-z]+$/
// eslint-disable-next-line no-restricted-syntax
const UPPER_RE = /[A-Z]/
// eslint-disable-next-line no-restricted-syntax
const LOWER_RE = /[a-z]/

/**
 * A key with no digit at all (random base-52 letters). Words run together also have no digit, so this is stricter:
 * letters only, both cases, very high variety, and the case flips often (random: about every second letter;
 * CamelCase words: about every fifth). Pure.
 */
function looksRandomLetters(value: string): boolean {
  if (!LETTERS_ONLY_RE.test(value) || !UPPER_RE.test(value) || !LOWER_RE.test(value)) return false
  let flips = 0
  for (let i = 1; i < value.length; i++) if (UPPER_RE.test(value[i]) !== UPPER_RE.test(value[i - 1])) flips++
  return flips / value.length >= 0.3 && shannonEntropy(value) >= 4.5
}

// ---------------------------------------------------------------------------
// Stand-ins: listed as a warning, never a stop. A real-format provider key is never
// decided here: it stops in every place below.
// ---------------------------------------------------------------------------

const PERCENT_ESCAPE_RE = compileDetectorRegex(`%[0-9a-fA-F]{2}`)

/**
 * A password that reads as made by a machine: 10+ characters, well spread, and letters with digits or both letter cases. A
 * word, a name or `testpass` is not. A URL escape (`%40`) is not a character of it.
 */
function looksRandomPassword(password: string): boolean {
  const pw = PERCENT_ESCAPE_RE.replace(password, '')
  if (pw.length < 10 || shannonEntropy(pw) < 3.0) return false
  return (HAS_DIGIT_RE.test(pw) && HAS_LETTER_RE.test(pw)) || (UPPER_RE.test(pw) && LOWER_RE.test(pw))
}

// Folders that hold test material by design. A private key block under one of them (below a test path) is a test certificate.
const FIXTURE_DIRS = new Set(['spec', 'specs', 'fixtures', '__fixtures__', 'testdata', 'test-data', 'cert', 'certs', 'certificates'])

/** True when a path has a fixture folder (spec, fixtures, cert...) above its file name. Pure. */
function inFixtureDir(relativePath: string): boolean {
  return relativePath.split('\\').join('/').split('/').slice(0, -1).some((dir) => FIXTURE_DIRS.has(dir.toLowerCase()))
}

/** User, password and first host of a `scheme://user:password@host` value (the password may hold `@`). null when it has no password. Pure. */
function dbUrlParts(value: string): { user: string; password: string; host: string } | null {
  const start = value.indexOf('://')
  if (start < 0) return null
  const rest = value.slice(start + 3)
  let end = rest.length
  for (const stop of ['/', '?', '#']) {
    const at = rest.indexOf(stop)
    if (at >= 0 && at < end) end = at
  }
  const authority = rest.slice(0, end)
  const at = authority.lastIndexOf('@')
  if (at < 0) return null
  const info = authority.slice(0, at)
  const colon = info.indexOf(':')
  if (colon < 0) return null
  return { user: info.slice(0, colon), password: info.slice(colon + 1), host: (authority.slice(at + 1).split(',')[0] ?? '').split(':')[0].toLowerCase() }
}

// The usual container names of a database service in a compose file: not reachable from outside that network.
const CONTAINER_HOSTS = new Set(['db', 'database', 'postgres', 'postgresql', 'pg', 'mysql', 'mariadb', 'mongo', 'mongodb', 'redis', 'mssql', 'sqlserver'])
// Files where a service URL is configuration: YAML (compose, CI) and env files (.env, .env.example).
const SERVICE_CONFIG_FILE_RE = compileDetectorRegex(`(?:^|/)(?:[^/]+\\.ya?ml|\\.env(?:\\.[^/]+)*)$`, 'i')
// A notebook is code: it never gets the docs softening.
const NOTEBOOK_FILE_RE = compileDetectorRegex(`\\.ipynb$`, 'i')

// A host that is a stand-in or this machine: `host`, `<host>`, `example.com`, `db.example.org`, `localhost`, `your-host`.
const PLACEHOLDER_HOST_RE = compileDetectorRegex(
  `^(?:host|hostname|server|servername|dbhost|db-host|db_host|your[_\\-]?[a-z0-9._\\-]*|xxx+[a-z0-9.\\-]*|example(?:\\.[a-z.]+)?|[a-z0-9.\\-]*\\.example(?:\\.[a-z]+)?|localhost|127\\.0\\.0\\.1|0\\.0\\.0\\.0|host\\.docker\\.internal|[<{$%\\[].*)$`,
  'i',
)
// A password that is written as a word for "password": `pass`, `mypassword`, `your_password`, `password123`.
const PASSWORD_WORD_RE = compileDetectorRegex(`^(?:my|your|the|new|old|some)?[_\\-]?(?:pass(?:word|wd)?|pwd|secret)[_\\-]?(?:here|123|1234|0|1)?$`, 'i')

/** True when the password of a database URL is a placeholder or a default (user name again, `postgres`, `pass`, `<password>`). Pure. */
function isPlaceholderDbPassword(user: string, password: string): boolean {
  const pw = password.toLowerCase()
  return pw === user.toLowerCase() || COMMON_DEV_PASSWORDS.has(pw) || PASSWORD_WORD_RE.test(pw) || isStandInValue(password) || isPlaceholderValue(`://u:${password}@`)
}

/**
 * True when a database URL with a password is a sample, not a credential. Three cases, nothing else:
 *  - the URL sits in a test or spec path, and its password is not random-looking;
 *  - the URL sits in a docs path (README, .md, .mdx, .rst, a docs folder; NOT a notebook), is not random-looking and is
 *    a placeholder: the password is a placeholder or default (`pass`, `<password>`, the user name again) or the host is a
 *    stand-in (`host`, `example.com`, `localhost`, a container name such as `db`);
 *  - the URL is in a YAML or env file, its host is a container name (`db`, `postgres`, `redis`...) and its password is a known
 *    default: the user name again (`umami:umami@db`) or a common dev password (`postgres`, `admin`...).
 * A random-looking password, a real password on a real host in a README, any other host (`prod-db`, `rds`) and any
 * password that is not a default are not matched. Pure.
 */
export function isSampleDbUrl(value: string, role: PathRole | null, relativePath: string): boolean {
  const parts = dbUrlParts(value)
  if (parts === null || parts.password === '' || looksRandomPassword(parts.password)) return false
  const placeholderPw = isPlaceholderDbPassword(parts.user, parts.password)
  if (role === 'test') return true
  if (role === 'docs' && !NOTEBOOK_FILE_RE.test(relativePath) && (placeholderPw || PLACEHOLDER_HOST_RE.test(parts.host) || CONTAINER_HOSTS.has(parts.host))) return true
  return placeholderPw && CONTAINER_HOSTS.has(parts.host) && SERVICE_CONFIG_FILE_RE.test(relativePath.split('\\').join('/'))
}

const DB_URL_PATTERN_NAME = 'Database URL with Credentials'
const HIGH_ENTROPY_PATTERN_NAME = 'High-Entropy Secret String'
const CHANGE_THIS_RE = compileDetectorRegex(`^change[_\\-]?this$`, 'i')
const EXAMPLE_EMAIL_RE = compileDetectorRegex(`^[^@\\s]+@(?:example\\.(?:com|org|net)|localhost|[a-z0-9.\\-]*\\.example)$`, 'i')
const LOCAL_HOST_VALUE_RE = compileDetectorRegex(`^(?:localhost|127\\.0\\.0\\.1|0\\.0\\.0\\.0|host\\.docker\\.internal)(?::[0-9]{1,5})?$`, 'i')
const SWITCH_VALUE_RE = compileDetectorRegex(`^(?:true|false|yes|no|on|off)$`, 'i')
const WHITESPACE_RE = compileDetectorRegex(`\\s`)
// A name that ends or starts with PW (`DB_PW`, `MYSQL_ROOT_PW`) is a password name too.
const PW_NAME_RE = compileDetectorRegex(`(?:^|_)PW(?:_|$)`, 'i')
// A lowercase word with a version number: `node18`, `postgres14`, `v2`, `v1beta`.
const WORD_VERSION_RE = compileDetectorRegex(`^[a-z]+[_\\-]?[0-9]+(?:\\.[0-9]+)*[a-z]{0,4}$`)

/** True when one .env value is plainly not a credential: a placeholder, a local host, an example email, a sample URL, plain words. Pure. */
function isHarmlessEnvValue(key: string, value: string): boolean {
  if (keyKindOf(value) !== null) return false // a provider-prefixed key is judged by its own format, never as a placeholder
  if (value.includes('hooks.slack.com/') || value.includes('/api/webhooks/')) return false
  if (URL_USERINFO_RE.test(value)) return !urlHasRealPassword(value) || isLocalDevDbUrl(value) || isSampleDbUrl(value, null, '.env')
  if (isPublicKeyValue(value) || isPlaceholderValue(value) || CHANGE_THIS_RE.test(value)) return true
  if (LOCAL_HOST_VALUE_RE.test(value) || EXAMPLE_EMAIL_RE.test(value)) return true
  const publicByDesign = PUBLIC_PREFIX_KEY_RE.test(key) && !STRONG_SECRET_NAME_RE.test(key)
  if ((SECRET_KEY_NAME_RE.test(key) || PW_NAME_RE.test(key)) && !publicByDesign) {
    // A secret-named variable holds a secret unless its value is a stand-in, a well-known default or a switch.
    return isStandInValue(value) || COMMON_DEV_PASSWORDS.has(value.toLowerCase()) || SWITCH_VALUE_RE.test(value)
  }
  if (value.includes('://')) return !value.includes('@') // a list of plain URLs; one with credentials is judged as a secret
  if (WHITESPACE_RE.test(value)) return true
  // Any name: a stand-in or a plain config shape (port, region, host name) is harmless; a value that reads as random is not.
  if (isStandInValue(value) || PUBLIC_CONFIG_VALUE_RE.test(value)) return true
  if (looksRandomPassword(value) || looksRandomToken(value)) return false
  // A short value that mixes letters and digits reads as a made-up secret (`Kj8mQ2pZ`, `x7k2p9q1`) unless it is a
  // lowercase word with a version number (`node18`, `v2`) or the name is public by design (NEXT_PUBLIC_...).
  if (publicByDesign) return true
  return !(HAS_DIGIT_RE.test(value) && HAS_LETTER_RE.test(value)) || WORD_VERSION_RE.test(value)
}

/**
 * True when every value in a .env file is harmless (isHarmlessEnvValue): the file is committed but holds placeholders
 * (`changethis`, localhost, example emails), not credentials. Any random-looking value, any provider-prefixed key and
 * any secret-named value that is not a stand-in makes it false. Pure.
 */
export function envFileOnlyPlaceholders(content: string): boolean {
  return envAssignments(content).every(({ key, value }) => isHarmlessEnvValue(key, value))
}

export interface SecretsResult {
  findings: Finding[]
  /** Matches skipped because the value is a documented test or placeholder value. */
  ignoredTestValues: number
  /** Firebase web config apiKeys: public by design, noted not reported (B-07/B-36). */
  publicIdentifiers: number
  /** Name-based matches skipped because the file is test, example or docs code (counted, never silent). */
  skippedByPathRole: { test: number; example: number; docs: number }
}

function checkSecrets(files: FileInfo[], policy: Policy): Finding[] {
  return checkSecretsWithStats(files, policy).findings
}

/** The secrets check plus the number of test values it skipped (for `coverage.ignoredTestValues`). */
export function checkSecretsWithStats(files: FileInfo[], policy: Policy, opts: { includeTests?: boolean } = {}): SecretsResult {
  const findings: Finding[] = []
  let ignoredTestValues = 0
  // Keyed by file, line and value: one file can arrive as several readings (raw, invisible-characters-stripped,
  // UTF-16) and the same skipped line must be counted once, not once per reading.
  const roleSkips = new Set<string>()
  const publicIdentifiers = new Set<string>()
  // One file can arrive as several readings (raw, invisible-characters-stripped, UTF-16). The skip count is the
  // first reading's; a later reading of the same path must not count the same skipped value again.
  const countedPaths = new Set<string>()
  let readingPath: string | undefined
  let ignoredAtStart = 0
  const settleReadingCounts = (): void => {
    if (readingPath === undefined) return
    if (countedPaths.has(readingPath)) ignoredTestValues = ignoredAtStart
    else countedPaths.add(readingPath)
  }

  for (const file of files) {
    settleReadingCounts()
    readingPath = file.relativePath
    ignoredAtStart = ignoredTestValues
    const { content, relativePath } = file
    // test, example or docs file: a finding there is reported and never stops, unless a format check proved the key.
    const role = opts.includeTests ? null : classifyPathRole(relativePath)

    // 1. Detect .env files tracked in git
    let envFindingIdx = -1
    if (isDotEnvFile(relativePath)) {
      const id = 'exposed_env'
      envFindingIdx = findings.length
      findings.push({
        id,
        title: '.env file tracked in git',
        severity: 'high',
        category: 'secrets',
        file: relativePath,
        confidence: 'HIGH',
        explanation:
          'A .env file is tracked in the repository. These files often contain secrets such as API keys, database credentials, and tokens that should never be committed.',
        recommendation:
          'Add .env (and its variants like .env.local, .env.production) to .gitignore. Remove the file from git history using `git rm --cached .env`.',
        blocking: policy.block.includes(id) && role === null,
      })
      // Still scan content inside .env files for specific key patterns below
    }

    // 2. Detect private key blocks
    //    A header with no key behind it (a regex, an error message, a docs snippet cut with `...`) is a look-alike:
    //    shown at LOW, never stops. The first block that parses wins; else the first header is reported.
    let pkExec: { match: string; index: number } | undefined
    let pkVerdict: KeyVerdict = 'invalid'
    let pkSeen = 0
    for (const m of PRIVATE_KEY_RE.matchAll(content)) {
      const verdict = validatePrivateKeyBlock(content.slice(m.index, m.index + PRIVATE_KEY_LOOKAHEAD_CHARS))
      if (pkExec === undefined || (pkVerdict === 'invalid' && verdict !== 'invalid')) { pkExec = m; pkVerdict = verdict }
      if (pkVerdict !== 'invalid' || ++pkSeen >= 20) break
    }
    if (pkExec) {
      const lineNum = content.slice(0, pkExec.index).split('\n').length
      const id = 'hardcoded_secret'
      findings.push({
        id,
        title: 'Private key block in source',
        severity: 'critical',
        category: 'secrets',
        file: relativePath,
        line: lineNum,
        evidence: pkExec.match.trim(),
        confidence: pkVerdict === 'invalid' ? 'LOW' : 'HIGH',
        explanation:
          'A PEM private key block is embedded in the source file. This exposes cryptographic material that can be used to impersonate services, decrypt data, or forge signatures.',
        recommendation:
          'Remove the private key from the codebase immediately. Store keys in a secrets manager (e.g., AWS Secrets Manager, Vault) or as environment variables.',
        // A block in a spec, fixtures or cert folder below a test path is a test certificate by default: listed, not a stop
        // (`--include-tests` reads those paths as code again). The same block anywhere else stops, tests/ code files included.
        blocking: policy.block.includes(id) && pkVerdict !== 'invalid' && !(role === 'test' && inFixtureDir(relativePath)),
      })
    }

    // 3. Check NEXT_PUBLIC_ secret exposure in frontend files AND .env files.
    //    Free-tier secret gaps: this used to be gated on isFrontendFile alone
    //    (app/, pages/, components/ paths only), so a NEXT_PUBLIC_-prefixed
    //    secret declared in .env/.env.local — the far more common place to
    //    declare it — was never scanned at all, regardless of quoting. A real
    //    repro: NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY sitting in .env.local produced no
    //    dedicated finding. A NEXT_PUBLIC_ variable is bundled into the client
    //    build wherever it's declared, so .env files are exactly as dangerous a
    //    source as a hardcoded assignment in a component file.
    const isEnvFileForNextPublicCheck = isDotEnvFile(relativePath)
    if (isFrontendFile(relativePath) || isEnvFileForNextPublicCheck) {
      const lines = content.split('\n')
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]
        const match = NEXT_PUBLIC_SECRET_RE.exec(line)
        if (match && match.groups[0]) {
          // A publishable key (Supabase anon, Stripe/Clerk pk_) or placeholder text is meant to be public.
          if (isPublicKeyValue(assignedLiteral(line.slice(match.index)))) continue
          if (isTestValue(match.groups[0])) { ignoredTestValues++; continue }
          const id = 'exposed_env'
          // Stops only on a real key: a key whose format is proven stops anywhere; one that is merely plausible stops in
          // every folder unless it is a stand-in; a proven look-alike never stops. In a test, example, docs or demo
          // file only a real-format provider key stops: a value with no provider format is reported there, not stopped.
          const kind = keyKindOf(match.groups[0])
          const verdict = kind === null ? null : judgeKey(kind, match.groups[0])
          const stops = verdict === 'valid' || (verdict !== 'invalid' && !isStandInValue(match.groups[0]) && (role === null || verdict === 'plausible'))
          findings.push({
            id,
            title: 'Secret exposed via NEXT_PUBLIC_ prefix',
            severity: 'critical',
            category: 'secrets',
            file: relativePath,
            line: i + 1,
            evidence: `${line.split('=')[0].trim()}=${maskSecret('next_public_secret', match.groups[0])}`,
            confidence: 'HIGH',
            explanation:
              'An environment variable with NEXT_PUBLIC_ prefix containing a secret-sounding name is declared ' +
              (isEnvFileForNextPublicCheck
                ? 'in a .env file. NEXT_PUBLIC_ variables are bundled into client-side JavaScript and exposed to all users regardless of which file declares them.'
                : 'in a frontend file. NEXT_PUBLIC_ variables are bundled into client-side JavaScript and exposed to all users.'),
            recommendation:
              'Move secret API calls to a server-side route (e.g., Next.js API route or Server Action). Never use NEXT_PUBLIC_ for keys, tokens, or secrets.',
            blocking: policy.block.includes(id) && stops,
          })
        }
      }
    }

    // 3b. Supabase service-role key — legacy JWT format (free-tier secret gaps).
    //     Runs against every file's content, mirroring the SECRET_PATTERNS loop
    //     below (which already scans .env content, not just source files).
    const secretDedupe = new SecretDedupe()
    checkSupabaseServiceRoleJwt(file, findings, policy, secretDedupe)

    // 4. Run all secret patterns against content
    //    Skip files that only contain process.env.X references (no literal assignments)
    const lines = content.split('\n')
    // Same-secret folding across patterns AND the Supabase JWT check: see SecretDedupe.
    let foldedLines: string[] | undefined
    for (const pattern of SECRET_PATTERNS) {
      // A pattern with required text is checked line by line with a plain text search: the regex runs only on a line
      // that holds that text (a big bundle has the word "token" on a few lines, not on all of them). A pattern with
      // no known required text is tested on the whole file once first, as before. Either way a line that cannot
      // match never yields a finding, so the findings are the same.
      const gated = pattern.compiled.hasPrefilter
      if (!gated && !pattern.compiled.test(content)) continue

      // Scan line by line for evidence and exact line numbers
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]
        if (gated) {
          foldedLines ??= lines.map(foldContent)
          if (!pattern.compiled.mayMatch(line, foldedLines[i])) continue
        }

        // Skip lines that are pure environment variable references with no quoted literal.
        // env-ref line-skip too broad (false negative):
        // The previous check used LITERAL_ASSIGN_RE (`=\s*['"]`) which only matches the
        // form `= 'value'` / `= "value"`. A line like:
        //   `const url = process.env.DB_URL || "postgres://user:pass@host"`
        // has an env reference AND a hardcoded URL, but `LITERAL_ASSIGN_RE` does NOT match
        // because the quote is after `||`, not after `=`. The whole line was skipped, causing
        // the hardcoded credential to be missed (false negative).
        //
        // Fix: skip the line only when it contains an env reference AND NO quote characters
        // at all (i.e. no string literal of any kind). A line with any `'`, `"`, or `` ` ``
        // might carry a hardcoded secret elsewhere on it and must not be skipped wholesale.
        // This preserves the original intent (pure `x = process.env.SECRET` lines with no
        // quotes are still skipped) while allowing lines that also contain string literals
        // (including template literals) to be scanned normally.
        // include backtick in the guard — a line like
        //   `const k = process.env.KEY || \`sk_live_abc123...\``
        // has no `'` or `"` but does contain a backtick template secret; it must not be skipped.
        if (ENV_REFERENCE_ONLY_RE.test(line) && !line.includes("'") && !line.includes('"') && !line.includes('`')) continue
        // A comment line is skipped for every name-based match (a commented-out `password = x` is prose), but a
        // provider-prefixed key left in a comment is still a leaked key: it goes on to its format check below.
        const inComment = LINE_COMMENT_RE.test(line)
        if (inComment && pattern.kindOf === undefined) continue

        // Iterate ALL matches on the line (not just the first) so that a later
        // genuine secret is not missed when an earlier match is excluded via
        // postExcludeFollowedBy (e.g. `'excl…' + x; 'real…'`).
        // The High-Entropy pattern is searched only at its keywords (see highEntropyMatches), not across a long line.
        const lineMatches = gated && pattern.compiled === HIGH_ENTROPY_RE && foldedLines !== undefined
          ? highEntropyMatches(line, foldedLines[i])
          : pattern.compiled.matchAll(line)
        for (const lineMatch of lineMatches) {
          // Apply post-match exclusion (replaces negative lookahead in pattern #13)
          if (pattern.postExcludeFollowedBy !== undefined) {
            const charAfterIndex = lineMatch.index + lineMatch.match.length
            const restAfterMatch = line.slice(charAfterIndex)
            if (pattern.postExcludeFollowedBy(restAfterMatch)) continue
          }

          // Extract the captured group (the secret value) for redaction
          const secretValue = lineMatch.groups[0] ?? lineMatch.match
          let reversedVerdict: KeyVerdict | null = null
          // Public keys and placeholder text are not leaked secrets (see isPublicKeyValue).
          if (isTestValue(secretValue)) { ignoredTestValues++; continue }
          const nameBasedKind = pattern.nameBased === true && pattern.kindOf === undefined ? keyKindOf(secretValue) : null
          if (pattern.nameBased) {
            // A name-based match (a variable called secret/token/password holding a long string) is decided by the
            // name, so a stand-in value or a test/example/docs file is not a leak. A value with a known provider
            // prefix (npm_, dop_v1_, shpat_, xox*, ...) is the exception: it is judged by its format below, so a
            // test, example or docs file never hides it.
            if (isStandInValue(secretValue) || (pattern.name === 'Database URL with Credentials' && isLocalDevDbUrl(secretValue))) { ignoredTestValues++; continue }
            // A prefixed value skips this gate: its format judges it below, so a look-alike is listed at LOW, not dropped.
            if (pattern.name === 'High-Entropy Secret String' && nameBasedKind === null && !looksRandomToken(secretValue)) { ignoredTestValues++; continue }
            if (role !== null && nameBasedKind === null && !(pattern.name === 'Database URL with Credentials' && !isLocalDevDbUrl(secretValue))) {
              // A provider key written backwards is still a leaked key: judged by its format read forwards, it is not skipped.
              // The name-based capture stops at 64 characters, so read the whole quoted value (a long key is 80+).
              reversedVerdict = reversedKeyVerdict(literalAfter(line, lineMatch) || secretValue)
              if (reversedVerdict === null) { roleSkips.add(`${role}\0${relativePath}\0${i}\0${secretValue}`); continue }
            }
          }
          // Only a keyword-style match (`name = value`) may look past its captured slice to the full value
          // (a JWT's capture stops at the first dot); never read a LATER value on the line for a bare-token match.
          const isAssignMatch = lineMatch.match.includes('=') || lineMatch.match.includes(':')
          if (isPublicKeyValue((isAssignMatch ? literalAfter(line, lineMatch) : '') || secretValue)) continue
          const firebasePublic = secretValue.startsWith('AIza') && isFirebaseWebConfigKey(lines, i, content)
          // A Firebase web config apiKey is a public identifier: counted and noted, never a finding (B-07/B-36).
          if (firebasePublic) { publicIdentifiers.add(`${relativePath}:${i}`); continue }
          // Provider-prefixed key: its format decides (core/key-validators.ts). A look-alike (wrong checksum,
          // impossible characters, a documentation key, a stand-in word) is shown at LOW and never stops, in any
          // path. A key whose format is proven stops in any path, whatever words sit inside it.
          // A name-based match whose value carries a provider prefix (`apiKey = 'sk_live_...'`) is judged by the same format
          // rule, on the whole quoted value; a random value stays 'plausible' and stops, a look-alike is listed at LOW.
          let verdict: KeyVerdict | null = reversedVerdict
          if (pattern.kindOf !== undefined) verdict = judgeKey(pattern.kindOf(secretValue), secretValue)
          else if (nameBasedKind !== null) {
            const whole = literalAfter(line, lineMatch)
            verdict = judgeKey(nameBasedKind, whole.startsWith(secretValue) ? whole : secretValue)
          }
          if (inComment && verdict === 'invalid') { ignoredTestValues++; continue } // a look-alike in a comment is only counted
          const fake = verdict === null ? looksFakeKey(secretPart(secretValue)) : verdict === 'invalid'
          // Stand-ins that are listed and never stop (no provider format to prove them): a sample database URL (default password on a
          // service host, a docs placeholder, a test fixture) and, in an env template, a random-looking value after a generic secret
          // name (the High-Entropy pattern only: a provider-specific pattern such as the AWS secret key keeps stopping there).
          const standIn = verdict === null && pattern.nameBased === true && (
            pattern.name === DB_URL_PATTERN_NAME ? isSampleDbUrl(secretValue, role, relativePath)
              : pattern.name === HIGH_ENTROPY_PATTERN_NAME && isEnvTemplatePath(relativePath)
          )
          const secretFinding: Finding = {
            id: pattern.id,
            title: pattern.name,
            severity: pattern.severity,
            category: 'secrets',
            file: relativePath,
            line: i + 1,
            evidence: maskSecret(pattern.name, secretValue),
            confidence: fake ? 'LOW' : pattern.confidence,
            explanation: pattern.explanation,
            recommendation: pattern.recommendation,
            // A name-based stand-in (LOW confidence) in a test, example, docs or env-template file is shown but never
            // blocks. A provider-prefixed look-alike never blocks anywhere; a key whose format is PROVEN (checksum, key
            // parse) or merely PLAUSIBLE (not a stand-in) blocks in every folder, test, example, docs and demo included
            // (a folder never hides a real-format key; only a look-alike there is non-blocking).
            blocking: policy.block.includes(pattern.id) && !standIn && (
              verdict === null ? !(fake && (role !== null || isEnvTemplatePath(relativePath)))
                : verdict === 'valid' || verdict === 'plausible'
            ),
          }
          stampFindingIdentity(secretFinding, secretValue)
          if (!secretDedupe.fold(findings, i, secretStart(lineMatch, secretValue), secretValue, secretFinding, evidenceRank(verdict))) {
            findings.push(secretFinding)
          }
        }
      }
    }

    // An env template (.example, .sample, .template) with a random-looking value on a password-named variable: a copied
    // template is often a real password. Warn (never stops): the file is meant to be committed, so only the value is judged.
    if (isEnvTemplatePath(relativePath)) {
      const tplLines = content.split('\n')
      for (let i = 0; i < tplLines.length; i++) {
        const [a] = envAssignments(tplLines[i])
        if (!a || !(STRONG_SECRET_NAME_RE.test(a.key) || PW_NAME_RE.test(a.key)) || PUBLIC_PREFIX_KEY_RE.test(a.key)) continue
        if (!looksRandomPassword(a.value) || isHarmlessEnvValue(a.key, a.value)) continue
        if (findings.some((x) => x.file === relativePath && x.line === i + 1)) continue
        const tplFinding: Finding = {
          id: 'hardcoded_secret',
          title: 'Password-like value in an env template',
          severity: 'medium',
          category: 'secrets',
          file: relativePath,
          line: i + 1,
          evidence: `${a.key}=${maskSecret('env_template_password', a.value)}`,
          confidence: 'LOW',
          explanation: 'A password-named variable in an env template holds a random-looking value. A template is committed and copied, so a real password here is exposed to everyone who can read the repository.',
          recommendation: 'Put a placeholder such as change-me in the template and keep the real password in an untracked env file or a secrets manager. If this value is real, rotate it.',
          blocking: false,
        }
        stampFindingIdentity(tplFinding, a.value)
        findings.push(tplFinding)
      }
    }

    // A tracked .env that holds only public or placeholder values is not an exposed-secrets file:
    // drop the file-level finding unless the file has a real secret (a secret-named key with a real
    // value, a credential URL) or another finding of its own.
    if (envFindingIdx >= 0 && !envFileHasSecret(content) && !findings.slice(envFindingIdx + 1).some((f) => f.file === relativePath)) {
      findings.splice(envFindingIdx, 1)
    } else if (envFindingIdx >= 0 && envFileOnlyPlaceholders(content)) {
      // Committed, but every value is a placeholder (`changethis`, localhost, an example email): listed, not a stop.
      findings[envFindingIdx].blocking = false
    }
  }
  settleReadingCounts()

  const skippedByPathRole = { test: 0, example: 0, docs: 0 }
  for (const k of roleSkips) skippedByPathRole[k.slice(0, k.indexOf('\0')) as keyof typeof skippedByPathRole]++
  return { findings, ignoredTestValues, publicIdentifiers: publicIdentifiers.size, skippedByPathRole }
}

// ---------------------------------------------------------------------------
// Export as CheckModule
// ---------------------------------------------------------------------------

export const secretsCheck: CheckModule = {
  id: 'secrets',
  name: 'Secrets & Environment Leaks',
  run: checkSecrets,
}
