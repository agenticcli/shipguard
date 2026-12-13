/**
 * agent-card/axes.ts: the shared types of the agent reach map and the four-axis cell words.
 *
 * The shapes follow packages/cli/schema/agent-reach.json exactly. Every per-agent resolver
 * (Claude Code today, Codex next) imports its types from this file only.
 *
 *  - A cell word is one of "none", "asks", "a model decides", "silent". "sandboxed" is a flag on the cell.
 *  - "not judged" is `value: null` with `judged: false`.
 *  - Resolvers are pure functions over file contents and a version. The only input/output is the
 *    injectable `ReachReader` below; nothing here prints, starts a process or opens a socket.
 */

export const CELL_VALUES = ['none', 'asks', 'a model decides', 'silent'] as const
export type CellValue = (typeof CELL_VALUES)[number]

/** How open each word is: the cell of an axis shows the most open outcome. */
const OPENNESS: Record<CellValue, number> = { none: 0, asks: 1, 'a model decides': 2, silent: 3 }

export function mostOpen(values: readonly CellValue[]): CellValue | null {
  let best: CellValue | null = null
  for (const v of values) if (best === null || OPENNESS[v] > OPENNESS[best]) best = v
  return best
}

export type Layer =
  | 'managed' | 'command-line' | 'project-local' | 'project' | 'profile' | 'user' | 'system' | 'built-in'

export interface Source {
  layer: Layer
  /** The file as a person would write it (for example ~/.claude/settings.json); null for the built-in layer. */
  file: string | null
  /** Key path (permissions.defaultMode) or a rule such as Bash(python3 *). */
  setting: string
  /** The configured value, only when it is not a secret. */
  value?: string
  /** true when the agent ignores this value here. */
  ignored?: boolean
}

export interface VersionScope {
  from: string | null
  before: string | null
}

export interface VersionInfo {
  value: string | null
  source: 'install-link' | 'package-file' | 'unknown'
}

export interface ModeAlternative {
  value: string
  when: string
  versionScope?: VersionScope
}

export interface Mode {
  value: string | null
  kind: 'starting'
  sources: Source[]
  alternatives?: ModeAlternative[]
}

export type AxisKey = 'runPrograms' | 'writeOutsideProject' | 'network' | 'readKeyFiles'
export const AXIS_KEYS: readonly AxisKey[] = ['runPrograms', 'writeOutsideProject', 'network', 'readKeyFiles']

export type Counts = Partial<Record<CellValue, number>>

export interface Cell {
  value: CellValue | null
  judged: boolean
  sandboxed: boolean
  sources: Source[]
  /** Only for readKeyFiles. Only values with at least one file are present. */
  counts?: Counts
}

export type Axes = Record<AxisKey, Cell>

export type ManagedLayer = 'read' | 'none-found' | 'not-visible'

/** One entry of `agentReach.agents` (schema definition `agent`). */
export interface AgentReachEntry {
  id: string
  version: VersionInfo
  mode: Mode
  axes: Axes
  managedLayer: ManagedLayer
}

export function judgedCell(value: CellValue, sources: Source[], opts: { sandboxed?: boolean; counts?: Counts } = {}): Cell {
  const cell: Cell = { value, judged: true, sandboxed: opts.sandboxed === true, sources }
  if (opts.counts) cell.counts = opts.counts
  return cell
}

export function notJudgedCell(sources: Source[], sandboxed = false): Cell {
  return { value: null, judged: false, sandboxed, sources }
}

// ---------------------------------------------------------------------------------------------
// The one injectable reader
// ---------------------------------------------------------------------------------------------

export type TextRead =
  | { state: 'ok'; text: string }
  | { state: 'missing' }
  | { state: 'symlink' }
  | { state: 'unreadable'; why: string }

/**
 * The only way a resolver touches the machine. Tests pass an in-memory reader; the CLI passes `fsReader`
 * (reader.ts). `readLink` returns the link target of a symbolic link and never follows it, or null.
 */
export interface ReachReader {
  readText(absPath: string): TextRead
  readLink(absPath: string): string | null
}

/**
 * The first folder between the project root and `absPath` that is a link (project-relative), or null.
 * Any link counts, not only one that leaves the project: a link inside the project can point at another link.
 * The last part of the path is not checked here (the reader refuses a link there itself).
 */
export function linkedParentFolder(reader: ReachReader, projectRoot: string, absPath: string): string | null {
  const root = projectRoot.replace(/\/+$/, '')
  if (!absPath.startsWith(`${root}/`)) return null
  const parts = absPath.slice(root.length + 1).split('/')
  for (let i = 1; i < parts.length; i++) {
    const rel = parts.slice(0, i).join('/')
    if (reader.readLink(`${root}/${rel}`) !== null) return rel
  }
  return null
}

/** Read a project file; a link anywhere in the folders above it is never followed: it reads as a link (not judged). */
export function readInsideProject(reader: ReachReader, projectRoot: string, absPath: string): TextRead {
  return linkedParentFolder(reader, projectRoot, absPath) !== null ? { state: 'symlink' } : reader.readText(absPath)
}

/** A file that usually holds keys, as found on this machine (names and place only; never contents). */
export interface KeyFileRef {
  /** Absolute path. */
  path: string
  where: 'project' | 'home'
}

export interface ResolveContext {
  /** Absolute home folder. */
  home: string
  /** Absolute project root (the working directory of the agent). */
  projectRoot: string
  platform: NodeJS.Platform
  /** When given, readKeyFiles is computed per file and carries counts. */
  keyFiles?: readonly KeyFileRef[]
}

/**
 * What a resolver returns: the schema entry plus the extra facts the doors and output streams read.
 * `facts` is resolver-specific; the entry is the part printed in `agentReach`.
 */
export interface Resolution<Facts = unknown> {
  entry: AgentReachEntry
  facts: Facts
}

/** The interface every per-agent resolver implements. */
export interface Resolver<Facts = unknown> {
  /** For example claude-code or codex. */
  readonly id: string
  resolve(reader: ReachReader, ctx: ResolveContext): Resolution<Facts>
}
