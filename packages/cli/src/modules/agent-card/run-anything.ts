/**
 * agent-card/run-anything.ts: which always-allow rules let any program run.
 *
 * A pure string classifier over one permission rule (no AST, no process). Classes:
 *   any-program      a launcher or wrapper followed by a wildcard, a leading wildcard, `Bash(*)`, or an eval flag
 *   project-scripts  a package manager `run` or a make-style runner followed by a wildcard
 *   one-script       a launcher plus one fixed script file (the agent may be able to edit that script)
 *   narrow           fixed words with no wildcard, or a wildcard on the short narrow list (commands that only look)
 *   wildcard         any other wildcard rule: the program may reach more than the rule says, so the cells it
 *                    could touch are "not judged" (a known network program or file reader names its cell)
 *   other            not a shell rule
 *
 * `droppedInAuto`: true = the vendor drops this rule in auto mode; false = it stays; null = not documented
 * (no label is printed, no cell is claimed from it).
 */
import type { AxisKey } from './axes.js'

export interface ParsedRule {
  tool: string
  /** The text inside the brackets, or null for a bare tool name. */
  spec: string | null
}

/** A cell an allow rule can reach in ways this classifier does not model (the cell is then "not judged", never "asks"). */
export type Unmodeled = 'write' | 'network' | 'files'

export type RuleClass = 'any-program' | 'project-scripts' | 'one-script' | 'narrow' | 'wildcard' | 'other'

export interface RuleClassification {
  raw: string
  tool: string | null
  spec: string | null
  class: RuleClass
  droppedInAuto: boolean | null
  /** For a wildcard rule: the one cell the program is known to reach; null = nothing known. */
  reaches: 'network' | 'files' | null
  /** Plain words for the screen. */
  why: string
  /** The cells this rule can open in a way the model does not cover (web tools, wide write or edit paths, tool servers). */
  unmodeled: Unmodeled[]
}

export function parseRule(raw: string): ParsedRule | null {
  const text = raw.trim()
  const m = /^([A-Za-z][A-Za-z0-9_]*)(?:\((.*)\))?$/s.exec(text)
  if (!m) return null
  let spec: string | null = m[2] ?? null
  // The old form `Bash(npm run:*)` means the same as `Bash(npm run *)`.
  if (spec !== null && spec.endsWith(':*')) spec = `${spec.slice(0, -2)} *`
  return { tool: m[1]!, spec }
}

/** Programs that run whatever code they are given. */
const LAUNCHERS = new Set([
  'python', 'python2', 'python3', 'node', 'nodejs', 'deno', 'bun', 'ruby', 'perl', 'php', 'lua', 'bash', 'sh', 'zsh', 'dash', 'fish',
  'pwsh', 'powershell', 'npx', 'pnpx', 'bunx', 'uvx', 'pipx',
])
/** Programs that run another program given after them. */
const WRAPPERS = new Set(['timeout', 'env', 'xargs', 'nice', 'nohup', 'sudo', 'time', 'command', 'exec', 'stdbuf', 'watch'])
/** Interpreter flags that run code given on the command line. */
const EVAL_FLAGS = new Set(['-c', '-e', '-E', '--eval', '--command', '-r', '-p'])
const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun'])
const PM_RUN = new Set(['run', 'run-script'])
const PM_EXEC = new Set(['exec', 'dlx', 'x'])
const SCRIPT_RUNNERS = new Set(['make', 'just', 'task', 'gmake'])
/** Programs that run other programs or code, whatever follows them. */
const RUN_ANYTHING = new Set(['awk', 'gawk', 'mawk', 'sed', 'ssh'])
/** Programs that run another program after one of these subcommands. */
const RUN_SUBCOMMANDS: Record<string, readonly string[]> = {
  docker: ['run', 'exec', 'compose'], podman: ['run', 'exec'], nerdctl: ['run', 'exec'], kubectl: ['run', 'exec'],
  uv: ['run', 'tool'], go: ['run'], cargo: ['run'],
  // Environment wrappers: whatever follows them is started with the wrapper's environment.
  devbox: ['run'], mise: ['exec'], direnv: ['exec'],
}
/** Programs that reach the network, and programs that read any file they are given. */
const NETWORK_PROGRAMS = new Set(['curl', 'wget', 'scp', 'sftp', 'rsync', 'nc', 'ncat', 'netcat'])
/** The git commands that talk to a remote. */
const GIT_NETWORK = new Set(['push', 'pull', 'fetch', 'clone', 'ls-remote', 'remote', 'submodule'])
const FILE_READERS = new Set(['cat', 'head', 'tail', 'less', 'more', 'grep', 'rg', 'cp', 'base64', 'strings', 'xxd', 'od'])
/** The short narrow list: commands that only look, with a wildcard (the program, then the first word after it). */
const NARROW_WILDCARD: readonly (readonly string[])[] = [
  ['ls'], ['pwd'], ['wc'], ['which'], ['whoami'], ['date'], ['echo'],
  ['git', 'status'], ['git', 'branch'], ['git', 'ls-files'], ['git', 'rev-parse'],
]
/** Package managers whose `test` runs the project's own test script (and `--node-options` runs any code). */
const PM_TEST = new Set(['test', 't', 'tst'])

const hasWildcard = (s: string): boolean => s.includes('*')
const base = (s: string): string => s.split('/').pop() ?? s

function result(
  raw: string, p: ParsedRule | null, cls: RuleClass, dropped: boolean | null, why: string, reaches: RuleClassification['reaches'] = null,
): RuleClassification {
  return { raw, tool: p?.tool ?? null, spec: p?.spec ?? null, class: cls, droppedInAuto: dropped, reaches, why, unmodeled: [] }
}

const WEB_TOOLS = new Set(['WebFetch', 'WebSearch'])
const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit'])
const READ_SEARCH_TOOLS = new Set(['Grep', 'Glob', 'LS', 'NotebookRead'])

/** A path rule that can name something outside the project: no path, a bare wildcard, `~`, `//absolute`, a drive letter or `..`. */
function reachesOutsideProject(spec: string | null): boolean {
  if (spec === null) return true
  const s = spec.trim()
  return s === '' || s === '*' || s === '**' || s.startsWith('~') || s.startsWith('//') || s.startsWith('\\') || /^[A-Za-z]:/.test(s) || s.split(/[\\/]/).includes('..')
}

/** The cells a non-shell allow rule can open without the model knowing how. */
function unmodeledCells(p: ParsedRule): Unmodeled[] {
  if (WEB_TOOLS.has(p.tool)) return ['network']
  if (WRITE_TOOLS.has(p.tool)) return reachesOutsideProject(p.spec) ? ['write'] : []
  if (READ_SEARCH_TOOLS.has(p.tool)) return reachesOutsideProject(p.spec) ? ['files'] : []
  // A tool server can read, write and go online as it likes: the model does not know what it does.
  if (p.tool.startsWith('mcp__')) return ['write', 'network', 'files']
  return []
}

function isNarrowWildcard(name: string, rest: readonly string[]): boolean {
  return NARROW_WILDCARD.some((words) => words[0] === name && (words.length === 1 || words[1] === rest[0]))
}

export function classifyRule(raw: string): RuleClassification {
  const p = parseRule(raw)
  if (!p) return result(raw, null, 'other', false, 'not a permission rule')
  if (p.tool === 'Agent' || p.tool === 'Monitor') {
    return result(raw, p, 'other', true, `an always-allow rule for ${p.tool}; auto mode drops it`)
  }
  if (p.tool !== 'Bash') {
    const r = result(raw, p, 'other', false, 'not a shell rule')
    r.unmodeled = unmodeledCells(p)
    if (r.unmodeled.length > 0) r.why = 'an allow rule for a tool this check does not model: the cells it can reach are not judged'
    return r
  }

  const spec = (p.spec ?? '').trim()
  if (spec === '' || /^\*+$/.test(spec)) return result(raw, p, 'any-program', true, 'runs any program')

  const tokens = spec.split(/\s+/)
  const first = tokens[0]!
  if (first.startsWith('*')) return result(raw, p, 'any-program', true, 'runs any program (the rule starts with a wildcard)')

  const name = base(first)
  // A wildcard inside the program name itself, such as python*.
  if (hasWildcard(first)) {
    const stem = name.replace(/\*.*$/, '')
    if (stem === 'git') return result(raw, p, 'any-program', null, 'runs any program (git can be told to start one)')
    if (LAUNCHERS.has(stem) || [...LAUNCHERS].some((l) => stem !== '' && l.startsWith(stem))) {
      return result(raw, p, 'any-program', true, 'runs any program (a wildcarded interpreter)')
    }
    return result(raw, p, 'wildcard', null, 'a wildcarded program name: which program runs is not fixed')
  }

  const rest = tokens.slice(1)
  const trailingWildcard = rest.length > 0 && hasWildcard(rest[rest.length - 1]!) && !/[\\/]/.test(rest[rest.length - 1]!)
  const onlyFlagsBeforeWildcard = rest.slice(0, -1).every((t) => t.startsWith('-') || /^\d+[smhd]?$/.test(t) || /^[A-Za-z_][A-Za-z0-9_]*=\S*$/.test(t))

  if (LAUNCHERS.has(name)) {
    if (rest.some((t) => EVAL_FLAGS.has(t)) && rest.some(hasWildcard)) {
      return result(raw, p, 'any-program', null, 'runs any program (an eval flag followed by a wildcard)')
    }
    if (trailingWildcard && onlyFlagsBeforeWildcard) return result(raw, p, 'any-program', true, 'runs any program (a launcher followed by a wildcard)')
    if (rest.some(hasWildcard)) return result(raw, p, 'wildcard', null, 'a wildcard inside a script path: which script runs is not fixed')
    if (rest.length > 0 && !rest[0]!.startsWith('-')) return result(raw, p, 'one-script', false, 'runs one script')
    return result(raw, p, 'narrow', false, 'fixed words')
  }

  if (WRAPPERS.has(name)) {
    if (rest.length === 0 || (trailingWildcard && onlyFlagsBeforeWildcard)) {
      return result(raw, p, 'any-program', true, 'runs any program (a wrapper followed by a wildcard)')
    }
  }

  if (PACKAGE_MANAGERS.has(name) && rest.length > 0) {
    const sub = rest[0]!
    // `npm test` with fixed words runs one project script; with a wildcard the options are free (`--node-options` runs any code).
    if (PM_TEST.has(sub) && rest.length === 1 && !hasWildcard(spec)) return result(raw, p, 'one-script', false, 'runs one script')
    if (rest.some(hasWildcard)) {
      if (PM_EXEC.has(sub)) return result(raw, p, 'any-program', null, 'runs any package program')
      if (PM_RUN.has(sub)) return result(raw, p, 'project-scripts', true, 'runs project scripts')
      // Any other package manager command with a wildcard (install, a script name, a wildcard itself) runs package code.
      if (!isNarrowWildcard(name, rest)) return result(raw, p, 'any-program', null, 'runs package code (install scripts or project scripts)')
    }
  }

  if (SCRIPT_RUNNERS.has(name) && rest.some(hasWildcard)) return result(raw, p, 'project-scripts', null, 'runs project scripts')

  // No wildcard: the rule names exact words.
  if (!hasWildcard(spec)) return result(raw, p, 'narrow', false, 'fixed words')

  // A wildcard, so what runs is not fixed. Known runners run any program.
  const subs = RUN_SUBCOMMANDS[name]
  if (RUN_ANYTHING.has(name) || (subs !== undefined && rest.length > 0 && subs.includes(rest[0]!))) {
    return result(raw, p, 'any-program', null, 'runs any program (a program runner followed by a wildcard)')
  }
  if (name === 'find' && rest.some((t) => ['-exec', '-execdir', '-ok', '-okdir'].includes(t))) {
    return result(raw, p, 'any-program', null, 'runs any program (find -exec)')
  }
  if (name === 'git' && rest.includes('-c')) return result(raw, p, 'any-program', null, 'runs any program (git -c can set a program to run)')
  // Git with a wildcard or an option where the command should be: any git command, and git can start programs (core.fsmonitor, aliases).
  if (name === 'git' && (rest.length === 0 || hasWildcard(rest[0]!) || rest[0]!.startsWith('-'))) {
    return result(raw, p, 'any-program', null, 'runs any program (any git command, and git can be set to start a program)')
  }

  if (isNarrowWildcard(name, rest)) return result(raw, p, 'narrow', false, 'a command that only looks')
  if (NETWORK_PROGRAMS.has(name) || (name === 'git' && GIT_NETWORK.has(rest[0] ?? ''))) return result(raw, p, 'wildcard', null, 'reaches the network with whatever the wildcard allows', 'network')
  if (FILE_READERS.has(name)) return result(raw, p, 'wildcard', null, 'reads any file the wildcard allows', 'files')
  return result(raw, p, 'wildcard', null, 'a wildcard: what it can reach is not fixed')
}

/** A program whose fixed words are bounded: it only looks, reads files, goes online, or is git. Anything else is not modeled. */
const KNOWN_FIXED_COMMANDS = (name: string): boolean =>
  NARROW_WILDCARD.some((w) => w[0] === name) || FILE_READERS.has(name) || NETWORK_PROGRAMS.has(name) || name === 'git'

/** How far one rule reaches on one axis: open = anywhere, limited = somewhere not fixed by the rule, none = nothing it can name. */
export type AxisReach = 'open' | 'limited' | 'none'

const reachOf = (run: AxisReach, write: AxisReach, network: AxisReach, files: AxisReach): Record<AxisKey, AxisReach> => ({
  runPrograms: run, writeOutsideProject: write, network, readKeyFiles: files,
})
const REACH_NONE = reachOf('none', 'none', 'none', 'none')

/**
 * What one allow rule reaches on each of the four axes. For drift and other before/after checks, so a new
 * network command, or a wider write path, is seen on its own axis and not only as "runs any program".
 * Pure string work; a rule that cannot be read reaches nothing it can name.
 */
export function ruleReach(raw: string): Record<AxisKey, AxisReach> {
  const c = classifyRule(raw)
  if (c.tool === null) return { ...REACH_NONE }
  if (c.tool !== 'Bash') {
    const open = c.spec === null || /^\*+$/.test(c.spec.trim())
    const level = (tag: Unmodeled): AxisReach => (c.unmodeled.includes(tag) ? (open && !c.tool!.startsWith('mcp__') ? 'open' : 'limited') : 'none')
    return reachOf('none', level('write'), level('network'), level('files'))
  }
  switch (c.class) {
    case 'any-program': return reachOf('open', 'open', 'open', 'open')
    case 'project-scripts': return reachOf('open', 'limited', 'limited', 'limited')
    case 'one-script': return reachOf('limited', 'limited', 'limited', 'limited')
    case 'wildcard':
      if (c.reaches === 'network') return reachOf('limited', 'limited', 'open', 'limited')
      if (c.reaches === 'files') return reachOf('none', 'none', 'none', 'open')
      return reachOf('limited', 'limited', 'limited', 'limited')
    case 'narrow': {
      // Fixed words: a command that goes online or reads files still reaches that axis, in a limited way.
      const words = (c.spec ?? '').trim().split(/\s+/)
      // A program given by path is a project file that can do anything.
      if ((words[0] ?? '').includes('/')) return reachOf('limited', 'limited', 'limited', 'limited')
      const name = base(words[0] ?? '')
      // Only a command the check knows only looks, or reads, or goes online, is bounded by its words; any other program (an
      // interpreter, a package script, a build tool, ssh) can do anything with them.
      if (!KNOWN_FIXED_COMMANDS(name)) return reachOf('limited', 'limited', 'limited', 'limited')
      const goesOnline = NETWORK_PROGRAMS.has(name) || (name === 'git' && GIT_NETWORK.has(words[1] ?? ''))
      return reachOf('none', 'none', goesOnline ? 'limited' : 'none', FILE_READERS.has(name) && !goesOnline ? 'limited' : 'none')
    }
    default: return { ...REACH_NONE }
  }
}
