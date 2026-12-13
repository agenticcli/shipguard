/**
 * agent-card/facts/table.ts: the fact table. One line per simple fact; the runner (table-run.ts) reads it.
 *
 * Four shapes cover most facts:
 *   value    one setting: a boolean, a plain word or a whole number, by file precedence (first file that sets it decides)
 *   keys     the names of the keys at a path (never their values); `:none` when every file was read and there are none
 *   anyItem  "true" when any entry passes the line's test, "false" only when every entry was read and none passes
 *   stat     a file exists ('exists') or is readable by group or others ('mode-open'); from metadata only
 *
 * A line holds no judgment: no severity, no fix wording, no paid threshold. Which value is bad lives in the served rows.
 * `bad` and `good` are small sample inputs for the generic table test: the bad one gives `expect` (default "true"), the
 * good one does not.
 *
 * Lines live in one file per area under ./table/ so area work never edits the same file.
 */
import type { ClaudeLayerName } from '../mode.js'
import type { AgentId } from './inputs.js'

/**
 * Where a line reads from.
 *   claude    Claude Code settings files (`layers` narrows which ones)
 *   codex     Codex config.toml files (`layers` narrows which ones)
 *   servers   every tool server entry, both agents, all scopes (`agent` narrows); an entry is the item
 *   hooks     every hook entry; the hook object plus `event` and `matcher` is the item
 *   markdown  skill, sub-agent and command files; front matter fields plus `kind` is the item (`mdKind` narrows)
 *   claudeJson  `~/.claude.json` (home only)
 *   path      a file by path: `~/...` is in the home folder, anything else is inside the project
 */
export type Source = 'claude' | 'codex' | 'servers' | 'hooks' | 'markdown' | 'claudeJson' | 'path'

export type Op = 'value' | 'keys' | 'anyItem' | 'stat'

/** What a test is given next to the value: the entry's name, the whole entry, and where it was declared. */
export interface ItemContext {
  key?: string
  item?: Record<string, unknown>
  scope?: string
  agent?: string
  /** markdown source: the file body (memory only). */
  body?: string
}

/** A test on one value: true = passes, false = does not, null = cannot be judged (makes the list incomplete). */
export type ItemTest = (v: unknown, ctx: ItemContext) => boolean | null

/** Sample inputs for the generic test, by source. */
export type Sample =
  | { settings: Record<string, unknown>; layer?: ClaudeLayerName }
  | { toml: Record<string, unknown>; layer?: 'user' | 'project' }
  | { servers: Record<string, Record<string, unknown>>; agent?: AgentId }
  | { hooks: Record<string, unknown>; agent?: AgentId }
  | { markdown: string; mdKind?: 'skill' | 'agent' | 'command' }
  | { claudeJson: Record<string, unknown> }
  | { file: 'missing' | number }

export interface TableLine {
  /** The fact key (dotted, area prefix first: mcp. hook. trust. instr. perm. net. sandbox. sub. plugin. skill. key.). */
  fact: string
  /** Fact kind; `fact` unless the line re-emits a vendor setting under its own name. */
  kind?: 'fact' | 'setting'
  source: Source
  /** Settings sources: which files count. Default: all. */
  layers?: readonly string[]
  /** Item sources: which agent. Default: both. */
  agent?: AgentId
  /** markdown source: which kind of file. Default: all. */
  mdKind?: 'skill' | 'agent' | 'command'
  /** Settings sources: the path from the file root. Item sources: the path inside each item ([] = the whole item). path source: the file. */
  path: readonly string[] | string
  /** Several paths tried in order (an old and a new spelling); the first one present decides. */
  altPaths?: readonly (readonly string[])[]
  op: Op
  /** anyItem: the test each entry is put to. stat: 'exists' or 'mode-open'. */
  test?: ItemTest | 'exists' | 'mode-open'
  /** value: what an unset value reads as when every file was read (the vendor default). Absent = no fact when unset. */
  unset?: string
  /** value: change the read value before it is emitted (for example lower case). Must return a plain word or null. */
  map?: (v: unknown) => string | null
  bad: Sample
  good: Sample
  /** The value the bad sample gives. Default "true". */
  expect?: string
}
