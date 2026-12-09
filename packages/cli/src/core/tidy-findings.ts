// Two small clean-ups applied to the fully assembled findings, after dedupe and collapse:
//
//  1. Every finding that names a file also names a line. The hand-written checks report whole-file
//     facts ("webhook has no signature check", ".env is tracked") with no line; a tool that jumps
//     to `file:line` or reads `line` as a number then gets nothing. The nearest honest line is the
//     handler for webhook findings (first match) and line 1 for everything else.
//  2. A documented test value (a `sk_test_` key, `EXAMPLE`, `dummy`) is skipped and counted
//     (dropTestValueFindings). Another obvious stand-in (repeated characters, an alphabet run) keeps
//     its finding but drops to LOW confidence (lowerFakeKeyConfidence). Never touches a real-looking one.
//
// This runs AFTER collapse-findings on purpose: collapse refuses to merge line-less findings, and
// giving legacy findings a line earlier would change which same-id findings it folds together.

import type { FileInfo, Finding } from '@agenticcli/shared'
import { compileDetectorRegex } from './re2-detector-engine.js'
import { isTestValue, judgeProviderKey, looksFakeKey } from '../checks/secrets.js'
import { classifyPathRole, isEnvTemplatePath } from './path-role.js'
import { isBuiltinProven } from './legacy-corpus-map.js'
import { isVirtualPath } from '../modules/virtual-path.js'

// The handler itself: Next.js route export or default export. Preferred over `.post(` calls, which
// also match any earlier outgoing request (`axios.post(`).
const HANDLER_DECL_RE = compileDetectorRegex(
  '\\bexport\\s+(?:async\\s+)?function\\s+POST\\b|\\bexport\\s+const\\s+POST\\b|\\bexport\\s+default\\s+(?:async\\s+)?function\\b',
)
// Express/Fastify-style `.post(` registration, used only when no handler declaration exists.
const HANDLER_CALL_RE = compileDetectorRegex('\\.post\\s*\\(')

/** Findings whose natural home is the request handler rather than the top of the file. */
const HANDLER_ANCHORED = new Set([
  'payment_webhook_without_signature_check',
  'missing_idempotency',
  'missing_error_handling',
])

function firstHandlerLine(content: string): number | undefined {
  const lines = content.split('\n')
  for (const re of [HANDLER_DECL_RE, HANDLER_CALL_RE]) {
    for (let i = 0; i < lines.length; i++) {
      if (re.test(lines[i])) return i + 1
    }
  }
  return undefined
}

/** Give every file finding a line. Mutates the findings in place; returns how many were filled. */
export function fillMissingLines(findings: Finding[], files: FileInfo[]): number {
  const byPath = new Map<string, FileInfo>()
  for (const f of files) if (!byPath.has(f.relativePath)) byPath.set(f.relativePath, f)
  let filled = 0
  for (const f of findings) {
    if (f.line !== undefined && f.line !== null) continue
    if (!f.file) continue
    const file = byPath.get(f.file)
    const anchored = HANDLER_ANCHORED.has(f.id) && file ? firstHandlerLine(file.content) : undefined
    f.line = anchored ?? 1
    filled++
  }
  return filled
}

/**
 * Remove secrets findings whose matched text is a documented test or placeholder value (a
 * `sk_test_` key, `AKIAIOSFODNN7EXAMPLE`, repeated characters...). They are not findings: the
 * return value is how many were skipped, for `coverage.ignoredTestValues`, so the skip is auditable.
 * Mutates `findings` in place. Must run BEFORE evidence redaction (it reads the matched text).
 * A random-looking value is never matched here, so a real secret is never dropped.
 * Legacy check findings carry masked evidence (no column); the secrets check skips those itself
 * (`checkSecretsWithStats`) where the raw value is still in hand.
 */
export function dropTestValueFindings(findings: Finding[]): number {
  let dropped = 0
  for (let i = findings.length - 1; i >= 0; i--) {
    const f = findings[i]
    const isSecret = f.category === 'secrets' || f.id.includes('.secrets.')
    if (!isSecret || f.column === undefined || !f.evidence) continue
    const value = f.evidence.trim().replace(/^['"`]+|['"`]+$/g, '')
    // Only a bare token can be judged; a whole matched line (`KEY=value`) is not a key.
    if (/\s/.test(value) || !isTestValue(value)) continue
    findings.splice(i, 1)
    dropped++
  }
  return dropped
}

/**
 * Lower confidence to LOW on secrets findings whose matched text looks like a stand-in value (a
 * keyboard or alphabet run, repeated characters). Never removes a finding. Must run AFTER
 * dropTestValueFindings and BEFORE evidence redaction (it reads the matched text).
 */
export function lowerFakeKeyConfidence(findings: Finding[]): number {
  let lowered = 0
  for (const f of findings) {
    const isSecret = f.category === 'secrets' || f.id.includes('.secrets.')
    if (!isSecret || f.column === undefined || f.confidence === 'LOW' || !f.evidence) continue
    const value = f.evidence.trim().replace(/^['"`]+|['"`]+$/g, '')
    if (/\s/.test(value) || !looksFakeKey(value)) continue
    f.confidence = 'LOW'
    // A stand-in-looking key in a test, example, docs or env-template file is shown, not blocked on.
    // A virtual path (`@pkg/docs/...`) carries a name chosen by a package or an MCP server: its segments never demote.
    if (f.file && !isVirtualPath(f.file) && (classifyPathRole(f.file) !== null || isEnvTemplatePath(f.file))) f.blocking = false
    lowered++
  }
  return lowered
}

/** A finding of a corpus key rule (`<stack>.secrets.<name>`), as opposed to the built-in `hardcoded_secret`. */
export function isCorpusKeyFinding(f: Finding): boolean {
  return f.category === 'secrets' && f.id.includes('.secrets.')
}

/**
 * A corpus key rule matches by shape, and its upper length bound can cut a longer real key short (the GitHub
 * fine-grained rule stops at 80 characters, the key has 82). The value to judge is the whole token on the line:
 * the matched text plus any token characters that follow it. null when the line cannot be read back: not judged. Pure.
 */
function wholeTokenAt(f: Finding, value: string, byPath: Map<string, FileInfo>): string | null {
  const line = byPath.get(f.file)?.content.split('\n')[(f.line ?? 0) - 1]
  if (line === undefined || f.column === undefined) return null
  const start = line.indexOf(value, Math.max(0, f.column - 1))
  if (start < 0) return null
  let end = start + value.length
  while (end < line.length && TOKEN_CHAR_RE.test(line[end])) end++
  return line.slice(start, end)
}
const TOKEN_CHAR_RE = compileDetectorRegex('[A-Za-z0-9_-]')
// One glued word at the end of a token (`-prod`, `_x`, `-example`): a separator and letters only.
const GLUED_WORD_RE = /[-_][A-Za-z]+$/

/**
 * A real-format provider key stops a push whatever the bundle's action for its rule is (0.14.0 bundle: warn): the format
 * check is the proof. A suppressed finding (an ignore comment, a policy ignore) is left alone.
 */
function promoteRealKey(f: Finding): void {
  if (f.suppressed !== true) f.blocking = true
}

/**
 * A corpus key rule matches by shape. The key check judges the same value by its real format (checksum, impossible
 * characters, documentation key, stand-in words); a corpus hit on a value it calls a look-alike gets the same verdict:
 * LOW confidence, never a stop. Three things are never demoted: a real-format key (valid or plausible), a key the
 * built-in check already proved (isBuiltinProven: the twin blocked and was not a look-alike), and a value that is not
 * the whole token (the rule's length bound may have clipped it: the whole token on the line is judged instead, and
 * a line that cannot be read back leaves the finding as it is). A value with no known provider prefix, or a match that
 * is more than the bare key, is not judged. A finding is lowered only when the matched value AND the whole token are both
 * look-alikes: characters glued onto a real key (`-prod`, `-example`) never demote it. A real-format key (matched value, value
 * without a glued word, or whole token) is made blocking even when the bundle's action for the rule is warn (promoteRealKey). `files` = the scanned files the findings point into.
 * Returns how many findings were lowered. Must run BEFORE evidence redaction (it reads the matched text). Mutates in place.
 */
export function judgeCorpusKeyFindings(findings: Finding[], files: FileInfo[]): number {
  const byPath = new Map<string, FileInfo>()
  for (const f of files) if (!byPath.has(f.relativePath)) byPath.set(f.relativePath, f)
  let lowered = 0
  for (const f of findings) {
    if (!isCorpusKeyFinding(f) || f.column === undefined || !f.evidence || (f.confidence === 'LOW' && !f.blocking)) continue
    if (isBuiltinProven(f)) continue
    const value = f.evidence.trim().replace(/^['"`]+|['"`]+$/g, '')
    if (/\s/.test(value)) continue
    // Both must be look-alikes: a real key with characters glued on (`-x`, `-prod`, `-example`) has an invalid
    // whole token but a plausible matched value, and stays a stop. A clipped real key is invalid as matched but
    // not as a whole token, and also stays a stop. A rule whose pattern takes dashes (Slack) matches the glued word
    // itself, so the matched value is also judged without one trailing glued word: a real key stays a stop.
    const asMatched = judgeProviderKey(value)
    if (asMatched === 'valid' || asMatched === 'plausible') { promoteRealKey(f); continue }
    if (asMatched !== 'invalid') continue
    const core = judgeProviderKey(value.replace(GLUED_WORD_RE, ''))
    if (core === 'valid' || core === 'plausible') { promoteRealKey(f); continue }
    const whole = wholeTokenAt(f, value, byPath)
    const wholeVerdict = whole === null ? null : judgeProviderKey(whole)
    if (wholeVerdict === 'valid' || wholeVerdict === 'plausible') { promoteRealKey(f); continue }
    if (wholeVerdict !== 'invalid') continue
    f.confidence = 'LOW'
    f.blocking = false
    lowered++
  }
  return lowered
}

// The two injection rules that fired on almost every scan (decision v21-loud) mostly hit test code:
// tests build shell commands and call new Function on purpose, and nothing in a test file ships.
const LOUD_INJECTION_RULES = new Set(['generic.injection.child-process-exec', 'generic.injection.eval-user-input'])
const TEST_PATH_RE = compileDetectorRegex(
  '(?:^|/)(?:tests?|__tests__|__mocks__|__fixtures__|fixtures|e2e|specs?|cypress)/|\\.(?:test|spec)\\.[cm]?[jt]sx?$',
)

/**
 * Remove findings of the two loud injection rules (`child-process-exec`, `eval-user-input`) that sit
 * in a test file or test folder. Only those two rules, only test paths: every other rule still
 * reports in tests (a real secret in a test file is still a secret). Returns how many were removed.
 * Mutates `findings` in place.
 */
export function dropTestPathInjectionNoise(findings: Finding[]): number {
  let dropped = 0
  for (let i = findings.length - 1; i >= 0; i--) {
    const f = findings[i]
    if (!LOUD_INJECTION_RULES.has(f.id) || !TEST_PATH_RE.test(f.file)) continue
    findings.splice(i, 1)
    dropped++
  }
  return dropped
}

/**
 * The dotenv check sees a file on disk, not git. Say "tracked in git" only when git tracks the file
 * (`tracked` holds the files git tracks, or is null when the folder is not a git repo). Otherwise the finding is worded
 * as what is true. Severity, blocking and confidence are never touched. Returns how many findings were reworded.
 */
export function wordEnvFindingsByGit(findings: Finding[], tracked: Set<string> | null): number {
  let n = 0
  for (const f of findings) {
    if (f.id !== 'exposed_env' || f.title !== '.env file tracked in git') continue
    if (tracked?.has(f.file)) continue
    f.title = tracked === null
      ? '.env file present in the project (may be committed)'
      : '.env file present in the project (not tracked by git yet)'
    f.explanation =
      'A .env file is in the project. These files often contain secrets such as API keys, database credentials, and tokens that should never be committed.'
    f.recommendation =
      'Add .env (and its variants like .env.local, .env.production) to .gitignore before you commit it.'
    n++
  }
  return n
}
