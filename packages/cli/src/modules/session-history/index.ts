/**
 * modules/session-history: a weekly look-back over the coding agent's LOCAL session files. Not live watching.
 * Not wired into any command and not in the module registry: a caller (a later weekly command, behind its own consent) uses
 * these three functions. Deterministic and local: no model, no network call, nothing written to disk.
 *
 *   readSessions({ roots, since, until })  stream the session files, return counts per file (names, counts, dates only)
 *   summarizeWeek(sessions, setupFacts)    join the counts with the setup the `agents` command knows
 *   compareWeeks(thisWeek, lastWeek)       new, gone, up, down or same, per measure
 */
export { readSessions, DEFAULT_LIMITS } from './read.js'
export { summarizeWeek, compareWeeks } from './summary.js'
export { readCodexSessions } from './codex.js'
export { fsReader } from './reader.js'
export type { SessionReader, DirEntry, EntryKind, LineStep, LineCaps } from './reader.js'
export type {
  ReadOptions, ReadResult, ReadReport, ReadSkipped, ReadLimits, SessionCounts, HookDenialCount, HookErrorCount, SetupFacts, WeekSummary,
  WeekComparison, ScalarChange, KeyedChange, Change, NamedCount, DayCount, CodexRead, DateKey,
} from './types.js'
