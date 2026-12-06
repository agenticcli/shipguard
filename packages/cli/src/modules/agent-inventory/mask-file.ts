/**
 * agent-inventory/mask-file.ts: the text of a user-level settings, MCP, plugin or skill file, made safe to enter the scan.
 * Pure. Deny by default: a value is kept only when it is plainly not a secret.
 *
 *  - JSON (`json`): parsed and rebuilt, so the structure decides, not a name list over raw text. A file that does not parse
 *    is NOT emitted (`null`): the caller counts it as unparsed. Inside, EVERY value of an `env`/`headers` bag is `***`;
 *    the whole value (string, array or object) of a secret-looking key is `***`; `args` entries `K=V` lose V; every string
 *    has its home path hidden, URLs cleaned (credentials, query values) and known secret shapes masked.
 *  - TOML (`toml`): read statement by statement. Every value in an `[...env]`/`[...headers]` table or an `env =` /
 *    `headers =` key, and the whole value (arrays, inline tables, multi-line strings) of a secret-looking key, is `***`.
 *    A value that does not end (unterminated string or bracket) masks the rest of the file.
 *  - Markdown (`md`): prose; home path, URLs, secret-looking `"key": "value"` pairs and known secret shapes.
 */
import { scrubSecretShapes } from '../../core/redact.js'
import { BAG_KEY, SECRET_FLAG, SECRET_KEY, maskArgs, maskString, replaceLiteral, sanitizeUrlsInText } from './mask-core.js'

export type MaskFormat = 'json' | 'toml' | 'md'

const MAX_DEPTH = 40

function maskJsonValue(v: unknown, key: string | null, home: string, depth: number): unknown {
  if (depth > MAX_DEPTH) return '***'
  if (key !== null && SECRET_KEY.test(key)) return '***'
  // An env/headers key that does not hold an object of variables (a string, a list) is masked whole.
  if (key !== null && BAG_KEY.test(key) && (typeof v !== 'object' || v === null || Array.isArray(v))) return '***'
  if (typeof v === 'string') return maskString(v, home)
  if (Array.isArray(v)) {
    if (key !== null && /^args$/i.test(key)) return maskArgs(v, home)
    return v.map((x) => maskJsonValue(x, null, home, depth + 1))
  }
  if (typeof v === 'object' && v !== null) {
    const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>
    const bag = key !== null && BAG_KEY.test(key)
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      out[k] = bag ? '***' : maskJsonValue(x, k, home, depth + 1)
    }
    return out
  }
  return v
}

function maskJson(text: string, home: string): string | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text)
  } catch {
    return null
  }
  return JSON.stringify(maskJsonValue(parsed, null, home, 0), null, 2) + '\n'
}

/** Index just after the TOML value that starts at `start`, or -1 when a string or bracket never ends. */
function valueEnd(t: string, start: number): number {
  const n = t.length
  let i = start
  let depth = 0
  while (i < n) {
    const c = t[i]
    if (t.startsWith('"""', i) || t.startsWith("'''", i)) {
      const q = t.substr(i, 3)
      let j = i + 3
      for (;;) {
        j = t.indexOf(q, j)
        if (j === -1) return -1
        if (q === '"""' && t[j - 1] === '\\' && t[j - 2] !== '\\') {
          j += 1
          continue
        }
        break
      }
      i = j + 3
      while (t[i] === q[0]) i++ // up to two quotes may touch the closing delimiter
      continue
    }
    if (c === '"') {
      i++
      while (i < n && t[i] !== '"') {
        if (t[i] === '\n') return -1
        i += t[i] === '\\' ? 2 : 1
      }
      if (i >= n) return -1
      i++
      continue
    }
    if (c === "'") {
      const j = t.indexOf("'", i + 1)
      const nl = t.indexOf('\n', i + 1)
      if (j === -1 || (nl !== -1 && nl < j)) return -1
      i = j + 1
      continue
    }
    if (c === '#') {
      if (depth <= 0) return i
      const nl = t.indexOf('\n', i)
      if (nl === -1) return depth > 0 ? -1 : n
      i = nl
      continue
    }
    if (c === '[' || c === '{') depth++
    else if (c === ']' || c === '}') depth--
    else if (c === '\n' && depth <= 0) return i
    i++
  }
  return depth > 0 ? -1 : n
}

const STR_IN_SLICE = /"((?:[^"\\\n]|\\.){0,2000})"|'([^'\n]{0,2000})'/g
const PAIR_IN_SLICE = /([A-Za-z0-9_-]{1,100})([ \t]*=[ \t]*)("(?:[^"\\\n]|\\.){0,20000}"|'[^'\n]{0,20000}')/g

/** Strings of an `args` array value: apply the `maskArgs` rules to each, in order. */
function maskArgsSlice(slice: string, home: string): string {
  const items: string[] = []
  const raw = [...slice.matchAll(STR_IN_SLICE)]
  for (const m of raw) items.push(m[1] ?? m[2] ?? '')
  const masked = maskArgs(items, home)
  let k = 0
  return slice.replace(STR_IN_SLICE, () => JSON.stringify(masked[k++] ?? '***'))
}

function maskToml(text: string, home: string): string {
  const out: string[] = []
  const n = text.length
  let i = 0
  let bagTable = false
  while (i < n) {
    let eol = text.indexOf('\n', i)
    if (eol === -1) eol = n
    const line = text.slice(i, eol)
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('#')) {
      out.push(line)
      i = eol + 1
      continue
    }
    if (trimmed.startsWith('[')) {
      const inner = trimmed.replace(/^\[+\s*/, '').replace(/\s*\]+\s*(#.*)?$/, '')
      const last = inner.split('.').pop() ?? ''
      bagTable = BAG_KEY.test(last.trim().replace(/^["']|["']$/g, ''))
      out.push(line)
      i = eol + 1
      continue
    }
    const eq = line.indexOf('=')
    if (eq <= 0) {
      // Not a header, not a key: a stray line. Keep nothing of it that could hold a value.
      out.push('***')
      i = eol + 1
      continue
    }
    const key = line.slice(0, eq).trim()
    const vs = i + eq + 1
    const end = valueEnd(text, vs)
    if (end === -1) {
      out.push(`${key} = "***"`)
      break // an unterminated value: everything after it is dropped
    }
    const value = text.slice(vs, end)
    const segments = key.split('.').map((s) => s.trim().replace(/^["']|["']$/g, ''))
    if (bagTable || SECRET_KEY.test(key) || segments.some((s) => BAG_KEY.test(s))) out.push(`${key} = "***"`)
    else if (segments[segments.length - 1].toLowerCase() === 'args') out.push(`${key} =${maskArgsSlice(value, home)}`)
    else {
      const trimmedValue = value.trim()
      const inner = trimmedValue.startsWith('{') || trimmedValue.startsWith('[')
        ? value.replace(PAIR_IN_SLICE, (whole, k: string, sep: string) => (BAG_KEY.test(k) || SECRET_KEY.test(k) ? `${k}${sep}"***"` : whole))
        : value
      out.push(`${key} =${inner}`)
    }
    // Anything after the value on its line (a comment) is kept; the next statement starts after the value.
    const afterNl = text.indexOf('\n', end)
    const rest = text.slice(end, afterNl === -1 ? n : afterNl)
    if (rest.trim() !== '') out[out.length - 1] += rest
    i = afterNl === -1 ? n : afterNl + 1
  }
  return maskString(out.join('\n'), home) + (text.endsWith('\n') ? '\n' : '')
}

const MD_PAIR = /"([^"\\\n]{1,100})"(\s*:\s*)"((?:[^"\\\n]|\\.){0,20000})"/g
const MD_FLAG_PAIR = /"(--?[\w-]{1,60})"(\s*,\s*)"((?:[^"\\\n]|\\.){0,20000})"/g

function maskMarkdown(text: string, home: string): string {
  let out = replaceLiteral(text, home, '~')
  out = out.replace(MD_PAIR, (whole, key: string, sep: string) => (SECRET_KEY.test(key) ? `"${key}"${sep}"***"` : whole))
  out = out.replace(MD_FLAG_PAIR, (whole, flag: string, sep: string) => (SECRET_FLAG.test(flag) ? `"${flag}"${sep}"***"` : whole))
  return scrubSecretShapes(sanitizeUrlsInText(out))
}

/** The masked text, or `null` for a JSON file that does not parse (not emitted). */
export function maskFile(text: string, format: MaskFormat, home: string): string | null {
  if (format === 'json') return maskJson(text, home)
  if (format === 'toml') return maskToml(text, home)
  return maskMarkdown(text, home)
}
