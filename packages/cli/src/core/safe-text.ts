/**
 * safe-text.ts: the ONE function every server-provided string passes before it is printed or put in JSON
 *. The server is trusted to word things, never to control the
 * terminal: no escape sequences, no control or invisible characters, no links, bounded length.
 * Colour is added by the CLI around the text, never inside it.
 */

/** Length caps in characters. Display limits only, not plan facts. */
export const TEXT_CAPS = {
  offer: 300,
  usage: 120,
  label: 32,
  limit: 200,
  account: 200,
  updateNotice: 200,
  item: 40,
  /** A rule title (Pro rulebook). */
  title: 300,
  items: 8,
} as const

// ANSI CSI, OSC (BEL or ST terminated), DCS/SOS/PM/APC strings, and any other ESC + one char.
const ESCAPE_SEQUENCES = new RegExp(
  [
    '\\u001b\\[[0-?]*[ -/]*[@-~]', // CSI
    '\\u009b[0-?]*[ -/]*[@-~]', // 8-bit CSI
    '\\u001b\\][^\\u0007\\u001b]*(?:\\u0007|\\u001b\\\\)?', // OSC
    '\\u009d[^\\u0007\\u009c]*(?:\\u0007|\\u009c)?', // 8-bit OSC
    '\\u001b[PX^_][^\\u001b]*(?:\\u001b\\\\)?', // DCS, SOS, PM, APC
    '\\u001b[\\s\\S]?', // any other ESC pair
  ].join('|'),
  'g',
)

// The server never sends a link (links come from the closed slot list). Removed: scheme://..., the opaque schemes
// (mailto:, javascript:, data:, ...), e-mail addresses, www.host names, and bare domains (evil.com, evil.com/x). A bare
// domain needs a well-known top-level name, so "Next.js" and version numbers are not touched.
const TLDS = 'com|net|org|io|dev|app|co|xyz|info|biz|ru|cn|tk|top|ly|me|sh|ai|gg|us|uk|de|fr|cc|link|click|site|online|store|shop|page|pw|ws|to|ink|club|live|tech|work|zip|mov'
const URL_PARTS = [
  '\\b[a-z][a-z0-9+.-]{1,15}:\\/\\/\\S*',
  '\\b(?:mailto|javascript|vbscript|data|file|tel|sms|blob|about):\\S*',
  '(?<![^\\s@])[^\\s@]+@[^\\s@]+\\.[a-z]{2,}\\S*', // starts at the start of a token only (linear on long input)
  '\\bwww\\.\\S+',
]
// The match starts only at the start of a name (not inside one), so long dotted input is scanned once, not once per position.
// A start is refused right after a name character, or after a dot that follows one; so after "_", "..", "-." or a lone leading
// dot a new name still starts a match, and "a_b.evil.com", "a..evil.com" and "-.evil.com" lose their domain.
const BARE_DOMAIN = `(?<![a-z0-9-]|[a-z0-9-]\\.)(?:[a-z0-9-]+\\.)+(?:${TLDS})\\b(?:[/:?#]\\S*)?`
const URLS = new RegExp([...URL_PARTS, BARE_DOMAIN].join('|'), 'gi')
// Same, without the bare-domain rule: for a text whose digest matched the signed release, where `setup.sh` is a file name.
const URLS_KEEP_FILE_NAMES = new RegExp(URL_PARTS.join('|'), 'gi')

/**
 * Returns the cleaned string, or null when the value is not a string or nothing printable is left.
 * `keepFileNames` skips only the bare-domain rule (links with a scheme, mail addresses and www names are still removed).
 * Over the cap it is cut and ends with "..." (the result is never longer than maxLen).
 */
export function safeServerText(value: unknown, maxLen: number, opts: { keepFileNames?: boolean } = {}): string | null {
  if (typeof value !== 'string' || !Number.isInteger(maxLen) || maxLen < 4) return null
  // Bound the work on hostile input before any regex runs; the caps are far below this.
  const bounded = value.length > 8192 ? value.slice(0, 8192) : value
  const cleaned = bounded
    .normalize('NFC')
    .replace(ESCAPE_SEQUENCES, ' ')
    .replace(opts.keepFileNames ? URLS_KEEP_FILE_NAMES : URLS, ' ')
    .replace(UNSAFE_CHARS, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (cleaned === '') return null
  const chars = Array.from(cleaned)
  if (chars.length <= maxLen) return cleaned
  return chars.slice(0, maxLen - 3).join('').trimEnd() + '...'
}

// Characters a reader (or an agent) cannot see or that move the cursor: C0 (incl. newline and ESC), DEL, C1, soft hyphen,
// invisible fillers (combining grapheme joiner, Hangul fillers, interlinear annotation marks), bidi controls, zero-width and invisible-operator characters, line and paragraph separators, tag characters and the
// variation selectors of the supplement (both carry hidden text). Letters of every script, spaces and emoji are not in it.
const HIDDEN_CHARS = new RegExp(
  '[\\u0000-\\u001f\\u007f-\\u009f\\u00ad\\u034f\\u061c\\u115f\\u1160\\u200b-\\u200f\\u2028-\\u202e\\u2060-\\u2064\\u2066-\\u2069\\u3164\\ufeff\\uffa0\\ufff9-\\ufffb\\u{e0000}-\\u{e007f}\\u{e0100}-\\u{e01ef}]',
  'gu',
)
// The text cleaner removes exactly the set the escape step shows: one list, so the two can never drift apart.
const UNSAFE_CHARS = new RegExp(HIDDEN_CHARS.source, 'gu')
const NAMED_ESCAPES: Record<number, string> ={ 0x0a: '\\n', 0x0d: '\\r', 0x09: '\\t' }

/**
 * Text taken from the scanned repo (a file name, the matched evidence), with every hidden character shown as a visible escape
 * (`\n`, `\x1b`, `‮`, `\u{e0041}`): nothing is dropped, so the reader can still find the file or see WHAT was hidden.
 * Everything else, including letters of any script, spaces and emoji, is returned unchanged.
 * `keepLayout` leaves newline and tab as they are (evidence of a multi-line match); use it only where lines are layout.
 */
export function visibleEscapes(text: string, opts: { keepLayout?: boolean } = {}): string {
  return text.replace(HIDDEN_CHARS, (ch) => {
    const code = ch.codePointAt(0) ?? 0
    if (opts.keepLayout && (code === 0x0a || code === 0x09)) return ch
    const named = NAMED_ESCAPES[code]
    if (named) return named
    if (code < 0x100) return `\\x${code.toString(16).padStart(2, '0')}`
    if (code <= 0xffff) return `\\u${code.toString(16).padStart(4, '0')}`
    return `\\u{${code.toString(16)}}`
  })
}

/**
 * A JSON string value (already `JSON.stringify`d) with every hidden character as a JSON-valid `\uXXXX` escape (a surrogate pair
 * above U+FFFF), so the text stays parseable (RFC 8259) and still shows what was hidden. For the machine line.
 */
export function jsonVisibleEscapes(json: string): string {
  return json.replace(HIDDEN_CHARS, (ch) => {
    const code = ch.codePointAt(0) ?? 0
    const u = (n: number): string => `\\u${n.toString(16).padStart(4, '0')}`
    if (code <= 0xffff) return u(code)
    const v = code - 0x10000
    return u(0xd800 + (v >> 10)) + u(0xdc00 + (v & 0x3ff))
  })
}

/**
 * The same, one line at a time: the line breaks of the message itself stay, every hidden character inside a line (ESC, a bare CR,
 * bidi, zero-width, tab) is escaped. For multi-line human text; a single-line channel uses `visibleEscapes` (no raw newline at all).
 */
export function escapeLines(text: string): string {
  return text.split('\n').map((line) => visibleEscapes(line)).join('\n')
}

/** A file name from the scanned repo as it leaves the CLI (screen, JSON, SARIF, reports, gate text): the ONE path cleaner. */
export function cleanPath(file: string): string {
  return visibleEscapes(file)
}

/** A list of short names (stacks, areas): strings only, each capped, at most TEXT_CAPS.items. */
export function safeServerList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const item of value) {
    const text = safeServerText(item, TEXT_CAPS.item)
    if (text !== null) out.push(text)
    if (out.length >= TEXT_CAPS.items) break
  }
  return out
}
