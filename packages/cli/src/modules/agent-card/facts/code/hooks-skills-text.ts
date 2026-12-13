/** Text patterns for hook commands and skill bodies. Pure: strings in, yes/no out. Nothing here is ever printed. */
import { fetchesAndRuns, splitWords } from '../../launch-forms.js'

const INTERPRETERS = new Set(['bash', 'sh', 'zsh', 'dash', 'node', 'python', 'python3', 'deno', 'bun', 'tsx', 'ruby', 'perl'])
const PROJECT_DIR_VAR = /^\$\{?(CLAUDE_PROJECT_DIR|CODEX_PROJECT_DIR)\}?(\/|$)/

/**
 * Does a hook command run a script that lives inside the project folder? Looks at the first word that is not an
 * assignment, an interpreter or an option. true: `./x.sh`, `.claude/hooks/x.sh`, `$CLAUDE_PROJECT_DIR/x.sh`.
 * false: a bare program name, a home or absolute path, a path with `..`. null: the line cannot be split.
 */
export function scriptInProject(command: string): boolean | null {
  const words = splitWords(command.trim())
  if (words === null) return null
  let i = 0
  while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]!)) i++
  const prog = words[i]
  if (prog === undefined) return false
  let target = prog
  if (INTERPRETERS.has((prog.split('/').pop() ?? '').toLowerCase())) {
    let j = i + 1
    while (j < words.length && words[j]!.startsWith('-')) j++
    if (j >= words.length) return false
    target = words[j]!
  }
  if (PROJECT_DIR_VAR.test(target)) return !target.split('/').includes('..')
  if (target.startsWith('/') || target.startsWith('~') || target.startsWith('$') || target.startsWith('-')) return false
  if (target.split('/').includes('..') || !target.includes('/')) return false
  return true
}

/** A skill body holds shell injection: inline `!` + backtick command, or a fenced block that opens with ```!. */
export function hasShellInjection(body: string): boolean {
  return /(^|[^`\w])!`[^`\n]+`/.test(body) || /^[ \t]*```!/m.test(body)
}

/** A skill, command or agent body has a code line that fetches something and pipes it into a shell. */
export function bodyPipesToShell(body: string): boolean {
  let fenced = false
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim()
    if (line.startsWith('```') || line.startsWith('~~~')) { fenced = !fenced; continue }
    const dollar = /^\$\s+(.*)$/.exec(line)
    const code = fenced ? line : dollar?.[1]
    if (code === undefined || code === '' || code.startsWith('#')) continue
    if (fetchesAndRuns(code)) return true
  }
  return false
}
