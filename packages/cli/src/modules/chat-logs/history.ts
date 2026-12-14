/**
 * chat-logs/history.ts: what the agent's session history shows was USED, as names and counts only.
 *
 * Reads `~/.claude/projects/<folder>/<session>.jsonl` (and the `subagents` folders inside), one line at a time. A line is parsed
 * only when it records a tool call; from it only the tool name, the tool server name, the skill name and the first word of each
 * shell command are kept, after each passed a plain-name check. The line itself, every message, every command argument and every
 * path are dropped at once: no transcript text is kept, shown, written or sent. Only after the person's separate yes.
 * No link is followed. Nothing is run.
 */
import { closeSync, lstatSync, openSync, readSync, readdirSync } from 'node:fs'
import { basename } from 'node:path'

export const MAX_FILES = 5000
export const MAX_FILE_BYTES = 1024 * 1024 * 1024
export const MAX_LINE_BYTES = 4 * 1024 * 1024
export const TIME_BUDGET_MS = 20_000
const CHUNK = 64 * 1024
const NEEDLE = '"tool_use"'
const COMMAND_NAME = /<command-name>\/?([A-Za-z0-9_.:-]{1,64})<\/command-name>/

export interface HistoryCounts {
  /** Session files read (sub-agent files are read but not counted as sessions). */
  sessions: number
  /** Tool name (as the agent calls it) to calls. */
  tools: Map<string, number>
  /** Tool server name to calls (from `mcp__<server>__<tool>`). */
  servers: Map<string, number>
  /** Skill names started through the Skill tool (full name, and the part after the last colon). */
  skills: Map<string, number>
  /** First word of each shell command segment to uses. */
  commands: Map<string, number>
  /** Every file was read to its end, inside the caps. Only a complete read may say "never used". */
  complete: boolean
  /** Files that could not be opened or read. */
  unreadable: number
}

const PLAIN = /^[A-Za-z0-9][A-Za-z0-9_.:@+-]{0,63}$/
/** A name that looks like a key or token is not kept. */
const SECRET_SHAPE = /(?:^|[_.:-])(?:sk|ghp|gho|ghs|github_pat|xox[a-z]|AKIA|AIza|eyJ)[A-Za-z0-9_-]{8,}|[A-Za-z0-9+/_-]{32,}/

/** A plain name, or null (the name is then not counted, so nothing odd is ever shown). */
export function cleanName(v: unknown): string | null {
  return typeof v === 'string' && PLAIN.test(v) && !SECRET_SHAPE.test(v) ? v : null
}

const bump = (m: Map<string, number>, k: string): void => { m.set(k, (m.get(k) ?? 0) + 1) }

/** The first word of each segment of a shell command (split at && || ; | and a new line). Words only. */
export function commandWords(cmd: string): string[] {
  const out: string[] = []
  for (const seg of cmd.split(/&&|\|\||;|\||\n/)) {
    const toks = seg.trim().split(/\s+/)
    const t = toks.find((x) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(x))
    if (t === undefined || t === '') continue
    const w = cleanName(basename(t.replace(/^["'(]+/, '')))
    if (w !== null) out.push(w)
  }
  return out
}

function record(c: HistoryCounts, block: unknown): void {
  if (block === null || typeof block !== 'object') return
  const b = block as { type?: unknown; name?: unknown; input?: unknown }
  if (b.type !== 'tool_use') return
  const name = cleanName(b.name)
  if (name === null) return
  bump(c.tools, name)
  const input = b.input !== null && typeof b.input === 'object' ? (b.input as Record<string, unknown>) : {}
  const mcp = /^mcp__([^_].*?)__/.exec(name)
  if (mcp?.[1] !== undefined) bump(c.servers, mcp[1])
  if (name === 'Skill') {
    const s = cleanName(input['skill'])
    if (s !== null) {
      bump(c.skills, s)
      const tail = s.slice(s.lastIndexOf(':') + 1)
      if (tail !== s && tail !== '') bump(c.skills, tail)
    }
  }
  if (name === 'Bash' && typeof input['command'] === 'string') for (const w of commandWords(input['command'])) bump(c.commands, w)
}

/** One line of history: parsed only when it records a tool call; kept as names and counts, then dropped. */
export function countLine(c: HistoryCounts, line: string): void {
  // A command or skill the person started by typing its name: only the name is taken, by pattern, never the message.
  if (line.includes('<command-name>')) {
    const m = COMMAND_NAME.exec(line)
    const n = m === null ? null : cleanName(m[1])
    if (n !== null) bump(c.skills, n)
  }
  if (!line.includes(NEEDLE) || line.includes('"isCompactSummary":true')) return
  let o: unknown
  try { o = JSON.parse(line) } catch { return }
  if (o === null || typeof o !== 'object') return
  const content = (o as { message?: { content?: unknown } }).message?.content
  if (Array.isArray(content)) for (const b of content) record(c, b)
}

/** Read one file in chunks, a line at a time. Returns false when the file could not be read to its end. */
function countFile(c: HistoryCounts, abs: string, deadline: number): boolean {
  let fd: number | null = null
  try {
    const st = lstatSync(abs)
    if (!st.isFile() || st.size > MAX_FILE_BYTES) return false
    fd = openSync(abs, 'r')
    const buf = Buffer.allocUnsafe(CHUNK)
    let carry = ''
    let skipping = false
    for (;;) {
      if (Date.now() > deadline) return false
      const n = readSync(fd, buf, 0, CHUNK, null)
      if (n === 0) break
      const parts = (carry + buf.toString('utf8', 0, n)).split('\n')
      carry = parts.pop() ?? ''
      for (const p of parts) {
        if (skipping) skipping = false
        else if (p.length <= MAX_LINE_BYTES) countLine(c, p)
      }
      if (carry.length > MAX_LINE_BYTES) { carry = ''; skipping = true }
    }
    if (!skipping && carry.length > 0 && carry.length <= MAX_LINE_BYTES) countLine(c, carry)
    return true
  } catch {
    return false
  } finally {
    if (fd !== null) try { closeSync(fd) } catch { /* nothing to do */ }
  }
}

/** Every `.jsonl` file under the history folder, links skipped. false = a folder could not be listed or the file cap was hit. */
function listFiles(root: string, out: string[], depth: number, sessions: Set<string>): boolean {
  let ents
  try { ents = readdirSync(root, { withFileTypes: true }) } catch { return false }
  let ok = true
  for (const e of ents) {
    if (out.length >= MAX_FILES) return false
    const abs = `${root}/${e.name}`
    if (e.isSymbolicLink()) continue
    if (e.isDirectory()) { if (!listFiles(abs, out, depth + 1, sessions)) ok = false }
    else if (e.isFile() && e.name.endsWith('.jsonl')) {
      out.push(abs)
      // A session is a file directly inside a project folder; the sub-agent files below it are not.
      if (depth === 1) sessions.add(abs)
    }
  }
  return ok
}

/**
 * Count what the history shows was used. `projectsDir` is `<home>/.claude/projects`. A folder that is not there gives zero
 * sessions and a complete read; one that cannot be listed or a file that cannot be read gives an incomplete read.
 */
export function readHistory(projectsDir: string, now: () => number = Date.now): HistoryCounts {
  const c: HistoryCounts = { sessions: 0, tools: new Map(), servers: new Map(), skills: new Map(), commands: new Map(), complete: true, unreadable: 0 }
  try {
    lstatSync(projectsDir)
  } catch {
    return c
  }
  const files: string[] = []
  const sessions = new Set<string>()
  if (!listFiles(projectsDir, files, 0, sessions)) c.complete = false
  const deadline = now() + TIME_BUDGET_MS
  for (const f of files) {
    if (countFile(c, f, deadline)) { if (sessions.has(f)) c.sessions++ }
    else { c.unreadable++; c.complete = false }
  }
  return c
}
