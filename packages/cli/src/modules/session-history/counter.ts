/**
 * session-history/counter.ts: turns the lines of ONE session file into counts. One line in, counters out; the line is
 * dropped as soon as it is read. A line is parsed only when a cheap text test says it can hold something we count. Pure apart
 * from the counters it owns.
 */
import { NO_NAME, commandWords, dateOf, plainName } from './names.js'
import type { HookDenialCount, HookErrorCount, ReadSkipped, SessionCounts } from './types.js'

const TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
// A line is parsed only when it holds one of these (compact JSON, as Claude Code writes it).
const WANTED = ['"tool_use"', '"tool_result"', '"permissionMode"', '"stop_hook_summary"']
const TIME_KEY = '"timestamp":"'
// `PreToolUse:Bash hook error: [...]`: the start of the result text, nothing else counts as a hook denial.
const DENIAL_RE = /^([A-Za-z]{3,32}):(\S{1,80}) hook error/
const PERMISSION_REFUSED_RE = /^(?:Permission to use \S{1,80} has been denied|The user doesn't want to (?:proceed with this tool use|take this action)|User rejected tool use)/
const BRACKET_RE =/^: \[([^\]]{0,400})\]/
const SCRIPT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,47}\.(?:sh|py|js|mjs|cjs|ts|rb|pl)$/
const START_TOOLS = new Set(['Agent', 'Task'])
// A command or skill the person started by typing its name: only the name is taken, by pattern, never the message.
const COMMAND_TAG = '<command-name>'
const COMMAND_RE = /<command-name>\/?([A-Za-z0-9_.:-]{1,64})<\/command-name>/
/** Ids remembered for the repeat check and for naming a result's tool. */
const ID_LIMIT = 500_000
const UNSPECIFIED = 'unspecified'

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const bump = (m: Map<string, number>, key: string, by = 1): void => {
  m.set(key, (m.get(key) ?? 0) + by)
}
const sortedObject = (m: Map<string, number>): Record<string, number> =>
  Object.fromEntries([...m.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)))

export interface CounterEnv {
  sinceIso: string
  untilIso: string
  skipped: ReadSkipped
  name: (raw: unknown) => string
}

/** The script name of a guard inside a hook command, when one stable token is there; otherwise null. */
function guardOf(command: string, name: (raw: unknown) => string): string | null {
  for (const token of command.split(/\s+/)) {
    const base = token.slice(token.lastIndexOf('/') + 1)
    if (SCRIPT_RE.test(base)) return name(base)
  }
  return null
}

function resultHead(content: unknown): string {
  if (typeof content === 'string') return content.slice(0, 600)
  if (Array.isArray(content)) {
    for (const part of content) {
      if (isObj(part) && part.type === 'text' && typeof part.text === 'string') return part.text.slice(0, 600)
    }
  }
  return ''
}

export class FileCounter {
  private readonly env: CounterEnv
  private firstAt: string | null = null
  private lastAt: string | null = null
  private modeStated = false
  private bypass = false
  private toolCalls = 0
  private readonly tools = new Map<string, number>()
  private readonly mcp = new Map<string, Map<string, number>>()
  private readonly starts = new Map<string, number>()
  /** Skills started (the Skill tool or a typed command name), by name; also the part after the last colon. */
  private readonly skills = new Map<string, number>()
  /** The first word of each shell command, by word. */
  private readonly commands = new Map<string, number>()
  private readonly errors = new Map<string, number>()
  private readonly permissionRefusals = new Map<string, number>()
  private readonly denials = new Map<string, HookDenialCount>()
  private readonly hookErrs = new Map<string, HookErrorCount>()
  private readonly days = new Map<string, number>()
  /** tool_use id -> cleaned tool name, for every call seen (also outside the window: its result may be inside). */
  private readonly callNames = new Map<string, string>()
  private readonly countedCalls = new Set<string>()
  private readonly countedResults = new Set<string>()

  constructor(env: CounterEnv) {
    this.env = env
  }

  get hasActivity(): boolean {
    return this.firstAt !== null
  }

  /** One line of the file. */
  line(text: string): void {
    if (text.includes(COMMAND_TAG) && !text.includes('"isCompactSummary":true')) this.typedCommand(text)
    if (!WANTED.some((w) => text.includes(w))) {
      // Not parsed: only the time (the first `"timestamp":"` key) is read, so a session's span and days stay true.
      const at = text.indexOf(TIME_KEY)
      if (at >= 0) this.touch(text.slice(at + TIME_KEY.length, at + TIME_KEY.length + 24))
      return
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      this.env.skipped.linesBroken++
      return
    }
    if (!isObj(parsed)) {
      this.env.skipped.linesBroken++
      return
    }
    const o = parsed
    if (o.isCompactSummary === true || o.repeatsCompactSummary === true || o.type === 'summary') {
      this.env.skipped.linesCompactSummary++
      return
    }
    // The permission mode is read where the file states it, in the window or not.
    if (typeof o.permissionMode === 'string') {
      this.modeStated = true
      if (o.permissionMode === 'bypassPermissions') this.bypass = true
    }
    const content = isObj(o.message) && Array.isArray(o.message.content) ? o.message.content : null
    if (o.type === 'assistant' && content) this.rememberCalls(content)
    const at = typeof o.timestamp === 'string' && TS_RE.test(o.timestamp) ? o.timestamp : null
    if (at === null) {
      if (o.type !== 'permission-mode') this.env.skipped.linesWithoutTime++
      return
    }
    if (!this.touch(at)) return
    const day = dateOf(at)
    if (o.type === 'assistant' && content) this.countCalls(content, day)
    else if (o.type === 'user' && content) this.countResults(content)
    else if (o.type === 'system' && o.subtype === 'stop_hook_summary') this.countStopHooks(o)
  }

  /** A typed command name (`<command-name>/name</command-name>`): the name only, when the line's own time is inside the window. */
  private typedCommand(text: string): void {
    const m = COMMAND_RE.exec(text)
    const name = m === null ? null : plainName(m[1])
    const k = text.indexOf(TIME_KEY)
    const at = k >= 0 ? text.slice(k + TIME_KEY.length, k + TIME_KEY.length + 24) : ''
    if (name !== null && TS_RE.test(at) && at >= this.env.sinceIso && at < this.env.untilIso) bump(this.skills, name)
  }

  /** The skill a Skill tool call starts: the full name and the part after the last colon. */
  private countSkill(input: unknown): void {
    const s = isObj(input) ? plainName(input.skill) : null
    if (s === null) return
    bump(this.skills, s)
    const tail = s.slice(s.lastIndexOf(':') + 1)
    if (tail !== s && tail !== '') bump(this.skills, tail)
  }

  /** Marks activity at an ISO time; false when the time is not a time or is outside the window. */
  private touch(at: string): boolean {
    if (!TS_RE.test(at) || at < this.env.sinceIso || at >= this.env.untilIso) return false
    if (this.firstAt === null || at < this.firstAt) this.firstAt = at
    if (this.lastAt === null || at > this.lastAt) this.lastAt = at
    const day = dateOf(at)
    if (!this.days.has(day)) this.days.set(day, 0)
    return true
  }

  private callName(block: Record<string, unknown>): string {
    const raw = block.name
    if (typeof raw !== 'string') return NO_NAME
    if (raw.startsWith('mcp__')) {
      const rest = raw.slice(5)
      const i = rest.indexOf('__')
      return i > 0 ? `mcp__${this.env.name(rest.slice(0, i))}__${this.env.name(rest.slice(i + 2))}` : `mcp__${this.env.name(rest)}`
    }
    return this.env.name(raw)
  }

  private rememberCalls(content: unknown[]): void {
    for (const block of content) {
      if (!isObj(block) || block.type !== 'tool_use' || typeof block.id !== 'string') continue
      if (this.callNames.has(block.id)) continue
      if (this.callNames.size >= ID_LIMIT) {
        this.env.skipped.trackingOverflow++
        continue
      }
      this.callNames.set(block.id, this.callName(block))
    }
  }

  private countCalls(content: unknown[], day: string): void {
    for (const block of content) {
      if (!isObj(block) || block.type !== 'tool_use') continue
      if (typeof block.id === 'string') {
        if (this.countedCalls.has(block.id)) {
          this.env.skipped.duplicateRecords++
          continue
        }
        if (this.countedCalls.size < ID_LIMIT) this.countedCalls.add(block.id)
        else this.env.skipped.trackingOverflow++
      }
      const full = this.callName(block)
      this.toolCalls++
      this.days.set(day, (this.days.get(day) ?? 0) + 1)
      if (full.startsWith('mcp__')) {
        const rest = full.slice(5)
        const i = rest.indexOf('__')
        const server = i > 0 ? rest.slice(0, i) : rest
        const tool = i > 0 ? rest.slice(i + 2) : NO_NAME
        let per = this.mcp.get(server)
        if (!per) this.mcp.set(server, (per = new Map()))
        bump(per, tool)
      } else {
        bump(this.tools, full)
      }
      if (block.name === 'Skill') this.countSkill(block.input)
      else if (block.name === 'Bash' && isObj(block.input) && typeof block.input.command === 'string') {
        for (const w of commandWords(block.input.command)) bump(this.commands, w)
      }
      if (typeof block.name === 'string' && START_TOOLS.has(block.name)) {
        const kind = isObj(block.input) ? block.input.subagent_type : undefined
        bump(this.starts, typeof kind === 'string' ? this.env.name(kind) : UNSPECIFIED)
      }
    }
  }

  private countResults(content: unknown[]): void {
    for (const block of content) {
      if (!isObj(block) || block.type !== 'tool_result' || block.is_error !== true) continue
      const id = typeof block.tool_use_id === 'string' ? block.tool_use_id : null
      if (id !== null) {
        if (this.countedResults.has(id)) {
          this.env.skipped.duplicateRecords++
          continue
        }
        if (this.countedResults.size < ID_LIMIT) this.countedResults.add(id)
        else this.env.skipped.trackingOverflow++
      }
      const tool = (id !== null ? this.callNames.get(id) : undefined) ?? NO_NAME
      bump(this.errors, tool)
      const head = resultHead(block.content)
      // A permission decision of "no" (the person refused, or a deny rule did): the start of the result text, nothing else counts.
      if (PERMISSION_REFUSED_RE.test(head)) bump(this.permissionRefusals, tool)
      const m = DENIAL_RE.exec(head)
      if (!m) continue
      const rest = head.slice(m[0].length)
      const bracket = BRACKET_RE.exec(rest)
      const guard = bracket ? guardOf(bracket[1] ?? '', this.env.name) : null
      const event = this.env.name(m[1])
      const hookTool = this.env.name(m[2])
      const key = `${event}\u0000${hookTool}\u0000${guard ?? ''}`
      const entry = this.denials.get(key)
      if (entry) entry.count++
      else this.denials.set(key, { event, tool: hookTool, guard, count: 1 })
    }
  }

  private countStopHooks(o: Record<string, unknown>): void {
    const errors = Array.isArray(o.hookErrors) ? o.hookErrors.length : 0
    if (errors === 0) return
    const infos = Array.isArray(o.hookInfos) ? o.hookInfos : []
    const failed = Array.isArray(o.failedHookErrorIndexes) ? o.failedHookErrorIndexes.slice(0, 50) : []
    let named = 0
    for (const idx of failed) {
      const info = typeof idx === 'number' && Number.isInteger(idx) && idx >= 0 ? infos[idx] : undefined
      const guard = isObj(info) && typeof info.command === 'string' ? guardOf(info.command.slice(0, 600), this.env.name) : null
      this.addHookError('Stop', guard, 1)
      named++
    }
    if (errors > named) this.addHookError('Stop', null, errors - named)
  }

  private addHookError(event: string, guard: string | null, count: number): void {
    const key = `${event}\u0000${guard ?? ''}`
    const entry = this.hookErrs.get(key)
    if (entry) entry.count += count
    else this.hookErrs.set(key, { event, guard, count })
  }

  /** The counts of this file, or null when no line fell inside the window. */
  result(kind: SessionCounts['kind'], sessionKey: string, agentType: string | null): SessionCounts | null {
    if (this.firstAt === null || this.lastAt === null) return null
    const byName = (a: { event: string; guard: string | null }, b: { event: string; guard: string | null }): number =>
      a.event < b.event ? -1 : a.event > b.event ? 1 : (a.guard ?? '') < (b.guard ?? '') ? -1 : (a.guard ?? '') > (b.guard ?? '') ? 1 : 0
    return {
      kind,
      sessionKey,
      agentType,
      firstAt: this.firstAt,
      lastAt: this.lastAt,
      skipsPermissionChecks: this.modeStated ? this.bypass : null,
      toolCalls: this.toolCalls,
      tools: sortedObject(this.tools),
      mcp: Object.fromEntries([...this.mcp.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([s, t]) => [s, sortedObject(t)])),
      subagentStarts: sortedObject(this.starts),
      errorResults: sortedObject(this.errors),
      permissionRefusals: sortedObject(this.permissionRefusals),
      hookDenials: [...this.denials.values()].sort(
        (a, b) => (a.event < b.event ? -1 : a.event > b.event ? 1 : 0) || (a.tool < b.tool ? -1 : a.tool > b.tool ? 1 : 0) || byName(a, b),
      ),
      hookErrors: [...this.hookErrs.values()].sort(byName),
      days: sortedObject(this.days),
      ...(this.skills.size > 0 ? { skills: sortedObject(this.skills) } : {}),
      ...(this.commands.size > 0 ? { commands: sortedObject(this.commands) } : {}),
    }
  }
}
