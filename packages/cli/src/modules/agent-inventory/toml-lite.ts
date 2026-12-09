/**
 * agent-inventory/toml-lite.ts: a small strict reader for the part of TOML the agent config files use (`.codex/config.toml`):
 * `[table.path]` headers, `key = value` with strings, booleans, numbers, arrays and inline tables of those. Pure.
 *
 * Strict on purpose: anything it does not understand makes the whole file `null` (no fact is built from a file we could
 * not read exactly). Not a full TOML parser: no dates, no multi-line strings, no `[[array of tables]]` content.
 */
export type TomlValue = string | number | boolean | TomlValue[] | { [k: string]: TomlValue }
export type TomlTable = { [k: string]: TomlValue }

const MAX_BYTES = 262144
const MAX_DEPTH = 8

class Stop extends Error {}

/** Split a dotted key (`a."b.c".d`) into its parts. */
function keyParts(raw: string): string[] {
  const parts: string[] = []
  let i = 0
  const s = raw.trim()
  while (i < s.length) {
    while (s[i] === ' ' || s[i] === '\t') i++
    let part: string
    if (s[i] === '"' || s[i] === "'") {
      const q = s[i]
      const end = s.indexOf(q, i + 1)
      if (end < 0) throw new Stop()
      part = s.slice(i + 1, end)
      i = end + 1
    } else {
      const m = /^[A-Za-z0-9_-]+/.exec(s.slice(i))
      if (!m) throw new Stop()
      part = m[0]
      i += part.length
    }
    parts.push(part)
    while (s[i] === ' ' || s[i] === '\t') i++
    if (i < s.length) {
      if (s[i] !== '.') throw new Stop()
      i++
    }
  }
  if (parts.length === 0) throw new Stop()
  return parts
}

/** Parse one value at `s[pos]`; returns the value and the position after it. */
function value(s: string, pos: number, depth: number): [TomlValue, number] {
  if (depth > MAX_DEPTH) throw new Stop()
  let i = pos
  while (s[i] === ' ' || s[i] === '\t' || s[i] === '\n') i++
  const c = s[i]
  if (c === '"') {
    if (s.startsWith('"""', i)) throw new Stop()
    let out = ''
    i++
    while (i < s.length && s[i] !== '"') {
      if (s[i] === '\n') throw new Stop()
      if (s[i] === '\\') {
        const e = s[i + 1]
        const map: Record<string, string> = { n: '\n', t: '\t', r: '\r', '"': '"', '\\': '\\', b: '\b', f: '\f' }
        if (e === undefined || map[e] === undefined) throw new Stop()
        out += map[e]
        i += 2
      } else out += s[i++]
    }
    if (s[i] !== '"') throw new Stop()
    return [out, i + 1]
  }
  if (c === "'") {
    if (s.startsWith("'''", i)) throw new Stop()
    const end = s.indexOf("'", i + 1)
    if (end < 0 || s.slice(i, end).includes('\n')) throw new Stop()
    return [s.slice(i + 1, end), end + 1]
  }
  if (c === '[') {
    const arr: TomlValue[] = []
    i++
    for (;;) {
      while (/[ \t\n]/.test(s[i] ?? 'x')) i++
      if (s[i] === '#') {
        while (i < s.length && s[i] !== '\n') i++
        continue
      }
      if (s[i] === ']') return [arr, i + 1]
      const [v, next] = value(s, i, depth + 1)
      arr.push(v)
      i = next
      while (/[ \t\n]/.test(s[i] ?? 'x')) i++
      if (s[i] === ',') i++
      else if (s[i] !== ']') throw new Stop()
    }
  }
  if (c === '{') {
    const obj: TomlTable = {}
    i++
    for (;;) {
      while (s[i] === ' ' || s[i] === '\t') i++
      if (s[i] === '}') return [obj, i + 1]
      const eq = s.indexOf('=', i)
      if (eq < 0) throw new Stop()
      const parts = keyParts(s.slice(i, eq))
      const [v, next] = value(s, eq + 1, depth + 1)
      put(obj, parts, v)
      i = next
      while (s[i] === ' ' || s[i] === '\t') i++
      if (s[i] === ',') i++
      else if (s[i] !== '}') throw new Stop()
    }
  }
  const m = /^(true|false|[+-]?[0-9][0-9_]*(?:\.[0-9_]+)?(?:[eE][+-]?[0-9]+)?)(?![A-Za-z0-9_.-])/.exec(s.slice(i, i + 64))
  if (!m) throw new Stop()
  const tok = m[1]
  return [tok === 'true' ? true : tok === 'false' ? false : Number(tok.replace(/_/g, '')), i + tok.length]
}

function put(root: TomlTable, parts: string[], v: TomlValue): void {
  let cur = root
  for (const p of parts.slice(0, -1)) {
    if (p === '__proto__') throw new Stop()
    const next = Object.prototype.hasOwnProperty.call(cur, p) ? cur[p] : undefined
    if (next === undefined) {
      const t: TomlTable = Object.create(null) as TomlTable
      cur[p] = t
      cur = t
    } else if (typeof next === 'object' && next !== null && !Array.isArray(next)) cur = next
    else throw new Stop()
  }
  const last = parts[parts.length - 1]
  if (last === '__proto__' || Object.prototype.hasOwnProperty.call(cur, last)) throw new Stop()
  cur[last] = v
}

/** Parse the file, or null when any part of it is outside what this reader understands. */
export function parseTomlLite(text: string): TomlTable | null {
  if (text.length > MAX_BYTES) return null
  const s = text.replace(/\r\n?/g, '\n')
  const root: TomlTable = Object.create(null) as TomlTable
  let table: TomlTable = root
  try {
    let i = 0
    while (i < s.length) {
      while (s[i] === ' ' || s[i] === '\t' || s[i] === '\n') i++
      if (i >= s.length) break
      if (s[i] === '#') {
        while (i < s.length && s[i] !== '\n') i++
        continue
      }
      if (s[i] === '[') {
        if (s[i + 1] === '[') throw new Stop()
        const end = s.indexOf(']', i)
        const nl = s.indexOf('\n', i)
        if (end < 0 || (nl >= 0 && end > nl)) throw new Stop()
        const parts = keyParts(s.slice(i + 1, end))
        let cur = root
        for (const p of parts) {
          if (p === '__proto__') throw new Stop()
          const next = Object.prototype.hasOwnProperty.call(cur, p) ? cur[p] : undefined
          if (next === undefined) {
            const t: TomlTable = Object.create(null) as TomlTable
            cur[p] = t
            cur = t
          } else if (typeof next === 'object' && next !== null && !Array.isArray(next)) cur = next
          else throw new Stop()
        }
        table = cur
        i = end + 1
      } else {
        const eq = s.indexOf('=', i)
        const nl = s.indexOf('\n', i)
        if (eq < 0 || (nl >= 0 && eq > nl)) throw new Stop()
        const parts = keyParts(s.slice(i, eq))
        const [v, next] = value(s, eq + 1, 0)
        put(table, parts, v)
        i = next
      }
      // The rest of the line may hold only blanks and a comment.
      while (s[i] === ' ' || s[i] === '\t') i++
      if (s[i] === '#') while (i < s.length && s[i] !== '\n') i++
      if (i < s.length && s[i] !== '\n') throw new Stop()
    }
  } catch (err) {
    if (err instanceof Stop) return null
    throw err
  }
  return root
}
