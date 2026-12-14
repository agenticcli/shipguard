/**
 * chat-logs/history.ts: what the agent's session history shows was USED, as names and counts only.
 *
 * This is a thin view over the ONE session-history reader (modules/session-history): the same folder walk, the same line
 * counter, the same name check and the same caps, with the whole history as the window. From each line only a tool name, a tool
 * server name, a skill name and the first word of each shell command are kept. No message, command argument or path is kept,
 * shown, written or sent. Only after the person's own session-history yes. No link is followed. Nothing is run.
 */
import { readSessions } from '../session-history/read.js'
import { NO_NAME, ODD_NAME, SECRET_NAME } from '../session-history/names.js'
import type { ReadReport, SessionCounts } from '../session-history/types.js'

export { commandWords, plainName as cleanName } from '../session-history/names.js'

export const MAX_FILES = 5000
export const TIME_BUDGET_MS = 20_000

// The whole history: from the start of time to the end of the last representable year (ISO text order holds for four-digit years).
const SINCE = 0
const UNTIL = Date.UTC(9999, 11, 31)
const STAND_INS = new Set([NO_NAME, ODD_NAME, SECRET_NAME])

export interface HistoryCounts {
  /** Sessions with at least one dated line (sub-agent files are read but not counted as sessions). */
  sessions: number
  /** Tool name (as the agent calls it) to calls; a tool-server call is listed as `mcp__<server>__<tool>`. */
  tools: Map<string, number>
  /** Tool server name to calls (from `mcp__<server>__<tool>`). */
  servers: Map<string, number>
  /** Skill names started through the Skill tool or typed as a command (full name, and the part after the last colon). */
  skills: Map<string, number>
  /** First word of each shell command segment to uses. */
  commands: Map<string, number>
  /** Every file was read to its end, inside the caps. Only a complete read may say "never used". */
  complete: boolean
  /** Files or folders that could not be opened or read. */
  unreadable: number
}

const add = (m: Map<string, number>, key: string, n: number): void => {
  if (!STAND_INS.has(key)) m.set(key, (m.get(key) ?? 0) + n)
}

/** True when the report says every file and folder was read to its end. */
export function isComplete(r: ReadReport): boolean {
  const s = r.skipped
  return (
    r.stoppedBy === null &&
    s.filesOverLimit + s.filesUnreadable + s.filesTruncated + s.foldersUnreadable + s.filesNotReached + s.filesStatFailed + s.foldersTooDeep + s.rootsLinked + s.rootsNotFolder === 0
  )
}

/** The counts of the whole history, from the session files one reader found. */
export function historyOf(sessions: SessionCounts[], report: ReadReport): HistoryCounts {
  const c: HistoryCounts = {
    sessions: 0,
    tools: new Map(),
    servers: new Map(),
    skills: new Map(),
    commands: new Map(),
    complete: isComplete(report),
    unreadable: report.skipped.filesUnreadable + report.skipped.filesStatFailed + report.skipped.foldersUnreadable,
  }
  for (const s of sessions) {
    if (s.kind === 'main') c.sessions++
    for (const [t, n] of Object.entries(s.tools)) add(c.tools, t, n)
    for (const [server, per] of Object.entries(s.mcp)) {
      for (const [t, n] of Object.entries(per)) {
        add(c.tools, `mcp__${server}__${t}`, n)
        add(c.servers, server, n)
      }
    }
    for (const [k, n] of Object.entries(s.skills ?? {})) add(c.skills, k, n)
    for (const [k, n] of Object.entries(s.commands ?? {})) add(c.commands, k, n)
  }
  return c
}

/**
 * Count what the history shows was used. `projectsDir` is `<home>/.claude/projects`. A folder that is not there gives zero
 * sessions and a complete read; one that cannot be listed or a file that cannot be read gives an incomplete read.
 */
export async function readHistory(projectsDir: string, now: () => number = Date.now): Promise<HistoryCounts> {
  const { sessions, report } = await readSessions({
    roots: [projectsDir],
    since: SINCE,
    until: UNTIL,
    limits: { maxFiles: MAX_FILES, timeBudgetMs: TIME_BUDGET_MS },
    now,
  })
  return historyOf(sessions, report)
}
