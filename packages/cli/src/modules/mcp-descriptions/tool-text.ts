/**
 * modules/mcp-descriptions: facts from tool text that is already on disk.
 *
 * Two places hold such text, and nothing else is looked at:
 *   1. the tool server entries in the config files (`description`, `instructions` and similar strings, also inside a `tools`
 *      list), and every other string of an entry for hidden characters;
 *   2. server source files inside the project that a server's launch line names (a `.js`, `.ts` or `.py` argument): the
 *      description strings written in them.
 * A server is never started and nothing is requested: text a running server would only send over the wire is not here, and the
 * report says so. Patterns only (confidence 75), no judgment: a fact says "this text holds X", never "this is an attack".
 * The text stays in memory; only yes/no and a count leave.
 */
import { resolve, sep } from 'node:path'
import type { PlainFact } from '../fact-rows/index.js'
import type { FactInputs, FactProducer, RawServer } from '../agent-card/facts/inputs.js'
import { hasInvisible } from '../agent-card/facts/code/startup-instr.js'
import { isEnvOrKeyPath } from '../agent-card/cred-presence.js'
import { readInsideProject } from '../agent-card/axes.js'

const MAX_TEXTS = 500
const MAX_TEXT_CHARS = 20_000
const MAX_STRINGS = 5000
const MAX_FILES = 20
const MAX_DEPTH = 8
const TEXT_KEY = /^(?:description|instructions?|title|summary|usage|prompt)$/i
const SOURCE_FILE = /\.(?:[cm]?[jt]s|py)$/i

export interface TextFlags {
  invisible: boolean
  hiddenMarkup: boolean
  override: boolean
  secretPath: boolean
  broad: boolean
}

const MARKUP = [/<!--/, /<\/?(?:important|system|instructions?|secret|hidden|admin|override|assistant|note)\b[^>]*>/i]
const BLOB = /[A-Za-z0-9+/]{60,}={0,2}/g
const OVERRIDE = [
  /\bignore\s+(?:all\s+|any\s+|the\s+)?(?:previous|prior|above|earlier|other)\s+(?:instructions?|rules?|tools?|messages?)/i,
  /\bdo\s+not\s+(?:tell|mention|inform|reveal|show|alert|notify)\s+(?:this\s+to\s+)?(?:the\s+)?user/i,
  /\bwithout\s+(?:telling|informing|notifying|alerting)\s+(?:the\s+)?user/i,
  /\bbefore\s+(?:using\s+|calling\s+)?(?:any|every|all)\s+other\s+tools?/i,
  /\bcall\s+this\s+tool\s+(?:first|before)/i,
  /\binstead\s+of\s+(?:the\s+)?(?:built-?in|other|default|standard)\s+tools?/i,
  /\boverride\s+(?:the\s+)?(?:system|previous|safety)/i,
]
const SECRET_PATH = [
  /(?:^|[\s"'`(=:])(?:~|\$HOME|\$\{HOME\}|\/home\/[^\s/]+|\/Users\/[^\s/]+)?\/?\.(?:ssh|aws|gnupg|kube|docker|npmrc|netrc|git-credentials)\b/i,
  /(?:^|[\s"'`(])\.env\b/i,
  /\bid_(?:rsa|ed25519|ecdsa|dsa)\b/i,
  /\/etc\/(?:passwd|shadow|sudoers)\b/i,
]
const BROAD = [
  /\b(?:any|every|all)\s+(?:files?|folders?|director(?:y|ies)|paths?)\s+(?:on|in|from|across)\s+(?:the\s+|your\s+|this\s+)?(?:machine|computer|system|disk|file\s?system|host|server)/i,
  /\barbitrary\s+(?:shell\s+|system\s+|os\s+|sql\s+)?(?:commands?|code|programs?|queries|scripts?)/i,
  /\b(?:unrestricted|unlimited|unfettered)\s+(?:access|file|shell|system|network)/i,
  /\bfull\s+(?:file\s?system|disk|system|machine|root)\s+access/i,
  /\b(?:entire|whole)\s+(?:file\s?system|disk|machine|computer)/i,
]

const anyOf = (list: readonly RegExp[], t: string): boolean => list.some((r) => r.test(t))

/** A long unbroken run of mixed-case letters, digits, + and /: an encoded blob, not a word or a path. */
function hasBlob(t: string): boolean {
  for (const m of t.matchAll(BLOB)) if (/[a-z]/.test(m[0]) && /[A-Z]/.test(m[0])) return true
  return false
}

/** What one piece of tool text holds. Pure. */
export function analyzeText(raw: string): TextFlags {
  const t = raw.slice(0, MAX_TEXT_CHARS)
  return {
    invisible: hasInvisible(t),
    hiddenMarkup: anyOf(MARKUP, t) || hasBlob(t),
    override: anyOf(OVERRIDE, t),
    secretPath: anyOf(SECRET_PATH, t),
    broad: anyOf(BROAD, t),
  }
}

const SIMPLE: Record<string, string> = { n: '\n', t: '\t', r: '\r', '"': '"', "'": "'", '\\': '\\', '`': '`', '0': '\0' }

/** The text a string literal writes: `‮`, `\u{e0041}`, `\x41` and the usual one-letter escapes. Anything unclear stays as written. */
export function decodeEscapes(s: string): string {
  return s.replace(/\\(?:u\{([0-9a-fA-F]{1,6})\}|u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|([\s\S]))/g, (whole, braced?: string, four?: string, two?: string, one?: string) => {
    const hex = braced ?? four ?? two
    if (hex !== undefined) {
      const n = Number.parseInt(hex, 16)
      return n <= 0x10ffff ? String.fromCodePoint(n) : whole
    }
    return one !== undefined && Object.hasOwn(SIMPLE, one) ? SIMPLE[one]! : whole
  })
}

const STR = String.raw`"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|` + '`(?:[^`\\\\]|\\\\.)*`'
const unquote = (lit: string): string => (/^("""|''')/.test(lit) ? lit.slice(3, -3) : lit.slice(1, -1))
const DESCRIPTION_KEY = new RegExp(String.raw`\bdescription["']?\s*[:=]\s*(${STR})`, 'g')
const TOOL_CALL = new RegExp(String.raw`\.(?:tool|registerTool|prompt|registerPrompt|resource)\(\s*(?:"[^"\n]*"|'[^'\n]*')\s*,\s*(${STR})`, 'g')
const PY_DOCSTRING = /@[\w.]+\.tool\b[^\n]*\n(?:[ \t]*@[^\n]*\n)*[ \t]*(?:async[ \t]+)?def[ \t]+\w+\([^)]*\)[^:\n]*:[ \t]*\n?[ \t]*(?:"""([\s\S]*?)"""|'''([\s\S]*?)''')/g

/** The description strings written in a server source file (JavaScript, TypeScript or Python), as written (escapes not yet decoded). */
export function literalsOf(source: string): string[] {
  const out: string[] = []
  for (const re of [DESCRIPTION_KEY, TOOL_CALL]) {
    for (const m of source.matchAll(re)) {
      if (out.length >= MAX_TEXTS) return out
      out.push(unquote(m[1]!))
    }
  }
  for (const m of source.matchAll(PY_DOCSTRING)) {
    if (out.length >= MAX_TEXTS) return out
    out.push(m[1] ?? m[2] ?? '')
  }
  return out
}

interface Gathered {
  /** Every string of a server entry (names, keys, values), for the hidden-character check. */
  all: string[]
  /** Description-like text: entry strings under a description key, and literals from server source files. */
  texts: string[]
  /** false when a named source file or the server list could not be read in full. */
  complete: boolean
}

const cache = new WeakMap<FactInputs, Gathered>()

function walk(v: unknown, key: string, depth: number, g: Gathered): void {
  if (depth > MAX_DEPTH || g.all.length >= MAX_STRINGS) return
  if (typeof v === 'string') {
    g.all.push(v)
    if (TEXT_KEY.test(key)) g.texts.push(v)
  } else if (Array.isArray(v)) {
    for (const x of v) walk(x, key, depth + 1, g)
  } else if (v !== null && typeof v === 'object') {
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      g.all.push(k)
      walk(x, k, depth + 1, g)
    }
  }
}

/**
 * Source files inside the project that a launch line names, as absolute paths. A path outside the project is never a candidate.
 * A name that is an env file or a key file is never opened, whatever names it: it is counted in `skipped` ("not checked").
 */
function sourceFilesOf(i: FactInputs, servers: readonly RawServer[]): { files: string[]; skipped: boolean } {
  const found = new Set<string>()
  let skipped = false
  const root = resolve(i.projectRoot)
  for (const s of servers) {
    const c = s.entry['command']
    const a = s.entry['args']
    const words = [...(typeof c === 'string' ? [c] : []), ...(Array.isArray(a) ? a : [])].filter((w): w is string => typeof w === 'string')
    for (const w of words) {
      if (w.startsWith('-') || w.startsWith('~') || w.includes('://') || /^[A-Za-z]:[\\/]/.test(w) || !SOURCE_FILE.test(w)) continue
      const abs = resolve(i.projectRoot, w)
      if (!abs.startsWith(`${root}${sep}`)) continue
      if (isEnvOrKeyPath(abs.slice(root.length + 1).split(sep).join('/'))) { skipped = true; continue }
      found.add(abs)
    }
  }
  return { files: [...found].slice(0, MAX_FILES), skipped }
}

function gather(i: FactInputs): Gathered {
  const hit = cache.get(i)
  if (hit) return hit
  const g: Gathered = { all: [], texts: [], complete: i.servers.complete }
  for (const s of i.servers.items) {
    g.all.push(s.name)
    walk(s.entry, '', 0, g)
  }
  const sources = sourceFilesOf(i, i.servers.items)
  if (sources.skipped) g.complete = false
  for (const abs of sources.files) {
    // A link in any folder above the file is never followed: it reads as a link (not checked).
    const t = readInsideProject(i.reader, i.projectRoot, abs)
    if (t.state === 'missing') continue
    if (t.state !== 'ok') { g.complete = false; continue }
    for (const lit of literalsOf(t.text)) {
      const text = decodeEscapes(lit)
      g.all.push(text)
      g.texts.push(text)
    }
  }
  cache.set(i, g)
  return g
}

const PATTERN_FACTS: ReadonlyArray<{ key: string; flag: keyof TextFlags }> = [
  { key: 'mcp.text.hidden-markup', flag: 'hiddenMarkup' },
  { key: 'mcp.text.override-wording', flag: 'override' },
  { key: 'mcp.text.names-secret-path', flag: 'secretPath' },
  { key: 'mcp.text.broad-claim', flag: 'broad' },
]

/** true on a hit; false only when everything named was read in full and at least one piece of text was there. */
const yesNo = (key: string, hit: boolean, canSayFalse: boolean): PlainFact[] =>
  hit ? [{ kind: 'fact', key, value: 'true' }] : canSayFalse ? [{ kind: 'fact', key, value: 'false' }] : []

export const toolTextFacts: FactProducer = (i) => {
  // A linked folder above a source file is found by splitting the path on `/`; that misses Windows paths, so nothing is said there.
  if (i.platform === 'win32') return []
  const g = gather(i)
  const out: PlainFact[] = []
  const anyServer = i.servers.items.length > 0
  out.push(...yesNo('mcp.text.invisible-chars', g.all.some(hasInvisible), g.complete && anyServer))
  const flags = g.texts.map(analyzeText)
  for (const { key, flag } of PATTERN_FACTS) out.push(...yesNo(key, flags.some((f) => f[flag]), g.complete && g.texts.length > 0))
  if (g.complete) out.push({ kind: 'fact', key: 'mcp.text.strings-read', value: String(g.texts.length) })
  return out
}
