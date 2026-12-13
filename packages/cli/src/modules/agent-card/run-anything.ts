/**
 * agent-card/run-anything.ts: which always-allow rules let any program run.
 *
 * A pure string classifier over one permission rule (no AST, no process). Classes:
 *   any-program      a launcher or wrapper followed by a wildcard, a leading wildcard, `Bash(*)`, or an eval flag
 *   project-scripts  a package manager `run` or a make-style runner followed by a wildcard
 *   one-script       a launcher plus one fixed script file (the agent may be able to edit that script)
 *   narrow           everything else that is a shell rule with fixed words
 *   other            not a shell rule
 *
 * `droppedInAuto`: true = the vendor drops this rule in auto mode; false = it stays; null = not documented
 * (no label is printed, no cell is claimed from it).
 */

export interface ParsedRule {
  tool: string
  /** The text inside the brackets, or null for a bare tool name. */
  spec: string | null
}

export type RuleClass = 'any-program' | 'project-scripts' | 'one-script' | 'narrow' | 'other'

export interface RuleClassification {
  raw: string
  tool: string | null
  spec: string | null
  class: RuleClass
  droppedInAuto: boolean | null
  /** Plain words for the screen. */
  why: string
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

const hasWildcard = (s: string): boolean => s.includes('*')
const base = (s: string): string => s.split('/').pop() ?? s

function result(raw: string, p: ParsedRule | null, cls: RuleClass, dropped: boolean | null, why: string): RuleClassification {
  return { raw, tool: p?.tool ?? null, spec: p?.spec ?? null, class: cls, droppedInAuto: dropped, why }
}

export function classifyRule(raw: string): RuleClassification {
  const p = parseRule(raw)
  if (!p) return result(raw, null, 'other', false, 'not a permission rule')
  if (p.tool === 'Agent' || p.tool === 'Monitor') {
    return result(raw, p, 'other', true, `an always-allow rule for ${p.tool}; auto mode drops it`)
  }
  if (p.tool !== 'Bash') return result(raw, p, 'other', false, 'not a shell rule')

  const spec = (p.spec ?? '').trim()
  if (spec === '' || /^\*+$/.test(spec)) return result(raw, p, 'any-program', true, 'runs any program')

  const tokens = spec.split(/\s+/)
  const first = tokens[0]!
  if (first.startsWith('*')) return result(raw, p, 'any-program', true, 'runs any program (the rule starts with a wildcard)')

  const name = base(first)
  // A wildcard inside the program name itself, such as python*.
  if (hasWildcard(first)) {
    const stem = name.replace(/\*.*$/, '')
    if (LAUNCHERS.has(stem) || [...LAUNCHERS].some((l) => stem !== '' && l.startsWith(stem))) {
      return result(raw, p, 'any-program', true, 'runs any program (a wildcarded interpreter)')
    }
    return result(raw, p, 'narrow', null, 'a wildcarded program name')
  }

  const rest = tokens.slice(1)
  const trailingWildcard = rest.length > 0 && hasWildcard(rest[rest.length - 1]!) && !/[\\/]/.test(rest[rest.length - 1]!)
  const onlyFlagsBeforeWildcard = rest.slice(0, -1).every((t) => t.startsWith('-') || /^\d+[smhd]?$/.test(t))

  if (LAUNCHERS.has(name)) {
    if (rest.some((t) => EVAL_FLAGS.has(t)) && rest.some(hasWildcard)) {
      return result(raw, p, 'any-program', null, 'runs any program (an eval flag followed by a wildcard)')
    }
    if (trailingWildcard && onlyFlagsBeforeWildcard) return result(raw, p, 'any-program', true, 'runs any program (a launcher followed by a wildcard)')
    if (rest.some(hasWildcard)) return result(raw, p, 'narrow', null, 'a wildcard inside a script path')
    if (rest.length > 0 && !rest[0]!.startsWith('-')) return result(raw, p, 'one-script', false, 'runs one script')
    return result(raw, p, 'narrow', false, 'fixed words')
  }

  if (WRAPPERS.has(name)) {
    if (rest.length === 0 || (trailingWildcard && onlyFlagsBeforeWildcard)) {
      return result(raw, p, 'any-program', true, 'runs any program (a wrapper followed by a wildcard)')
    }
    return result(raw, p, 'narrow', false, 'fixed words')
  }

  if (PACKAGE_MANAGERS.has(name) && rest.length > 0) {
    const sub = rest[0]!
    if (PM_EXEC.has(sub) && rest.some(hasWildcard)) return result(raw, p, 'any-program', null, 'runs any package program')
    if (PM_RUN.has(sub) && rest.some(hasWildcard)) return result(raw, p, 'project-scripts', true, 'runs project scripts')
    return result(raw, p, 'narrow', false, 'fixed words')
  }

  if (SCRIPT_RUNNERS.has(name) && rest.some(hasWildcard)) return result(raw, p, 'project-scripts', null, 'runs project scripts')

  return result(raw, p, 'narrow', false, 'fixed words')
}
