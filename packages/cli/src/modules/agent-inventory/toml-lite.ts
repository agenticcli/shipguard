/**
 * agent-inventory/toml-lite.ts: a small strict reader for the part of TOML the agent config files use (`.codex/config.toml`):
 * `[table.path]` headers, `key = value` with strings, booleans, numbers, arrays and inline tables of those. Pure.
 *
 * Strict on purpose: `parseTomlLite` returns `null` for anything it does not understand (no fact is built from a part we
 * could not read exactly). `parseTomlPartial` keeps every table it could read and counts the ones it could not, so one odd
 * table never hides the rest of the file. Reads multi-line strings and `[[array of tables]]`; no dates.
 */
export type TomlValue = string | number | boolean | TomlValue[] | { [k: string]: TomlValue }
export type TomlTable = { [k: string]: TomlValue }

const MAX_BYTES = 262144
const MAX_DEPTH = 8

class Stop extends Error {}

const ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r', '"': '"', '\\': '\\', b: '\b', f: '\f' }

/** The end of a multi-line string whose closing delimiter run starts at `j`: up to two quotes before the delimiter belong to the text. */
function closeRun(s: string, j: number, q: string): [string, number] {
  let n = 0
  while (s[j + n] === q) n++
  if (n > 5) throw new Stop()
  return [q.repeat(n - 3), j + n]
}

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
    if (s.startsWith('"""', i)) {
      let j = i + 3
      if (s[j] === '\n') j++
      let text = ''
      for (;;) {
        if (j >= s.length) throw new Stop()
        if (s.startsWith('"""', j)) {
          const [extra, end] = closeRun(s, j, '"')
          return [text + extra, end]
        }
        if (s[j] === '\\') {
          const e = s[j + 1]
          if (e === '\n' || e === ' ' || e === '\t' || e === '\r') {
            // A backslash at a line end drops the newline and the blanks after it.
            j++
            while (/[ \t\r\n]/.test(s[j] ?? 'x')) j++
          } else {
            // Known escapes are decoded; others (\uXXXX) are kept as written: the text is never used as a value we judge.
            text += e !== undefined && ESCAPES[e] !== undefined ? ESCAPES[e] : s.slice(j, j + 2)
            j += 2
          }
        } else text += s[j++]
      }
    }
    let out = ''
    i++
    while (i < s.length && s[i] !== '"') {
      if (s[i] === '\n') throw new Stop()
      if (s[i] === '\\') {
        const e = s[i + 1]
        if (e === undefined || ESCAPES[e] === undefined) throw new Stop()
        out += ESCAPES[e]
        i += 2
      } else out += s[i++]
    }
    if (s[i] !== '"') throw new Stop()
    return [out, i + 1]
  }
  if (c === "'") {
    if (s.startsWith("'''", i)) {
      let j = i + 3
      if (s[j] === '\n') j++
      const close = s.indexOf("'''", j)
      if (close < 0) throw new Stop()
      const [extra, end] = closeRun(s, close, "'")
      return [s.slice(j, close) + extra, end]
    }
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
const isTable = (v: TomlValue | undefined): v is TomlTable => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The table a header path step names: created when absent; the last table of an array of tables when it is one. */
function step(cur: TomlTable, p: string): TomlTable {
  if (p === '__proto__') throw new Stop()
  const next = Object.prototype.hasOwnProperty.call(cur, p) ? cur[p] : undefined
  if (next === undefined) {
    const t: TomlTable = Object.create(null) as TomlTable
    cur[p] = t
    return t
  }
  if (isTable(next)) return next
  const last = Array.isArray(next) ? next[next.length - 1] : undefined
  if (isTable(last)) return last
  throw new Stop()
}

/** `[[a.b]]`: a new table at the end of the array of tables `a.b`. */
function arrayTable(root: TomlTable, parts: string[]): TomlTable {
  let cur = root
  for (const p of parts.slice(0, -1)) cur = step(cur, p)
  const name = parts[parts.length - 1]
  if (name === '__proto__') throw new Stop()
  const t: TomlTable = Object.create(null) as TomlTable
  const existing = Object.prototype.hasOwnProperty.call(cur, name) ? cur[name] : undefined
  if (existing === undefined) cur[name] = [t]
  else if (Array.isArray(existing) && existing.every(isTable)) existing.push(t)
  else throw new Stop()
  return t
}

/** Parse the file. `failed` counts the tables (or lines) that were outside what this reader understands and were skipped; null = too large. */
export function parseTomlPartial(text: string): { root: TomlTable; failed: number } | null {
  if (text.length > MAX_BYTES) return null
  return parse(text, true)
}

/** Parse the file, or null when any part of it is outside what this reader understands. */
export function parseTomlLite(text: string): TomlTable | null {
  if (text.length > MAX_BYTES) return null
  const r = parse(text, false)
  return r && r.failed === 0 ? r.root : null
}

function parse(text: string, tolerant: boolean): { root: TomlTable; failed: number } | null {
  const s = text.replace(/\r\n?/g, '\n')
  const root: TomlTable = Object.create(null) as TomlTable
  let table: TomlTable = root
  let failed = 0
  let i = 0
  while (i < s.length) {
    while (s[i] === ' ' || s[i] === '\t' || s[i] === '\n') i++
    if (i >= s.length) break
    const start = i
    try {
      if (s[i] === '#') {
        while (i < s.length && s[i] !== '\n') i++
        continue
      }
      if (s[i] === '[') {
        const array = s[i + 1] === '['
        const close = array ? ']]' : ']'
        const end = s.indexOf(close, i)
        const nl = s.indexOf('\n', i)
        if (end < 0 || (nl >= 0 && end > nl)) throw new Stop()
        const parts = keyParts(s.slice(i + (array ? 2 : 1), end))
        if (array) table = arrayTable(root, parts)
        else {
          let cur = root
          for (const p of parts) cur = step(cur, p)
          table = cur
        }
        i = end + close.length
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
    } catch (err) {
      if (!(err instanceof Stop)) throw err
      if (!tolerant) return null
      // Count the failure and resume at the next table header: what follows in this table is not trusted.
      failed++
      const m = /\n[ \t]*\[/.exec(s.slice(start + 1))
      i = m ? start + 1 + m.index + 1 : s.length
    }
  }
  return { root, failed }
}
