/**
 * key-validators.ts: OFFLINE format checks for keys that are blocking evidence.
 *
 * A validator answers one question about a key-shaped value: could a provider have issued it?
 *   'valid'     structure proves it (a checksum that adds up, a private key that parses). A stand-in word or a
 *               test folder can never override this: the proof is in the value.
 *   'plausible' the shape fits and nothing says otherwise (no checksum exists for this provider).
 *   'invalid'   provably not a real key of that provider (wrong checksum, impossible characters, a public
 *               documentation key, a private key header with no key behind it). A "look-alike".
 *
 * Contract: pure string and number work. No network, no file, no clock, no native RegExp. A validator never
 * says 'valid' without proof and only says 'invalid' with proof, so it can only cost a missed stop when the
 * provider facts below are wrong; each rule names where it comes from. "Real-format", never "live": nothing
 * here asks a provider whether a key still works.
 */

export type KeyVerdict = 'valid' | 'plausible' | 'invalid'

/** Which format rule applies to a value. */
export type KeyKind =
  | 'github-token'        // ghp_ gho_ ghu_ ghs_ ghr_ + 30 random + 6 checksum characters
  | 'github-fine-grained' // github_pat_ + 22 + _ + 59
  | 'aws-access-key-id'   // AKIA or ASIA + 16 base32 characters
  | 'stripe-secret'       // sk_live_ / rk_live_ + at least 24 letters and digits
  | 'azure-storage-key'   // 86 base64 characters + ==
  | 'twilio-api-key'      // SK + 32 lowercase hex characters
  | 'random-token'        // other provider prefixes with no checksum: judged on the random part only

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Shannon entropy in bits per character. */
export function shannonEntropy(v: string): number {
  const counts = new Map<string, number>()
  for (const c of v) counts.set(c, (counts.get(c) ?? 0) + 1)
  let h = 0
  const n = [...v].length
  for (const k of counts.values()) { const p = k / n; h -= p * Math.log2(p) }
  return h
}

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'

function isAlnum(c: string): boolean {
  const code = c.charCodeAt(0)
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
}

function allAlnum(s: string): boolean {
  for (const c of s) if (!isAlnum(c)) return false
  return true
}

// CRC-32 (IEEE 802.3, the one in zlib), table built once. `zlib.crc32` is not in every Node 20.
const CRC_TABLE: Uint32Array = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

function crc32(text: string): number {
  let c = 0xffffffff
  for (let i = 0; i < text.length; i++) c = CRC_TABLE[(c ^ text.charCodeAt(i)) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/** Base62 (digits, upper, lower), left-padded with '0'. */
function base62(n: number, pad: number): string {
  let out = ''
  let v = n
  while (v > 0) { out = BASE62[v % 62] + out; v = Math.floor(v / 62) }
  return out.padStart(pad, '0')
}

/** A random-looking body: enough different characters and enough spread. Real keys sit far above this. */
function looksRandom(body: string): boolean {
  if (body.length < 8) return false
  return new Set(body).size >= Math.min(8, Math.ceil(body.length / 3)) && shannonEntropy(body) >= 2.5
}

const isUpperCode = (c: number): boolean => c >= 65 && c <= 90
const isLowerCode = (c: number): boolean => c >= 97 && c <= 122

/** True when `seg` is one word: all lower-case letters (4 or more) or a Capitalised word (an upper-case letter, then 2 or more lower-case). */
function isWordSegment(seg: string): boolean {
  const first = seg.charCodeAt(0)
  const start = isUpperCode(first) ? 1 : 0
  if (seg.length - start < (start === 1 ? 2 : 4)) return false
  for (let i = start; i < seg.length; i++) if (!isLowerCode(seg.charCodeAt(i))) return false
  return true
}

/** True when every character is a lowercase hex digit. */
function isHexBody(body: string): boolean {
  for (let i = 0; i < body.length; i++) {
    const c = body.charCodeAt(i)
    if (!((c >= 48 && c <= 57) || (c >= 97 && c <= 102))) return false
  }
  return body.length > 0
}

// Prefixes a provider always fills with random characters. Anything after them that reads as words is a stand-in.
const RANDOM_ISSUED_PREFIXES = [
  'sk-proj-', 'sk-svcacct-', 'sk-admin-', 'sk-ant-', 'sk_live_', 'rk_live_', 'whsec_', 'sb_secret_', 'github_pat_',
  'AIza', 'hf_', 'npm_', 'glpat-', 'shpat_', 'dop_v1_', 'pypi-', 'xoxb-', 'xoxp-', 'xoxa-', 'xoxr-', 'xoxs-', 'xoxo-',
]

/**
 * True when a key-shaped value reads as typed by a person, not drawn at random. It looks at the part after the provider
 * prefix. Any one signal is enough:
 *  - a walk: 40% or more of the steps between neighbouring characters are one up or down in the character table
 *    (`ABCDEFGHIJKLMNOPQRSTUVWXYZ012345`), on a body of 20 or more characters (a random 32-character key sits near 3%).
 *    A body of hex digits only has fewer characters to choose from, so a random one sits near 11%: it needs 60%;
 *  - a run of the same character 8 or more times (zero padding);
 *  - three or more whole words between `_`, `-` or `.` that make up 60% or more of the body
 *    (`deliberately-wrong-secret-scenario-13`). Not used after the bare `sk-` prefix: some proxies take a master key a
 *    person chose (a name made of words after the prefix), so words there prove nothing.
 * A random base62 key meets these about once in 100,000 or less. It is a judge for a value that already passed the format
 * check as `plausible`; a checksum-valid key is never run through it. Pure; no regular expression.
 */
export function looksHumanChosen(value: string): boolean {
  let prefix = RANDOM_ISSUED_PREFIXES.find((p) => value.startsWith(p)) ?? ''
  let wordsCount = true
  if (prefix === '' && value.startsWith('sk-')) { prefix = 'sk-'; wordsCount = false }
  const body = value.slice(prefix.length)
  const n = body.length
  if (n >= 20) {
    let steps = 0
    for (let i = 1; i < n; i++) if (Math.abs(body.charCodeAt(i) - body.charCodeAt(i - 1)) === 1) steps++
    if (steps >= (isHexBody(body) ? 0.6 : 0.4) * (n - 1)) return true
  }
  let run = 1
  for (let i = 1; i < n; i++) {
    run = body[i] === body[i - 1] ? run + 1 : 1
    if (run >= 8) return true
  }
  if (!wordsCount) return false
  let words = 0
  let wordChars = 0
  let seg = ''
  for (let i = 0; i <= n; i++) {
    const c = i < n ? body[i] : '_'
    if (c === '_' || c === '-' || c === '.') {
      if (seg !== '' && isWordSegment(seg)) { words++; wordChars += seg.length }
      seg = ''
    } else seg += c
  }
  return words >= 3 && wordChars >= 0.6 * n
}

// ---------------------------------------------------------------------------
// Per-provider rules
// ---------------------------------------------------------------------------

// GitHub documents the format: a prefix, 30 random characters, then a 6-character checksum that is the
// CRC32 of those 30 characters in base62 padded with zeros ("Behind GitHub's new authentication token
// formats", github.blog). Checked against published revoked tokens in the test file.
/** `ghp_` (personal), `gho_` (OAuth), `ghu_` (user-to-server), `ghs_` (server-to-server), `ghr_` (refresh): one format. */
export function isGithubTokenPrefix(value: string): boolean {
  return value.length > 4 && value.startsWith('gh') && 'pousr'.includes(value[2]) && value[3] === '_'
}
function githubToken(value: string): KeyVerdict {
  if (value.length !== 40 || !isGithubTokenPrefix(value) || !allAlnum(value.slice(4))) return 'invalid'
  const body = value.slice(4, 34)
  return base62(crc32(body), 6) === value.slice(34) ? 'valid' : 'invalid'
}

// Fine-grained tokens: `github_pat_` + 22 characters + `_` + 59 characters (93 in all). No public checksum.
function githubFineGrained(value: string): KeyVerdict {
  const body = value.startsWith('github_pat_') ? value.slice(11) : ''
  if (body.length !== 82 || body[22] !== '_') return 'invalid'
  if (!allAlnum(body.slice(0, 22)) || !allAlnum(body.slice(23))) return 'invalid'
  return looksRandom(body.replace('_', '')) ? 'plausible' : 'invalid'
}

// AWS access key IDs are 4 prefix letters and 16 base32 characters: A-Z and 2-7, never 0, 1, 8 or 9.
// The public AWS documentation key is not a key.
const AWS_DOC_KEY_IDS = new Set(['AKIAIOSFODNN7EXAMPLE', 'AKIAI44QH8DHBEXAMPLE'])
function awsAccessKeyId(value: string): KeyVerdict {
  if (value.length !== 20 || !(value.startsWith('AKIA') || value.startsWith('ASIA')) || AWS_DOC_KEY_IDS.has(value)) return 'invalid'
  for (const c of value.slice(4)) {
    const code = c.charCodeAt(0)
    if (!((code >= 65 && code <= 90) || (code >= 50 && code <= 55))) return 'invalid'
  }
  return looksRandom(value.slice(4)) ? 'plausible' : 'invalid'
}

// The Stripe documentation uses one public example key body everywhere; it is not a key.
const STRIPE_DOC_KEY_BODIES = new Set(['4eC39HqLyjWDarjtT1zdp7dc'])
function stripeSecret(value: string): KeyVerdict {
  const body = value.startsWith('sk_live_') || value.startsWith('rk_live_') ? value.slice(8) : ''
  if (body.length < 24 || !allAlnum(body) || STRIPE_DOC_KEY_BODIES.has(body)) return 'invalid'
  return looksRandom(body) ? 'plausible' : 'invalid'
}

// An Azure storage account key is 64 random bytes in base64: 86 characters and `==`. No checksum exists.
function azureStorageKey(value: string): KeyVerdict {
  if (value.length !== 88 || !value.endsWith('==')) return 'invalid'
  const body = value.slice(0, 86)
  for (const c of body) if (!isAlnum(c) && c !== '+' && c !== '/') return 'invalid'
  return looksRandom(body) ? 'plausible' : 'invalid'
}

// A Twilio API key SID is `SK` + 32 lowercase hex characters (34 in all). No checksum exists.
export function isTwilioApiKeyShape(value: string): boolean {
  if (value.length !== 34 || !value.startsWith('SK')) return false
  for (const c of value.slice(2)) {
    const code = c.charCodeAt(0)
    if (!((code >= 48 && code <= 57) || (code >= 97 && code <= 102))) return false
  }
  return true
}
/** True when `body` holds 8 or more characters in a row that count up or down the hex alphabet (0123456789abcdef): a typed stand-in. */
function hasHexSequenceRun(body: string): boolean {
  const HEX = '0123456789abcdef'
  let up = 1
  let down = 1
  for (let i = 1; i < body.length; i++) {
    const d = HEX.indexOf(body[i]) - HEX.indexOf(body[i - 1])
    up = d === 1 ? up + 1 : 1
    down = d === -1 ? down + 1 : 1
    if (up >= 8 || down >= 8) return true
  }
  return false
}
function twilioApiKey(value: string): KeyVerdict {
  if (!isTwilioApiKeyShape(value)) return 'invalid'
  const body = value.slice(2)
  return looksRandom(body) && !hasHexSequenceRun(body) ? 'plausible' : 'invalid'
}

/**
 * The random part of a key with a known provider prefix. ONLY the known prefix is cut off: a `-` or `_` inside
 * the random part is part of the key, never a separator (cutting there would shorten a real key until it looks
 * like a look-alike).
 */
function randomPart(value: string): string {
  for (const prefix of ['sk-proj-', 'sk-ant-', 'sk-', 'sb_secret_', 'AIza', 'whsec_']) {
    if (!value.startsWith(prefix)) continue
    let rest = value.slice(prefix.length)
    if (prefix === 'sk-ant-' && rest.startsWith('api')) {
      let i = 3
      while (i < rest.length && rest.charCodeAt(i) >= 48 && rest.charCodeAt(i) <= 57) i++
      if (i > 3 && rest[i] === '-') rest = rest.slice(i + 1) // `api03-`
    }
    return rest
  }
  return value
}

/**
 * Judge one key-shaped value by its format alone. `value` is the matched key itself (no quotes).
 * Stand-in words, placeholders and path roles are NOT judged here: the caller decides what a 'plausible'
 * value that reads like a stand-in means; a 'valid' value is never overridden.
 */
export function validateKey(kind: KeyKind, value: string): KeyVerdict {
  switch (kind) {
    case 'github-token': return githubToken(value)
    case 'github-fine-grained': return githubFineGrained(value)
    case 'aws-access-key-id': return awsAccessKeyId(value)
    case 'stripe-secret': return stripeSecret(value)
    case 'azure-storage-key': return azureStorageKey(value)
    case 'twilio-api-key': return twilioApiKey(value)
    case 'random-token': return looksRandom(randomPart(value)) ? 'plausible' : 'invalid'
  }
}

// ---------------------------------------------------------------------------
// Private key blocks
// ---------------------------------------------------------------------------

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/='
/** Reach into the text after a header: a key body never needs more than this. 4096-bit RSA is about 3.3 KB. */
const KEY_WINDOW_CHARS = 16 * 1024
const MIN_KEY_BYTES = 40

/** One line of key text without the comment marker, quotes and separators around it. */
function cleanKeyLine(raw: string): string {
  let s = raw.trim()
  for (;;) {
    const before = s
    while (s.length > 0 && '"\'`,;\\'.includes(s[s.length - 1])) s = s.slice(0, -1).trim()
    // A string-join `+` after a quote or space is not base64; a `+` right after a base64 character is.
    if (s === '+' || (s.length > 1 && s.endsWith('+') && ' \t"\'`'.includes(s[s.length - 2]))) s = s.slice(0, -1).trim()
    if (s.startsWith('//') && s.length > 2 && (s[2] === ' ' || s[2] === '\t')) s = s.slice(2).trim()
    while (s.length > 0 && '#*>"\'`'.includes(s[0])) s = s.slice(1).trim()
    if (s === before) return s
  }
}

/**
 * Judge a PEM private key block. `text` starts at the `-----BEGIN ... PRIVATE KEY-----` header.
 * 'valid' = the body decodes to a complete key structure (DER sequence that fits its own length, or an OpenSSH
 * key). 'plausible' = the front of a key whose text just stops (no END marker, only key characters to the end).
 * 'invalid' = a header with nothing behind it, a placeholder body (`...`), a garbled or cut-short body.
 * Handles `\n` written out inside a string and comment markers in front of each line.
 */
export function validatePrivateKeyBlock(text: string): KeyVerdict {
  const open = text.indexOf('-----', 5)
  if (open < 0) return 'invalid'
  const after = text.slice(open + 5, open + 5 + KEY_WINDOW_CHARS)
  const header = text.slice(0, open)
  const endAt = after.indexOf('-----END')
  const hasEnd = endAt >= 0
  const body = (hasEnd ? after.slice(0, endAt) : after).split('\\r').join('\n').split('\\n').join('\n').split('\r').join('\n')
  let b64 = ''
  let cutByJunk = false
  for (const raw of body.split('\n')) {
    const line = cleanKeyLine(raw)
    if (line === '') continue
    if (line.includes(':')) continue // RFC 1421 header lines of old encrypted keys (Proc-Type, DEK-Info)
    let clean = true
    for (const c of line) if (!B64.includes(c)) { clean = false; break }
    if (!clean) {
      if (hasEnd) return 'invalid' // a placeholder or garbled body between the markers
      cutByJunk = true
      break // no END marker: the key ends where the text stops being key
    }
    b64 += line
  }
  if (b64.length < 4) return 'invalid'
  const bytes = Buffer.from(b64, 'base64')
  if (bytes.length < MIN_KEY_BYTES) return 'invalid'
  if (header.includes('OPENSSH')) {
    return bytes.subarray(0, 15).toString('latin1') === 'openssh-key-v1\0' && bytes.length >= 100 ? 'valid' : 'invalid'
  }
  // PKCS#1, PKCS#8, SEC1 and encrypted PKCS#8 are all one DER SEQUENCE: tag 0x30, then its length.
  if (bytes[0] !== 0x30) return 'invalid'
  let total: number
  if (bytes[1] < 0x80) {
    total = 2 + bytes[1]
  } else {
    const n = bytes[1] & 0x7f
    if (n < 1 || n > 4 || bytes.length < 2 + n) return 'invalid'
    let len = 0
    for (let i = 0; i < n; i++) len = len * 256 + bytes[2 + i]
    total = 2 + n + len
  }
  if (bytes.length >= total) return 'valid'
  // Shorter than its own length says. Cut by the end of the text or of a scan chunk (no END marker, nothing but
  // key characters up to there) it may be the front of a real key: plausible. Anything else is a placeholder.
  return !hasEnd && !cutByJunk ? 'plausible' : 'invalid'
}
