/**
 * session-history/types.ts: the shapes of the reader and the weekly summary. Every value is a count, a name (tool, tool server,
 * hook event or script, sub-agent type), a date or a flag. No message text, tool input, tool output, prompt or path is ever held.
 */
import type { SessionReader } from './reader.js'

/** `YYYY-MM-DD`, UTC. */
export type DateKey = string

export interface HookDenialCount {
  /** The hook event, e.g. `PreToolUse`. */
  event: string
  /** The tool the hook refused. */
  tool: string
  /** The script name of the guard when the result names one in a stable form; otherwise null. */
  guard: string | null
  count: number
}

export interface HookErrorCount {
  event: string
  guard: string | null
  count: number
}

/** What one session file holds inside the window. Counts only. */
export interface SessionCounts {
  /** `main`: the session's own file. `subagent`: a file of a sub-agent the session started. */
  kind: 'main' | 'subagent'
  /** An opaque short key of the session id: the main file and its sub-agent files share it. */
  sessionKey: string
  /** For a sub-agent file: the type named in its sibling meta file; otherwise null. */
  agentType: string | null
  /** ISO time of the first and the last line inside the window. */
  firstAt: string
  lastAt: string
  /** true: the file states a mode that skips permission checks. false: it states modes and none skips. null: it states none (never inferred). */
  skipsPermissionChecks: boolean | null
  /** All tool calls inside the window (each call once). */
  toolCalls: number
  /** Calls by tool name, tool-server calls left out. */
  tools: Record<string, number>
  /** Tool-server calls: server name -> tool name -> calls. */
  mcp: Record<string, Record<string, number>>
  /** Sub-agent starts by sub-agent type. */
  subagentStarts: Record<string, number>
  /** Results that came back with an error, by tool name (hook denials are among them). */
  errorResults: Record<string, number>
  /** Permission decisions of "no" (refused by the person or by a deny rule), by tool name. Counted inside errorResults too. */
  permissionRefusals: Record<string, number>
  hookDenials: HookDenialCount[]
  hookErrors: HookErrorCount[]
  /** Tool calls per day. A day with lines but no call is present with 0. */
  days: Record<DateKey, number>
  /** Skills started (the Skill tool, or a typed command name), by name. Present only when there is one. */
  skills?: Record<string, number>
  /** The first word of each shell command, by word. Present only when there is one. */
  commands?: Record<string, number>
}

/** Everything the reader left out is counted here. Nothing is dropped silently. */
export interface ReadSkipped {
  rootsMissing: number
  rootsLinked: number
  rootsNotFolder: number
  /** Links met while listing; never followed. */
  linksSkipped: number
  foldersUnreadable: number
  foldersTooDeep: number
  /** Files that are not session files (other names, other places). */
  notSessionFiles: number
  /** Session files not modified since the start of the window. */
  filesOlderThanWindow: number
  filesStatFailed: number
  /** Files beyond `maxFiles` (the oldest by modified time are the ones left out). */
  filesOverLimit: number
  filesUnreadable: number
  /** Files cut at `maxBytesPerFile`. */
  filesTruncated: number
  /** Files not reached because the time budget ran out. */
  filesNotReached: number
  filesWithoutActivityInWindow: number
  metaUnreadable: number
  linesTooLong: number
  linesBroken: number
  /** Summary lines written when a session was compacted: they repeat old text and are never counted. */
  linesCompactSummary: number
  linesWithoutTime: number
  /** Repeats of a tool call or a result already counted. */
  duplicateRecords: number
  /** Ids beyond the memory bound for tracking: counted without the repeat check. */
  trackingOverflow: number
}

export interface ReadReport {
  filesRead: number
  /** Characters of the lines that were read (about the bytes, a little less). */
  charsRead: number
  linesRead: number
  skipped: ReadSkipped
  /** Why the read stopped early, or null when it ran to the end. */
  stoppedBy: 'time' | null
}

export interface ReadLimits {
  maxFiles: number
  maxBytesPerFile: number
  maxLineBytes: number
  timeBudgetMs: number
}

export interface ReadOptions {
  /** Folders that hold session files (for Claude Code: its `projects` folder). Absolute. The module never guesses a folder. */
  roots: string[]
  /** The window: since inclusive, until exclusive. UTC. */
  since: Date | number
  until: Date | number
  reader?: SessionReader
  limits?: Partial<ReadLimits>
  /** Clock in ms, for tests. */
  now?: () => number
}

export interface ReadResult {
  sessions: SessionCounts[]
  report: ReadReport
}

/** What the `agents` command already knows about the setup. Names only. */
export interface SetupFacts {
  /** Tool servers configured, by the name a call carries (`mcp__<name>__<tool>`). */
  serversConfigured: string[]
  /** Hooks configured, by script name. */
  hooksConfigured: string[]
  /** Tools allowed without asking: a tool name (`Bash`), a server (`mcp__name`) or one server tool (`mcp__name__tool`). A rule pattern after `(` is ignored. Absent = no list was read: the summary leaves out the result that needs it. */
  toolsAllowedWithoutAsking?: string[]
  /** Sub-agent files, by agent name. Absent = no list was read: the summary leaves out the result that needs it. */
  subagentFiles?: string[]
}

export interface NamedCount {
  name: string
  count: number
}

export interface DayCount {
  date: DateKey
  sessions: number
  toolCalls: number
}

export interface WeekSummary {
  totals: {
    sessions: number
    toolCalls: number
    serverCalls: number
    subagentStarts: number
    errorResults: number
    permissionRefusals: number
    hookDenials: number
    hookErrors: number
    /** Sessions whose file states a mode that skips permission checks. */
    sessionsSkippingPermissionChecks: number
    /** Sessions whose file states no mode at all (not guessed). */
    sessionsModeNotStated: number
  }
  serversCalled: NamedCount[]
  toolsCalled: NamedCount[]
  serversConfiguredNeverCalled: string[]
  serversCalledNotConfigured: NamedCount[]
  /** Only when the list of allowed tools was given. */
  allowedToolsNeverUsed?: string[]
  hookDenials: HookDenialCount[]
  hookErrors: HookErrorCount[]
  /** Configured hooks that never refused anything in the window (only hooks that name themselves in a denial can be told apart). */
  hooksConfiguredNeverRefused: string[]
  subagentTypesRun: NamedCount[]
  /** Only when the list of sub-agent files was given. */
  subagentsConfiguredNeverRun?: string[]
  perDay: DayCount[]
}

export type Change = 'new' | 'gone' | 'up' | 'down' | 'same'

export interface ScalarChange {
  measure: string
  before: number
  now: number
  change: Change
}

export interface KeyedChange {
  measure: string
  name: string
  before: number
  now: number
  change: Change
}

export interface WeekComparison {
  scalars: ScalarChange[]
  keyed: KeyedChange[]
}

/** The Codex reader is not built: this is what a caller gets so the report can say so, with the reason in plain words. */
export interface CodexRead {
  status: 'not-read-yet'
  reason: string
}
