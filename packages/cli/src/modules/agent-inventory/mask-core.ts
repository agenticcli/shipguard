/**
 * agent-inventory/mask-core.ts: the small masking pieces shared by mask.ts and mask-file.ts. Pure.
 * Deny by default: when unsure whether a value is a secret, it is masked.
 */
import { scrubSecretShapes } from '../../core/redact.js'

const SECRET_SUBSTRING = /(token|secret|passw(?:or)?d|api[_-]?key|apikey|auth(?!or)|credential|private[_-]?key|bearer|cookie|session[_-]?(?:id|key|secret))/i
/** Whole words (split on non-alphanumerics and camelCase) that name a secret. Words, not substrings: `path`, `pattern` and `bypass` stay readable. */
const SECRET_WORDS = new Set(['key', 'keys', 'pat', 'pwd', 'pass', 'passphrase', 'jwt', 'signature', 'dsn'])

function keyWords(key: string): string[] {
  return key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[^A-Za-z0-9]+/).filter((w) => w !== '').map((w) => w.toLowerCase())
}

/** A key name that looks like it holds a secret. Used as `SECRET_KEY.test(name)`. */
export const SECRET_KEY = {
  test(key: string): boolean {
    return SECRET_SUBSTRING.test(key) || keyWords(key).some((w) => SECRET_WORDS.has(w))
  },
}
const SECRET_FLAG_SUBSTRING = /^--?[\w-]*(?:token|secret|passw(?:or)?d|api-?key|apikey|auth(?!or)|credential|bearer)[\w-]*$/i
/** A flag (`--token`, `--key`, `--pwd`, `--jwt`) whose value is a secret. Used as `SECRET_FLAG.test(flag)`. */
export const SECRET_FLAG = {
  test(flag: string): boolean {
    const words = keyWords(flag)
    // `--key-file`, `--token-path`: the value names a place, not a secret.
    if (words.length > 1 && PLACE_WORDS.has(words[words.length - 1])) return false
    return SECRET_FLAG_SUBSTRING.test(flag) || (/^--?[\w-]+$/.test(flag) && words.some((w) => SECRET_WORDS.has(w)))
  },
}
const PLACE_WORDS = new Set(['file', 'path', 'dir', 'directory', 'folder', 'name', 'id'])
/** Keys whose value is a bag of environment variables or headers: EVERY value inside is masked, whatever its name. */
export const BAG_KEY = /^(env|headers|http_headers|env_http_headers|environment|env_vars|envs)$/i

/** A URL without user, password, query values or fragment. Not a URL = a fixed placeholder (never the raw text). */
export function sanitizeUrl(raw: string): string {
  try {
    const u = new URL(raw)
    u.username = ''
    u.password = ''
    u.hash = ''
    for (const k of [...u.searchParams.keys()]) u.searchParams.set(k, '***')
    return u.toString()
  } catch {
    return '<unparsable-url>'
  }
}

const URL_IN_TEXT = /[A-Za-z][A-Za-z0-9+.-]{1,20}:\/\/[^\s"'<>`\\)\]]{1,2000}/g

/** Every URL inside a text goes through `sanitizeUrl` (credentials, query values and fragment never survive). */
export function sanitizeUrlsInText(text: string): string {
  return text.includes('://') ? text.replace(URL_IN_TEXT, (u) => sanitizeUrl(u)) : text
}

export function replaceLiteral(text: string, needle: string, to: string): string {
  return needle.length > 3 && text.includes(needle) ? text.split(needle).join(to) : text
}

/** One string value: home path hidden, URLs cleaned, known secret shapes masked. */
export function maskString(s: string, home: string): string {
  return scrubSecretShapes(sanitizeUrlsInText(replaceLiteral(s, home, '~')))
}

const MAX_ARGS = 100
const MAX_STR = 2000
const AUTH_ARG = /(?:proxy-)?authorization\s*:|\bbasic\s|\bbearer\s/i

function entropy(s: string): number {
  const counts = new Map<string, number>()
  for (const c of s) counts.set(c, (counts.get(c) ?? 0) + 1)
  let h = 0
  for (const n of counts.values()) h -= (n / s.length) * Math.log2(n / s.length)
  return h
}

/**
 * A long positional argument that looks like an encoded secret: 24+ characters of base64/hex alphabet, high entropy, and a
 * digit or mixed case. A package name (`mcp-server-sequential-thinking`, `@scope/name@1.2.3`) has a dash-joined lower-case
 * shape or characters outside the alphabet, and stays.
 */
export function looksLikeEncodedSecret(s: string): boolean {
  // `=` only as 0 to 2 padding characters at the end (an `==` version pin has it in the middle).
  if (s.length < 24 || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(s)) return false
  const digit = /[0-9]/.test(s)
  const upper = /[A-Z]/.test(s)
  const lower = /[a-z]/.test(s)
  const mixed = (digit && (upper || lower)) || (upper && lower && !s.includes('-'))
  return mixed && entropy(s) >= 3.5
}

/** `K=V` with a single `=`: `pkg==1.2` (a version pin) is not an assignment. */
const KV_ARG = /^(-{0,2}[A-Za-z_][\w.-]*)=(?!=)/

function secretName(name: string): boolean {
  return name.startsWith('-') ? SECRET_FLAG.test(name) : SECRET_KEY.test(name)
}

/**
 * The entries of an `args` list: the value after a secret-looking flag, and the value of EVERY `K=V` entry, become `***`;
 * a URL entry loses credentials and query values. Anything else is kept (package names, versions, plain flags).
 */
export function maskArgs(args: readonly unknown[], home: string): string[] {
  const out: string[] = []
  let maskNext = false
  for (const a of args.slice(0, MAX_ARGS)) {
    if (typeof a !== 'string') continue
    const s = a.slice(0, MAX_STR)
    if (maskNext) {
      out.push('***')
      maskNext = false
      continue
    }
    // A header or an auth scheme in an argument (`-H "Authorization: Bearer x"`, `Basic dXNlcjpwdw==`): the whole entry goes.
    if (AUTH_ARG.test(s)) {
      out.push('***')
      continue
    }
    // Encoded secret first: a padded base64 value ends in `=`, which must not be read as `K=V`.
    if (s.charAt(0) !== '-' && looksLikeEncodedSecret(s)) {
      out.push('***')
      continue
    }
    // `K=V`: V goes only when K names a secret (or V itself looks like an encoded secret). `pkg==1.2`, `pkg>=1.2`, `pkg@1.2` and
    // `--port=80` stay: the MCP advisory rules match exact `name==version` pins.
    const kv = KV_ARG.exec(s)
    if (kv) {
      const value = s.slice(kv[0].length)
      if (secretName(kv[1]) || looksLikeEncodedSecret(value)) {
        out.push(`${kv[1]}=***`)
        continue
      }
    }
    out.push(maskString(s, home))
    if (SECRET_FLAG.test(s)) maskNext = true
  }
  return out
}
