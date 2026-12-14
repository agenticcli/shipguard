/**
 * agent-card/facts/inputs.ts: everything the agent fact producers read, gathered once (build-inputs.ts).
 *
 * Raw parsed entries are kept in memory only while the facts are made: no producer passes a value on, only plain facts
 * (names, yes/no, a word or a number that pass `plainValue`). Every list says whether it was read in full (`complete`):
 * a producer may say "false" or ":none" only for a complete list, and "true" whenever a hit is seen.
 *
 * Home-folder files are in here only when the person said yes to reading the home folder: the reader the builder is given
 * answers "unreadable" for every home path otherwise, so those sources come back incomplete, never empty.
 */
import type { PlainFact } from '../../fact-rows/index.js'
import type { ReachReader } from '../axes.js'
import type { ClaudeLayers } from '../mode.js'
import type { CodexLayers } from '../resolve-codex.js'
import type { Frontmatter } from '../depth-common.js'

export type AgentId = 'claude-code' | 'codex'
/** Where an entry was declared. `local` is Claude Code's per-project entry in `~/.claude.json`. */
export type Scope = 'project' | 'local' | 'user' | 'managed' | 'system'

/** One tool server entry as written. `entry` is the parsed object (memory only; never printed, never put in a fact). */
export interface RawServer {
  agent: AgentId
  scope: Scope
  /** The file as a person would write it (for example `.mcp.json`, `~/.claude.json`). */
  file: string
  name: string
  entry: Record<string, unknown>
}

/** One hook entry as written. Claude Code: `hooks.<event>[].hooks[]`; Codex: `hooks.json` or `[hooks]` in config.toml. */
export interface RawHook {
  agent: AgentId
  scope: 'project' | 'local' | 'user' | 'managed'
  file: string
  event: string
  /** The group's matcher text, or null when the group has none. */
  matcher: string | null
  /** The hook object itself (`type`, `command`, `url`, `timeout`, `onFailure`, ...). Memory only. */
  hook: Record<string, unknown>
  /** Codex hooks a person can trust (user and project files): the file's full path and the hook's place in it. Memory only. */
  slot?: { abs: string; group: number; handler: number }
}

/** A markdown file with front matter: a skill (`SKILL.md`), a sub-agent or a command file. */
export interface RawMarkdown {
  kind: 'skill' | 'agent' | 'command'
  agent: AgentId
  scope: 'project' | 'user'
  /** The file as a person would write it. */
  file: string
  /** Absolute path (for `lstat`-only checks next to it; never printed). */
  abs: string
  fm: Frontmatter
  /** The body after the front matter. Memory only. */
  body: string
}

/** A list read from several files, and whether every one of them was read in full. */
export interface ReadList<T> {
  items: T[]
  complete: boolean
}

export interface FactInputs {
  projectRoot: string
  home: string
  platform: NodeJS.Platform
  /** true when the person said yes to reading the home folder. */
  homeRead: boolean
  /** The consent-bounded reader: never follows a link; outside the project it answers "unreadable" without a yes. */
  reader: ReachReader
  /** File mode bits from `lstat` (no link followed, no content read), or null when not allowed or not known. */
  lstatMode: (absPath: string) => number | null
  /** Claude Code settings files, highest precedence first (managed, project-local, project, user). Empty when not read. */
  claudeLayers: ClaudeLayers
  /** Codex config files, or null when not read. */
  codexLayers: CodexLayers | null
  /**
   * The parts of `~/.claude.json` the facts use, nothing else: its top-level plain values (strings, numbers, booleans,
   * lists of those) and, under `project`, this project's entry without its server list. The rest of the parsed file
   * (history, other projects) is dropped as soon as it is read. null when missing; `claudeJsonRead` false when it could
   * not be read.
   */
  claudeJson: Record<string, unknown> | null
  claudeJsonRead: boolean
  /** `~/.claude.json` shows the trust prompt accepted for the whole disk, the temp folder or the home folder. */
  claudeBroadTrust?: boolean
  servers: ReadList<RawServer>
  hooks: ReadList<RawHook>
  /** Skill, sub-agent and command files of both scopes. */
  markdown: ReadList<RawMarkdown>
  /** The `PATH` text of this run (never printed), or null when not set. */
  pathEnv: string | null
  /** Agent versions read from the install (never by running the agent); null when not known. */
  versions: { 'claude-code': string | null; codex: string | null }
}

/** One hand-coded fact producer: inputs in, plain facts out. Pure; reads only through `reader` and `lstatMode`. */
export type FactProducer = (i: FactInputs) => PlainFact[]
