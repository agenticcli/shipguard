/**
 * agent-inventory/mask-core.ts: the small masking pieces shared by mask.ts and mask-file.ts. Pure.
 * Deny by default: when unsure whether a value is a secret, it is masked.
 */
import { scrubSecretShapes } from '../../core/redact.js'

export const SECRET_KEY = /(token|secret|passw(?:or)?d|api[_-]?key|apikey|auth(?!or)|credential|private[_-]?key|bearer|cookie|session[_-]?(?:id|key|secret))/i
export const SECRET_FLAG = /^--?[\w-]*(?:token|secret|passw(?:or)?d|api-?key|apikey|auth(?!or)|credential|bearer)[\w-]*$/i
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
const KV_ARG = /^(-{0,2}[A-Za-z_][\w.-]*)=/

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
    const kv = KV_ARG.exec(s)
    if (kv && (!s.includes('://') || SECRET_FLAG.test(kv[1]))) {
      out.push(`${kv[1]}=***`)
      continue
    }
    out.push(maskString(s, home))
    if (SECRET_FLAG.test(s)) maskNext = true
  }
  return out
}
