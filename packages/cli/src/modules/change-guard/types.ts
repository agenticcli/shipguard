/**
 * change-guard/types.ts: the facts the lock is made from, and the shapes it and the change report use.
 *
 * `SetupFacts` is what the resolvers hand over: names, values and hashes of settings content only. It has no field for a
 * secret value, a key-file content or project source, so none can reach the lock file. Hashes are computed by the caller
 * (a hash of a secret is never stored).
 */

export type CellValue = 'none' | 'asks' | 'a model decides' | 'silent'
export type Axis = 'runPrograms' | 'writeOutsideProject' | 'network' | 'readKeyFiles'
export const AXES: readonly Axis[] = ['runPrograms', 'writeOutsideProject', 'network', 'readKeyFiles']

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
export type HostClass = 'public' | 'private' | 'localhost' | 'raw-ip'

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
  /** Hash of the whole normalized definition (shape + version + environment + headers). */
  defSha256: string
  remoteHost: string | null
  hostClass: HostClass | null
  scheme: 'https' | 'http' | null
  secrets: SecretFact[]
  autoApprove: boolean
  /** Tools the server is pre-approved for: a list of names, '*' for all, null when none are declared. */
  toolsAllowed: string[] | '*' | null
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
  /** Hashes of every program file the plugin ships (bin folder). */
  binSha256s: string[]
  /** The plugin runs a command to produce its content: its output varies per run. */
  commandSource: boolean
  autoUpdate: boolean
  marketplaceRef: string | null
}

export interface SkillFacts {
  name: string
  scope: Scope
  /** Hash of the skill's script files; null when it ships none. */
  scriptSha256: string | null
  /** Hash of the skill's text. */
  contentSha256: string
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
  cells: Record<Axis, CellFacts>
  allowRules: AllowRuleFact[]
  denyRules: string[]
  /** Settings that widen or narrow what the agent can do (see settings.ts for the ones that are ranked). Key path -> value; null = key absent. */
  settings: Record<string, SettingValue>
  servers: ServerFacts[]
  hooks: HookFacts[]
  plugins: PluginFacts[]
  skills: SkillFacts[]
  instructionFiles: InstructionFileFacts[]
}

export interface SetupFacts {
  agents: AgentFacts[]
}

// ---------------------------------------------------------------------------
// The lock

export type EntryKind = 'agent' | 'cell' | 'setting' | 'allow' | 'deny' | 'server' | 'hook' | 'plugin' | 'skill' | 'instruction'
export const ENTRY_KINDS: readonly EntryKind[] = ['agent', 'cell', 'setting', 'allow', 'deny', 'server', 'hook', 'plugin', 'skill', 'instruction']

export type AttrValue = string | boolean | null | string[]

export interface LockEntry {
  /** `<agent>|<scope>|<kind>|<name>` style identity. */
  key: string
  kind: EntryKind
  attrs: Record<string, AttrValue>
}

export const LOCK_SCHEMA = 'shipguard-agent-lock/1'

export interface LockBody {
  schema: typeof LOCK_SCHEMA
  approvedAt: string
  scannerVersion: string
  entries: LockEntry[]
}

export interface LockFile extends LockBody {
  /** sha256 over the body above (stable key order). Detects an accidental or hand edit; it is not a signature. */
  lockSha256: string
}

// ---------------------------------------------------------------------------
// The change report

/** R5-90..93 are headlines; R5-94..96 roll into the quiet count. */
export type ChangeClass = 'R5-90' | 'R5-91' | 'R5-92' | 'R5-93' | 'R5-94' | 'R5-95' | 'R5-96'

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
  axis: Axis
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
  /** Items in the lock (cells not counted). */
  surfaces: number
}
