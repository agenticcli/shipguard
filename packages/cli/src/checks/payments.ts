// Free-tier checks. The rule source of truth is migrating to a hosted rule registry.
import type { CheckModule, FileInfo, Finding, Policy } from '@agenticcli/shared'
import { posix } from 'node:path'
import { compileDetectorRegex } from '../core/re2-detector-engine.js'

// ---------------------------------------------------------------------------
// Path classifiers
// ---------------------------------------------------------------------------

/** True for routes that are likely Stripe webhook handlers. */
function isStripeWebhookRoute(relativePath: string, content: string): boolean {
  const p = relativePath.toLowerCase()
  // Must be in an API route directory
  if (!p.includes('api/') && !p.includes('api\\')) return false
  // A razorpay-path file gets the Razorpay checks only when its CONTENT shows Razorpay and no Stripe.
  // Decided by content, not path, so a Stripe flaw in a file under a razorpay path is never hidden
  // (a file that mentions neither still gets the Stripe checks, as before).
  if (p.includes('razorpay') && RE_RAZORPAY_WORD.test(content) && !RE_STRIPE_WORD.test(content)) return false
  if (isNonHandlerFile(p)) return false
  // A path that says "webhook" is judged as a webhook. A path that only says "stripe" (a checkout or portal
  // route) is a webhook only when its content handles Stripe events.
  return p.includes('webhook') || (p.includes('stripe') && RE_HANDLES_STRIPE_EVENTS.test(content))
}

/**
 * Data, module and type files carry no request handler: a DTO, a Nest module, an entity, a declaration file.
 * Judging them by their folder name only produced "no signature check" on files that cannot receive a request.
 */
function isNonHandlerFile(lowerPath: string): boolean {
  return RE_NON_HANDLER_FILE.test(lowerPath)
}

/** True for routes that are likely Razorpay webhook handlers. */
function isRazorpayWebhookRoute(relativePath: string, content: string): boolean {
  const p = relativePath.toLowerCase()
  if (!p.includes('api/') && !p.includes('api\\')) return false
  if (!p.includes('razorpay') || isNonHandlerFile(p)) return false
  // Same content rule as the Stripe side: a razorpay-path file that uses Stripe and never Razorpay is a Stripe file.
  return RE_RAZORPAY_WORD.test(content) || !RE_STRIPE_WORD.test(content)
}

/** True for payment-related API routes (checkout, billing, subscription, payment). */
function isPaymentRoute(relativePath: string): boolean {
  const p = relativePath.toLowerCase()
  if (!p.includes('api/') && !p.includes('api\\')) return false
  if (isNonHandlerFile(p)) return false
  return (
    p.includes('checkout') ||
    p.includes('billing') ||
    p.includes('subscription') ||
    p.includes('payment')
  )
}

/**
 * True when a file starts with a `'use client'` directive: only comments, blank lines and other directives
 * (`'use strict'`) may come before it. Plain string work, no regular expression.
 */
function hasUseClientDirective(content: string): boolean {
  let inBlockComment = false
  for (const raw of content.split('\n')) {
    let line = raw.trim()
    for (;;) {
      if (inBlockComment) {
        const end = line.indexOf('*/')
        if (end < 0) { line = ''; break }
        inBlockComment = false
        line = line.slice(end + 2).trim()
      }
      if (!line.startsWith('/*')) break
      inBlockComment = true
      line = line.slice(2)
    }
    if (line === '' || line.startsWith('//')) continue
    if (line.startsWith("'use client'") || line.startsWith('"use client"')) return true
    if (!(line.startsWith("'") || line.startsWith('"'))) return false // code before any directive
  }
  return false
}

/**
 * Where a file runs, for the "secret key in a client file" check: 'client' = pages/ or components/ (client by path) or an
 * app/ file with a `'use client'` directive; 'server' = an app/ file without the directive (a server component);
 * null = not under those folders, or an API route (app/api/, pages/api/).
 */
function clientSideKind(relativePath: string, content: string): 'client' | 'server' | null {
  // eslint-disable-next-line no-restricted-syntax
  const p = relativePath.toLowerCase().replace(/\\/g, '/') // path normalizer — not content-scanning
  // Exclude API routes — they are server-side
  if (p.startsWith('app/api/') || p.startsWith('pages/api/')) return null
  if (p.startsWith('app/')) return hasUseClientDirective(content) ? 'client' : 'server'
  return p.startsWith('pages/') || p.startsWith('components/') ? 'client' : null
}

// Bounds for the text scans below, so a huge generated file costs a fixed amount of work.
const MAX_BRACKET_HITS = 2000
const MAX_BRACKET_SPAN = 2000

const isIdentCode = (c: number): boolean => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36
const isSpace = (c: string | undefined): boolean => c === ' ' || c === '\t' || c === '\n' || c === '\r'

/** Index of the bracket that closes the one opened at `open` (`(`, `[` or `{`); -1 if none within MAX_BRACKET_SPAN characters. */
function matchingClose(content: string, open: number): number {
  let depth = 0
  const end = Math.min(content.length, open + MAX_BRACKET_SPAN)
  for (let i = open; i < end; i++) {
    const c = content[i]
    if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') { depth--; if (depth === 0) return i }
  }
  return -1
}

/** True when `ident` occurs in `text` as a whole identifier. */
function hasIdent(text: string, ident: string): boolean {
  for (let at = text.indexOf(ident); at >= 0; at = text.indexOf(ident, at + ident.length)) {
    const before = at > 0 ? text.charCodeAt(at - 1) : 32
    const after = at + ident.length < text.length ? text.charCodeAt(at + ident.length) : 32
    if (!isIdentCode(before) && !isIdentCode(after)) return true
  }
  return false
}

/** The secret itself (`name` anywhere) or one of the identifiers that hold it. */
function holdsSecret(text: string, name: string, holders: string[]): boolean {
  return text.includes(name) || holders.some((h) => hasIdent(text, h))
}

/** The identifier written just before `end` (skipping spaces), with the index where it starts; null if none. */
function identBefore(content: string, end: number): { ident: string; start: number } | null {
  let i = end
  while (i > 0 && isSpace(content[i - 1])) i--
  const stop = i
  while (i > 0 && isIdentCode(content.charCodeAt(i - 1))) i--
  return stop > i ? { ident: content.slice(i, stop), start: i } : null
}

/** True when the text between `{` and `}` is an object literal body (`k: v`, `...x`, `a, b`), not a JSX expression. */
function looksLikeObjectBody(inner: string): boolean {
  const t = inner.trim()
  if (t.startsWith('...')) return true
  let i = 0
  if (t[0] === "'" || t[0] === '"') {
    const close = t.indexOf(t[0], 1)
    if (close < 0) return false
    i = close + 1
  } else {
    while (i < t.length && isIdentCode(t.charCodeAt(i))) i++
  }
  if (i === 0) return false
  while (isSpace(t[i])) i++
  return t[i] === ':' || t[i] === ','
}

/** Each `=` followed by `{` (spaces allowed) that is not a variable declaration: [identifier, index of `{`]. */
function braceAssignments(content: string, wantDeclarations: boolean): Array<{ ident: string; open: number }> {
  const out: Array<{ ident: string; open: number }> = []
  let hits = 0
  for (let eq = content.indexOf('='); eq >= 0 && hits < MAX_BRACKET_HITS; eq = content.indexOf('=', eq + 1)) {
    let j = eq + 1
    while (isSpace(content[j])) j++
    if (content[j] !== '{' || content[eq + 1] === '=' || content[eq + 1] === '>') continue
    const id = identBefore(content, eq)
    if (id === null) continue
    hits++
    const word = identBefore(content, id.start)
    const isDeclaration = word !== null && (word.ident === 'const' || word.ident === 'let' || word.ident === 'var')
    if (isDeclaration === wantDeclarations) out.push({ ident: id.ident, open: j })
  }
  return out
}

/** The env read of `name` as written in code: `process.env.NAME` or `process.env['NAME']`. */
function envReads(name: string): string[] {
  return [`process.env.${name}`, `process.env['${name}']`, `process.env["${name}"]`]
}

/**
 * Identifiers that hold the secret, one hop: `const k = process.env.NAME!` (nothing but the read after `=`), and an object
 * literal that holds the secret or one of those (`const props = { k: process.env.NAME }`).
 */
function secretHolders(content: string, name: string): string[] {
  const holders: string[] = []
  const reads = envReads(name)
  for (const read of reads) {
    for (let at = content.indexOf(read); at >= 0 && holders.length < 50; at = content.indexOf(read, at + read.length)) {
      const lineStart = content.lastIndexOf('\n', at) + 1
      const before = content.slice(lineStart, at).trimEnd()
      if (!before.endsWith('=') || before.endsWith('==')) continue
      let lineEnd = content.indexOf('\n', at)
      if (lineEnd < 0) lineEnd = content.length
      if (content.slice(at + read.length, lineEnd).includes('(')) continue // a call on the value: not the bare secret
      let id = identBefore(content, lineStart + before.length - 1)
      if (id === null) continue
      let colon = id.start
      while (colon > 0 && isSpace(content[colon - 1])) colon--
      if (content[colon - 1] === ':') id = identBefore(content, colon - 1) // `const k: string = ...`
      if (id === null) continue
      const word = identBefore(content, id.start)
      if (word !== null && (word.ident === 'const' || word.ident === 'let' || word.ident === 'var')) holders.push(id.ident)
    }
  }
  for (const { ident, open } of braceAssignments(content, true)) {
    const close = matchingClose(content, open)
    if (close > 0 && holdsSecret(content.slice(open, close), name, holders)) holders.push(ident)
  }
  return holders
}

/** True when the secret is the value of a JSX prop: `prop={ ... }` or `prop = { ... }` with the secret or a holder inside. */
function secretAsJsxProp(content: string, name: string, holders: string[]): boolean {
  for (const { open } of braceAssignments(content, false)) {
    const close = matchingClose(content, open)
    if (close < 0) continue
    const inner = content.slice(open + 1, close)
    if (!looksLikeObjectBody(inner) && holdsSecret(inner, name, holders)) return true
  }
  return false
}

/** True when a JSX child is exactly the secret read or a holder: `<pre>{process.env.NAME}</pre>`, `{k}`; or a spread `{...holder}`. */
function secretAsChildOrSpread(content: string, name: string, holders: string[]): boolean {
  const reads = envReads(name)
  let hits = 0
  for (let at = content.indexOf('{'); at >= 0 && hits < MAX_BRACKET_HITS; at = content.indexOf('{', at + 1)) {
    const prev = at > 0 ? content[at - 1] : ' '
    if (prev === '=' || prev === '$' || prev === '{') continue
    const close = content.indexOf('}', at)
    if (close < 0) continue
    hits++
    let inner = content.slice(at + 1, close).trim()
    if (inner.length > 200) continue
    if (inner.startsWith('...')) { if (holders.includes(inner.slice(3).trim())) return true; continue }
    if (inner.endsWith('!')) inner = inner.slice(0, -1).trim()
    if (reads.includes(inner)) return true
    if (holders.includes(inner)) {
      const word = identBefore(content, at)
      const afterClose = content.slice(close + 1).trimStart()
      const declared = word !== null && ['const', 'let', 'var', 'return', 'export'].includes(word.ident)
      if (!declared && !afterClose.startsWith('=') && !'(,:['.includes(content.slice(0, at).trimEnd().slice(-1))) return true
    }
  }
  return false
}

/** True when the secret or a holder sits inside the brackets that open at the first `(` or `{` after each place `marker` occurs. */
function secretInsideCall(content: string, marker: string, name: string, holders: string[]): boolean {
  let hits = 0
  for (let at = content.indexOf(marker); at >= 0 && hits < MAX_BRACKET_HITS; at = content.indexOf(marker, at + marker.length)) {
    hits++
    let open = -1
    for (let i = at + marker.length; i < Math.min(content.length, at + marker.length + 40); i++) {
      if (content[i] === '(' || content[i] === '{') { open = i; break }
    }
    const close = open < 0 ? -1 : matchingClose(content, open)
    if (close > 0 && holdsSecret(content.slice(open, close), name, holders)) return true
  }
  return false
}

/**
 * For a server component (an app/ file without `'use client'`): how the secret clearly reaches the browser, or null when the
 * file only names or reads it on the server. Clear leaks: the secret (or an identifier that holds it) as a JSX prop, a JSX
 * child or a props spread, a `NEXT_PUBLIC_` variable with SECRET in its name, or the secret inside dangerouslySetInnerHTML or
 * JSON.stringify. Text scans, not a parser; each is bounded (MAX_BRACKET_HITS, MAX_BRACKET_SPAN).
 */
function serverComponentLeak(content: string, name: string): string | null {
  if (content.includes('NEXT_PUBLIC_') && RE_PUBLIC_SECRET_NAME.test(content)) return 'read through a NEXT_PUBLIC_ variable'
  const holders = secretHolders(content, name)
  if (secretAsJsxProp(content, name, holders)) return 'passed as a prop to a component'
  if (secretAsChildOrSpread(content, name, holders)) return 'written into the page'
  if (secretInsideCall(content, 'dangerouslySetInnerHTML', name, holders) || secretInsideCall(content, 'JSON.stringify', name, holders)) return 'written into the page'
  return null
}

// ---------------------------------------------------------------------------
// Compiled re2js patterns (content-scanning only; path classifiers stay native)
// ---------------------------------------------------------------------------

// Lines 59–60 in inventory: /stripe\.webhooks\.constructEvent/i (both lowercase and
// uppercase-S form are collapsed into one case-insensitive pattern — semantically
// identical under the 'i' flag, confirmed by differential).
// Accepted signature verifiers, on ANY receiver (`stripe.`, `stripeClient.`, `this.stripe.`): Stripe's
// `webhooks.constructEvent(Async)`, the Python SDK's `Webhook.construct_event`, svix's `new Webhook(..).verify(..)`
// and a hand-written HMAC check: a constant-time compare counts ONLY together with an HMAC computed in the same text
// (a bare `timingSafeEqual(token, secret)` compares a bearer token, it does not verify a payload signature).
const RE_STRIPE_CONSTRUCT_EVENT = compileDetectorRegex('webhooks\\.constructEvent|construct_event', 'i')
const RE_CONSTANT_TIME_COMPARE = compileDetectorRegex('timingSafeEqual|compare_digest', 'i')
const RE_HMAC_COMPUTE = compileDetectorRegex('createHmac|hmac\\.new|hmac\\.digest|hash_hmac|subtle\\.(?:sign|verify)', 'i')
const RE_SVIX_NEW_WEBHOOK = compileDetectorRegex('new\\s+Webhook\\s*\\(')
const RE_SVIX_VERIFY = compileDetectorRegex('\\.verify\\s*\\(')

// Files that cannot receive a request: DTOs, Nest modules, entities, type and declaration files.
const RE_NON_HANDLER_FILE = compileDetectorRegex('\\.(?:dto|module|entity|types?|d)\\.[a-z]+$')

// A file "handles Stripe events" when it reads the event type, switches on a Stripe event name, builds an event
// from a raw body, or reads the signature header. Used only for paths that say "stripe" without "webhook".
const RE_HANDLES_STRIPE_EVENTS = compileDetectorRegex(
  "event\\.type|event\\[['\"]type['\"]\\]|case\\s+['\"](?:checkout|payment_intent|invoice|customer|charge)\\.|constructEvent|construct_event|stripe[-_]signature|rawBody|raw_body|express\\.raw|bodyParser\\.raw",
  'i',
)

// One-hop import follow: `import ... from './x'`, `export { POST } from "@/lib/x"`, `require('./x')`.
const RE_LOCAL_IMPORT = compileDetectorRegex("(?:from|require\\s*\\(|import\\s*\\()\\s*['\"]((?:\\.{1,2}\\/|@\\/|~\\/)[^'\"]+)['\"]")
const RE_REEXPORT = compileDetectorRegex("export\\s*(?:\\{[^}]*\\}|\\*(?:\\s+as\\s+\\w+)?)\\s*from\\s*['\"]")

// Provider names in file content (decide whether a razorpay-path file also gets Stripe checks)
const RE_STRIPE_WORD = compileDetectorRegex('stripe', 'i')
const RE_RAZORPAY_WORD = compileDetectorRegex('razorpay', 'i')

// Line 65: /stripe-signature/i
const RE_STRIPE_SIGNATURE = compileDetectorRegex('(?:stripe|svix)[-_]signature', 'i')

// Line 70: /validateWebhookSignature/i
const RE_RAZORPAY_VALIDATE = compileDetectorRegex('validateWebhookSignature', 'i')

// Lines 80–83: four idempotency signals
const RE_IDEMPOTENCY_WORD    = compileDetectorRegex('idempoten(?:cy|t)', 'i') // (cy|t) is RE2-safe
const RE_EVENT_ID            = compileDetectorRegex('event\\.id|event_id|eventId|evt_|webhook_events|idempotency-key|already\\s+(?:processed|handled|received)', 'i')
// An upsert / ON CONFLICT / findOneAndUpdate is duplicate-delivery handling only when it is about the EVENT (an upsert of an order or a user is not).
const RE_DEDUPE_WRITE        = compileDetectorRegex('upsert|on\\s+conflict|findOneAndUpdate', 'i')
const RE_EVENT_REF           = compileDetectorRegex('event\\.id|event_id|eventId|\\bevt_|webhook_?events?|processed_?events?', 'i')
const RE_PROCESSED_EVENTS    = compileDetectorRegex('processedEvents', 'i')
const RE_ALREADY_PROCESSED   = compileDetectorRegex('alreadyProcessed', 'i')

// Lines 91×2: /\btry\b/ and /\bcatch\b/ — word boundaries are RE2-safe
const RE_TRY   = compileDetectorRegex('\\btry\\b')
const RE_CATCH = compileDetectorRegex('\\b(?:catch|except|rescue)\\b')
// Error handling done by a wrapper or a promise handler rather than a try block.
const RE_ERROR_WRAPPER = compileDetectorRegex('with\\w*(?:Handler|Errors?)\\s*\\(|asyncHandler|catchAsync|@UseFilters|@ExceptionHandler|errorHandler|handleErrors', 'i')
// `.catch(` counts only when its handler does something: `.catch(() => {})`, `.catch(function () {})` and `.catch(e => null)` swallow the error.
const RE_CATCH_CALL = compileDetectorRegex('\\.catch\\s*\\(')
const RE_CATCH_NOOP = compileDetectorRegex('\\.catch\\s*\\(\\s*(?:(?:async\\s*)?(?:\\(\\s*\\w*\\s*\\)|\\w+)\\s*=>\\s*(?:\\{\\s*\\}|null|undefined|void\\s+0|\\(\\s*\\))|function\\s*\\w*\\s*\\(\\s*\\w*\\s*\\)\\s*\\{\\s*\\}|noop)\\s*\\)')

// Lines 199–200: client-side secret-key exposure
const RE_STRIPE_SECRET_KEY   = compileDetectorRegex('STRIPE_SECRET_KEY', 'i')
const RE_RAZORPAY_KEY_SECRET = compileDetectorRegex('RAZORPAY_KEY_SECRET', 'i')
// A NEXT_PUBLIC_ variable with SECRET in its name: Next.js puts it in the browser bundle.
const RE_PUBLIC_SECRET_NAME = compileDetectorRegex('NEXT_PUBLIC_[A-Z0-9_]*SECRET')

// ---------------------------------------------------------------------------
// Content analyzers
// ---------------------------------------------------------------------------

/** Returns true when the file contains stripe.webhooks.constructEvent (any casing). */
function hasStripeConstructEvent(content: string): boolean {
  return (
    RE_STRIPE_CONSTRUCT_EVENT.test(content) ||
    (RE_CONSTANT_TIME_COMPARE.test(content) && RE_HMAC_COMPUTE.test(content)) ||
    (RE_SVIX_NEW_WEBHOOK.test(content) && RE_SVIX_VERIFY.test(content))
  )
}

/** Returns true when the file reads the stripe-signature header. */
function hasStripeSignatureHeader(content: string): boolean {
  return RE_STRIPE_SIGNATURE.test(content)
}

/** Returns true when the file contains Razorpay's validateWebhookSignature. */
function hasRazorpayValidateWebhook(content: string): boolean {
  return RE_RAZORPAY_VALIDATE.test(content)
}

/**
 * Returns true when the file appears to have idempotency handling.
 * We look for common patterns: idempotency key tracking, event id recording,
 * or explicit duplicate/already-processed guards.
 */
function hasIdempotencyHandling(content: string): boolean {
  return (
    RE_IDEMPOTENCY_WORD.test(content) ||
    RE_EVENT_ID.test(content) ||
    (RE_DEDUPE_WRITE.test(content) && RE_EVENT_REF.test(content)) ||
    RE_PROCESSED_EVENTS.test(content) ||
    RE_ALREADY_PROCESSED.test(content)
  )
}

/**
 * Returns true when the file has both try and catch blocks (basic error handling).
 */
function hasErrorHandling(content: string): boolean {
  return (RE_TRY.test(content) && RE_CATCH.test(content)) || RE_ERROR_WRAPPER.test(content) || hasUsefulCatchCall(content)
}

/** True when the text has a `.catch(handler)` call whose handler is not an empty one. */
function hasUsefulCatchCall(content: string): boolean {
  const all = [...RE_CATCH_CALL.matchAll(content)].length
  return all > 0 && all > [...RE_CATCH_NOOP.matchAll(content)].length
}

// ---------------------------------------------------------------------------
// One-hop import follow (no recursion): a handler that re-exports or calls a shared verifier is guarded.
// ---------------------------------------------------------------------------

const HOP_SUFFIXES = ['', '.ts', '.tsx', '.js', '.mjs', '.jsx', '/index.ts', '/index.tsx', '/index.js']

function resolveHop(spec: string, fromPath: string, byPath: Map<string, FileInfo>): FileInfo | undefined {
  // eslint-disable-next-line no-restricted-syntax
  const from = fromPath.replace(/\\/g, '/') // path normalizer, not content scanning
  const bases: string[] = []
  if (spec.startsWith('./') || spec.startsWith('../')) bases.push(posix.normalize(posix.join(posix.dirname(from), spec)))
  else { const rest = spec.slice(2); bases.push(rest, `src/${rest}`) } // '@/x' or '~/x'
  for (const base of bases) for (const suf of HOP_SUFFIXES) { const f = byPath.get(base + suf); if (f) return f }
  return undefined
}

/** The files this file imports from its own project (one hop), and whether a local re-export could not be followed. */
function oneHop(file: FileInfo, byPath: Map<string, FileInfo>): { hops: FileInfo[]; unseenReexport: boolean } {
  const hops: FileInfo[] = []
  let unseen = false
  const reexports = RE_REEXPORT.test(file.content)
  let resolvedAny = false
  for (const m of RE_LOCAL_IMPORT.matchAll(file.content)) {
    const target = resolveHop(m.groups[0] ?? '', file.relativePath, byPath)
    if (target && target.relativePath !== file.relativePath) { hops.push(target); resolvedAny = true }
  }
  if (reexports && !resolvedAny) unseen = true
  return { hops, unseenReexport: unseen }
}

// ---------------------------------------------------------------------------
// Finding builders
// ---------------------------------------------------------------------------

function isBlocking(id: string, policy: Policy): boolean {
  return policy.block.includes(id)
}

// ---------------------------------------------------------------------------
// CheckModule implementation
// ---------------------------------------------------------------------------

export const payments: CheckModule = {
  id: 'payments',
  name: 'Payment & Webhook Security',

  run(files: FileInfo[], policy: Policy): Finding[] {
    const findings: Finding[] = []
    const byPath = new Map<string, FileInfo>(files.map((f) => [f.relativePath, f]))

    for (const file of files) {
      const { relativePath, content } = file

      // ------------------------------------------------------------------
      // 1. Stripe webhook route missing constructEvent signature verification
      // ------------------------------------------------------------------
      if (isStripeWebhookRoute(relativePath, content)) {
        // The verifier may live in a helper this file imports or re-exports (one hop). A re-export whose target
        // is not in the scan (`--changed` lists only changed files) cannot be judged: it is shown as a LOW,
        // non-blocking "could not check" finding, never silently passed as verified.
        const hop = oneHop(file, byPath)
        const seen = [content, ...hop.hops.map((h) => h.content)].join('\n')
        const noConstructEvent = !hasStripeConstructEvent(seen)
        const noSignatureHeader = !hasStripeSignatureHeader(seen)
        if ((noConstructEvent || noSignatureHeader) && hop.unseenReexport) {
          const id = 'payment_webhook_without_signature_check'
          findings.push({
            id,
            title: 'Stripe webhook re-exports a handler that was not part of this scan',
            severity: 'medium',
            category: 'payments',
            file: relativePath,
            evidence: 'No signature verification in this file, and the file it re-exports was not scanned (a --changed scan lists only changed files)',
            confidence: 'LOW',
            explanation:
              'This route only re-exports its handler from another file, and that file was not part of this scan, so ' +
              'ShipGuard could not check that the handler verifies the Stripe signature. This is a "not checked", not a ' +
              'confirmed flaw.',
            recommendation: 'Run `shipguard scan` (without --changed) to check the handler it re-exports.',
            blocking: false,
          })
        }
        // One unsigned webhook is ONE flaw: report it once, whichever of the two signals is missing.
        if ((noConstructEvent || noSignatureHeader) && !hop.unseenReexport) {
          const id = 'payment_webhook_without_signature_check'
          findings.push({
            id,
            title: noConstructEvent
              ? 'Stripe webhook missing signature verification'
              : 'Stripe webhook does not read stripe-signature header',
            severity: 'critical',
            category: 'payments',
            file: relativePath,
            evidence: noConstructEvent && noSignatureHeader
              ? 'No call to stripe.webhooks.constructEvent() and no reference to the stripe-signature header found'
              : noConstructEvent
                ? 'No call to stripe.webhooks.constructEvent() found'
                : 'No reference to stripe-signature header found',
            confidence: 'MEDIUM',
            explanation: noConstructEvent
              ? 'Without calling stripe.webhooks.constructEvent(), the webhook endpoint cannot verify that ' +
                'requests originate from Stripe. Attackers can send forged events to trigger payment logic ' +
                '(e.g., fake payment_intent.succeeded) without making a real payment.' +
                (noSignatureHeader
                  ? ' The stripe-signature header, which carries the proof, is not read either.'
                  : '')
              : 'The Stripe-Signature header carries the HMAC timestamp+hash that proves the request ' +
                'originated from Stripe. Without reading it, signature verification is impossible.',
            recommendation:
              'Verify every incoming webhook with stripe.webhooks.constructEvent(rawBody, sig, webhookSecret). ' +
              'Pass the raw request body, not a parsed JSON object, to prevent HMAC mismatch. ' +
              'Read the header with request.headers.get("stripe-signature") (Next.js) or ' +
              'req.headers["stripe-signature"] (Express) first.',
            blocking: isBlocking(id, policy),
          })
        }
      }

      // ------------------------------------------------------------------
      // 3. Razorpay webhook route missing validateWebhookSignature
      // ------------------------------------------------------------------
      if (isRazorpayWebhookRoute(relativePath, content)) {
        if (!hasRazorpayValidateWebhook(content)) {
          const id = 'payment_webhook_without_signature_check'
          findings.push({
            id,
            title: 'Razorpay webhook missing signature verification',
            severity: 'critical',
            category: 'payments',
            file: relativePath,
            evidence: 'No call to validateWebhookSignature() found',
            confidence: 'MEDIUM',
            explanation:
              'Without validateWebhookSignature(), the webhook endpoint cannot verify that ' +
              'requests originate from Razorpay. An attacker can send forged payment confirmation ' +
              'events without completing an actual payment.',
            recommendation:
              'Use Razorpay.validateWebhookSignature(rawBody, signature, webhookSecret) ' +
              'where signature is taken from the x-razorpay-signature header. ' +
              'Always pass the raw (unparsed) body.',
            blocking: isBlocking(id, policy),
          })
        }
      }

      // ------------------------------------------------------------------
      // 4. STRIPE_SECRET_KEY or RAZORPAY_KEY_SECRET in client-side files
      // ------------------------------------------------------------------
      const clientKind = clientSideKind(relativePath, content)
      if (clientKind !== null) {
        const stripeSecretInFile = RE_STRIPE_SECRET_KEY.test(content)
        const razorpaySecretInFile = RE_RAZORPAY_KEY_SECRET.test(content)
        // A server component only names the key: listed at LOW, never a stop, unless the secret clearly reaches the browser.
        const stripeLeak = clientKind === 'server' ? serverComponentLeak(content, 'STRIPE_SECRET_KEY') : null
        const razorpayLeak = clientKind === 'server' ? serverComponentLeak(content, 'RAZORPAY_KEY_SECRET') : null

        if (stripeSecretInFile) {
          const id = 'exposed_env'
          findings.push({
            id,
            title: clientKind === 'client' || stripeLeak !== null ? 'STRIPE_SECRET_KEY referenced in client-side file' : 'STRIPE_SECRET_KEY named in a server component',
            severity: clientKind === 'client' || stripeLeak !== null ? 'critical' : 'medium',
            category: 'payments',
            file: relativePath,
            evidence: clientKind === 'client' ? 'Reference to STRIPE_SECRET_KEY found in a client-bundle file'
              : stripeLeak !== null ? `STRIPE_SECRET_KEY ${stripeLeak} in a file under app/`
              : "STRIPE_SECRET_KEY named in an app/ file without a 'use client' directive (a server component); listed only",
            confidence: clientKind === 'client' || stripeLeak !== null ? 'MEDIUM' : 'LOW',
            explanation:
              'STRIPE_SECRET_KEY is a server-only secret. If it is bundled into client-side code ' +
              'it will be exposed in the browser, allowing anyone to make API calls on your behalf — ' +
              'creating charges, accessing customer data, or issuing refunds.',
            recommendation:
              'Move Stripe secret key usage exclusively to API routes (app/api/ or pages/api/). ' +
              'Use NEXT_PUBLIC_ prefix only for the Stripe publishable key.',
            blocking: (clientKind === 'client' || stripeLeak !== null) && isBlocking(id, policy),
          })
        }

        if (razorpaySecretInFile) {
          const id = 'exposed_env'
          findings.push({
            id,
            title: clientKind === 'client' || razorpayLeak !== null ? 'RAZORPAY_KEY_SECRET referenced in client-side file' : 'RAZORPAY_KEY_SECRET named in a server component',
            severity: clientKind === 'client' || razorpayLeak !== null ? 'critical' : 'medium',
            category: 'payments',
            file: relativePath,
            evidence: clientKind === 'client' ? 'Reference to RAZORPAY_KEY_SECRET found in a client-bundle file'
              : razorpayLeak !== null ? `RAZORPAY_KEY_SECRET ${razorpayLeak} in a file under app/`
              : "RAZORPAY_KEY_SECRET named in an app/ file without a 'use client' directive (a server component); listed only",
            confidence: clientKind === 'client' || razorpayLeak !== null ? 'MEDIUM' : 'LOW',
            explanation:
              'RAZORPAY_KEY_SECRET is a server-only secret. Exposure in client-side code allows ' +
              'attackers to forge payment signatures and verify payments without completing them.',
            recommendation:
              'Use RAZORPAY_KEY_SECRET only in server-side API routes. ' +
              'For the client, only use the Razorpay key_id (public).',
            blocking: (clientKind === 'client' || razorpayLeak !== null) && isBlocking(id, policy),
          })
        }
      }

      // ------------------------------------------------------------------
      // 5. Webhook routes without idempotency handling
      //    Applies to both Stripe and Razorpay webhook files.
      // ------------------------------------------------------------------
      if (isStripeWebhookRoute(relativePath, content) || isRazorpayWebhookRoute(relativePath, content)) {
        if (!hasIdempotencyHandling(content)) {
          const id = 'missing_idempotency'
          findings.push({
            id,
            title: 'No idempotency (duplicate-delivery) check found in webhook handler',
            // Robustness, not a security hole: a duplicate delivery repeats an action, it does not open access.
            severity: 'low',
            category: 'payments',
            file: relativePath,
            evidence: 'No idempotency key, event.id check, or duplicate-detection logic found in this file',
            confidence: 'LOW',
            explanation:
              'Payment providers can send the same webhook event more than once (for example after a ' +
              'timeout). This file has no sign of a check for events it has already handled, so a repeat ' +
              'could run the same action twice, such as a second order fulfilment or refund. If you handle ' +
              'repeats elsewhere (a shared helper or the database), this finding can be ignored.',
            recommendation:
              'Store each processed event.id before acting on the event. If the ID is already stored, ' +
              'return 200 right away without running the action again.',
            blocking: isBlocking(id, policy),
          })
        }
      }

      // ------------------------------------------------------------------
      // 6. Payment-related routes without basic error handling
      // ------------------------------------------------------------------
      if (isPaymentRoute(relativePath)) {
        if (!hasErrorHandling(content)) {
          const id = 'missing_error_handling'
          findings.push({
            id,
            title: 'Payment route lacks error handling',
            severity: 'low',
            category: 'payments',
            file: relativePath,
            evidence: 'No try/catch block found in payment-related route',
            confidence: 'LOW',
            explanation:
              'Unhandled exceptions in payment routes can leak stack traces to the client, cause ' +
              'silent failures in payment processing, and make debugging production incidents harder.',
            recommendation:
              'Wrap payment logic in try/catch. Return a structured error response (e.g., 500 with ' +
              'a generic message) and log the full error server-side.',
            blocking: isBlocking(id, policy),
          })
        }
      }
    }

    return findings
  },
}

export default payments
