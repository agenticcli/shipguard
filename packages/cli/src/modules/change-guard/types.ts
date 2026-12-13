/**
 * change-guard/types.ts: the facts the lock is made from, and the shapes the lock and the change report use.
 *
 * `SetupFacts` is what the resolvers hand over: names, values and hashes of settings content only. It has no field for a
 * secret value, a key-file content or project source, so none can reach the lock file. Rule text is never stored, and a
 * plain hash of rule text or of any other content is never stored either: every hash that reaches the lock file is
 * re-keyed with a random per-machine key kept in its own file beside the lock (entries.ts), so the lock file alone cannot
 * be used to confirm a guess at a short secret inside a rule.
 */

import { AXIS_KEYS, type AxisKey, type CellValue } from '../agent-card/axes.js'
export { AXIS_KEYS }
export type { AxisKey, CellValue }

/** The part of an agent-card cell the lock keeps (no sources). */
export interface CellFacts {
  /** null only when judged is false. */
  value: CellValue | null
  judged: boolean
  sandboxed: boolean
}

export type Scope = 'user' | 'project'

/** One permission rule. `runsAnything` is the run-anything classifier's answer (launcher + wildcard, bare tool name, eval flag). */
export interface RuleFact {
  rule: string
  runsAnything: boolean
}

export interface AllowRuleFact extends RuleFact {
  scope: Scope
}

/** How a launch pins what it runs. */
export type Pinned = 'exact' | 'digest' | 'sha' | 'floating' | 'n/a'

export interface SecretFact {
  /** The variable or header NAME. Never the value. */
  name: string
  /** literal = the value is typed into the settings file; reference = a variable reference such as ${NAME}. */
  form: 'literal' | 'reference'
}

export interface ServerFacts {
  name: string
  scope: Scope
  /** npx, uvx, pipx, docker, git, local-script, opaque, or http-remote (a remote server: nothing is started locally). */
  launchKind: string
  pkg: string | null
  versionText: string | null
  pinned: Pinned
  /** Hash of the launch (command, arguments, package, URL) WITHOUT the version spec. */
  shapeSha256: string
  remoteHost: string | null
  secrets: SecretFact[]
  autoApprove: boolean
}

export interface HookFacts {
  /** Stable name chosen by the resolver (for example the event and its position). */
  id: string
  scope: Scope
  event: string
  commandSha256: string
  /** The command downloads something and pipes it into a shell. */
  fetchPipe: boolean
}

export interface PluginFacts {
  name: string
  scope: Scope
  version: string | null
  /** Hash of the whole plugin folder as the resolver read it; null when it could not be hashed. */
  contentSha256: string | null
  /** Hashes of every hook command the plugin adds. */
  hookSha256s: string[]
}

export interface SkillFacts {
  name: string
  scope: Scope
  /** Hash of the skill's script files; null when it ships none. */
  scriptSha256: string | null
  allowedTools: RuleFact[]
}

export interface InstructionFileFacts {
  path: string
  sha256: string
}

export type SettingValue = string | boolean | null

export interface AgentFacts {
  /** For example claude-code or codex. */
  id: string
  version: string | null
  /** The starting mode as the agent names it; null when it depends on something not on disk. */
  mode: string | null
  cells: Record<AxisKey, CellFacts>
  allowRules: AllowRuleFact[]
  denyRules: string[]
  /**
   * The settings layer of each deny rule, same order as `denyRules` (project, project-local, user, managed...). Left out or
   * short = the layer is not known: a rule written with a single leading "/" is then not placed and closes nothing.
   */
  denyLayers?: string[]
  /** Settings that widen or narrow what the agent can do (the ranked ones are in settings.ts). Key path -> value; null = key absent. */
  settings: Record<string, SettingValue>
  servers: ServerFacts[]
  hooks: HookFacts[]
  plugins: PluginFacts[]
  skills: SkillFacts[]
  instructionFiles: InstructionFileFacts[]
}

export interface SetupFacts {
  agents: AgentFacts[]
  /** The project folder these facts were read for (absolute path); leave out when only the user level was read. Never stored: only a keyed hash of it names the baseline. */
  project?: string
}

// ---------------------------------------------------------------------------
// The lock

export type EntryKind = 'agent' | 'cell' | 'setting' | 'allow' | 'deny' | 'server' | 'hook' | 'plugin' | 'skill' | 'instruction'
export const ENTRY_KINDS: readonly EntryKind[] = ['agent', 'cell', 'setting', 'allow', 'deny', 'server', 'hook', 'plugin', 'skill', 'instruction']

export type AttrValue = string | boolean | null | string[]

export interface LockEntry {
  /** `<agent>|<scope>|<kind>|<name>` style identity. An allow rule is named by the keyed hash of its text. */
  key: string
  kind: EntryKind
  attrs: Record<string, AttrValue>
  /** In memory only, never written to the lock: the readable text of an entry named by a hash (an allow rule). */
  label?: string
}

export const LOCK_SCHEMA = 'shipguard-agent-lock/3'

/** What was approved for one project (or for the user level alone). */
export interface ProjectBaseline {
  approvedAt: string
  entries: LockEntry[]
}

/** The most baselines one lock keeps; approving another project drops the oldest approval. */
export const MAX_PROJECTS = 50

export interface LockBody {
  schema: typeof LOCK_SCHEMA
  scannerVersion: string
  /** Keyed hash of a fixed word: tells a replaced key file apart from a project that was never approved. */
  keyCheck: string
  /** Keyed hash of the project folder -> its baseline, so switching projects never compares two different setups. */
  projects: Record<string, ProjectBaseline>
}

export interface LockFile extends LockBody {
  /** sha256 over the body above (stable key order). Detects an accidental or hand edit; it is not a signature, and the body holds only keyed hashes. */
  lockSha256: string
}

// ---------------------------------------------------------------------------
// The change report

/**
 * Headlines: new-way-to-run (code), new-secret (handed over), new-network (target), wider (autonomy).
 * Quiet (rolled into a count): quiet-edit (text or other harmless edits), quiet-version (version moves with the same launch),
 * quiet-narrower (narrow additions, removals and narrowing).
 */
export type ChangeClass = 'new-way-to-run' | 'new-secret' | 'new-network' | 'wider' | 'quiet-edit' | 'quiet-version' | 'quiet-narrower'

export interface Change {
  key: string
  kind: EntryKind
  change: 'new' | 'removed' | 'changed'
  class: ChangeClass
  headline: boolean
  /** The value in the approved lock (null when the thing is new). */
  old: string | null
  /** The value now (null when the thing is gone). */
  new: string | null
  /** One plain line that names the thing and carries old and new, for example `github server: version 1.2.0, now none`. */
  text: string
}

export interface CellChange {
  agent: string
  axis: AxisKey
  old: string
  new: string
  widened: boolean
  text: string
}

export interface ChangeReport {
  /** quiet = nothing differs at all; quiet-changes = only roll-up items differ; headlines = at least one headline or a widened cell. */
  state: 'quiet' | 'quiet-changes' | 'headlines'
  approvedAt: string
  headlines: Change[]
  quiet: { count: number; items: Change[] }
  cellChanges: CellChange[]
  /** Items in the lock that are the same now (cells not counted). */
  unchanged: number
  /** Items in the setup now (cells not counted). */
  surfaces: number
}
