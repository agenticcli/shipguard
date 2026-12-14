/**
 * Line checks on the project's CI workflow files and Dockerfile, and on the lines that launch one agent from another.
 * Text patterns only, no YAML engine. Yes/no facts only: no line, flag or expression leaves this file.
 */
import type { PlainFact } from '../../../fact-rows/index.js'
import { readInsideProject } from '../../axes.js'
import type { FactInputs, FactProducer } from '../inputs.js'
import { readWorkflows } from './startup-workflows.js'
import { readScripts } from './text-facts.js'

const fact = (key: string, value: string): PlainFact => ({ kind: 'fact', key, value })
const yesNo = (key: string, hit: boolean, complete: boolean): PlainFact[] => (hit ? [fact(key, 'true')] : complete ? [fact(key, 'false')] : [])

/**
 * One joined line is cut at this size only as a last defence for a caller that hands over more than any reader does: the readers cap a
 * file at 256 KiB (MAX_ITEM_BYTES), so a joined line from a real file is never cut, and a flag after any amount of padding is seen
 * on the line it belongs to. Memory per line is the size of the text itself, at most this.
 */
const MAX_JOINED = 1024 * 1024

/** Lines without comment-only lines, with a trailing backslash joined to the next line (one command per entry). */
export function logicalLines(text: string): string[] {
  const out: string[] = []
  // Parts are collected and joined once; only the new raw line is tested for a trailing backslash (linear in the text).
  let parts: string[] = []
  let size = 0
  const flush = (): void => { out.push(parts.join('')); parts = []; size = 0 }
  for (const raw of text.split(/\r?\n/)) {
    if (parts.length === 0 && raw.trim().startsWith('#')) continue
    const trimmed = raw.trimEnd()
    const continued = trimmed.endsWith('\\')
    const part = continued ? `${trimmed.slice(0, -1)} ` : raw
    parts.push(part)
    size += part.length
    // Past the defence size (see MAX_JOINED) the rest starts a new line.
    if (!continued || size >= MAX_JOINED) flush()
  }
  if (parts.length > 0) flush()
  return out
}

/** The word `claude` (or `claude-code`) used as a command: followed by a space, so `claude-code-action` is not it. */
const CLAUDE_CMD = /(?:^|[\s;&|"'(/=])claude(?:-code)?(?=\s)/
const PRINT_FLAG = /(?:^|\s)(?:-p|--print)(?=\s|$)/
const AGENT_CMD = /(?:^|[\s;&|"'(/=])(?:claude(?:-code)?|codex|gemini|aider|opencode)(?=\s)/
const SKIP_FLAG = /--dangerously-[a-z-]+|--yolo\b|--bypass-hook-trust\b|(?:--sandbox[=\s]+|-s\s+|sandbox_mode\s*=\s*["']?)danger-full-access/

/** `claude -p` (print mode) run without `--bare` on a line. */
export const runsClaudePrintWithoutBare = (text: string): boolean =>
  logicalLines(text).some((l) => CLAUDE_CMD.test(l) && PRINT_FLAG.test(l) && !/--bare\b/.test(l))

/** A skip-checks or trust-bypass flag on a line. */
export const hasSkipFlag = (text: string): boolean => logicalLines(text).some((l) => SKIP_FLAG.test(l))

/** One agent program started with a skip-checks flag on the same line. */
export const launchesAgentWithSkipFlag = (text: string): boolean => logicalLines(text).some((l) => AGENT_CMD.test(l) && SKIP_FLAG.test(l))

const OPEN_TRIGGER = /\b(?:pull_request_target|workflow_run)\b/
const HEAD_REF = /github\.event\.pull_request\.head\.(?:sha|ref)|github\.head_ref|github\.event\.workflow_run\.head_(?:sha|branch)/
/** An event that an outside person fills (the trigger can be a fork) and a checkout of the head of that change. */
export function checksOutPrHead(text: string): boolean {
  const lines = logicalLines(text)
  if (!lines.some((l) => OPEN_TRIGGER.test(l))) return false
  return lines.some((l) => HEAD_REF.test(l) && (/^\s*(?:-\s+)?ref\s*:/.test(l) || /\b(?:checkout|switch)\b/.test(l)))
}

/**
 * What inside one `${{ ... }}` span is an event text a stranger writes. The path after `github.event.<kind>.` is short in any real
 * expression, so it is bounded (200 characters): the match cannot grow with the line.
 */
const UNTRUSTED_INNER =
  /(?:github\.event\.(?:issue|pull_request|comment|review|review_comment|discussion|head_commit|workflow_run)[\w.[\]*]{0,200}\.(?:title|body|message|ref|label|name|head_branch|display_title)|github\.head_ref)/

/**
 * A `${{ ... }}` expression (no `}` inside it) that holds an untrusted event text. Each span is found with indexOf and tested alone,
 * and the scan moves forward only, so the time is linear in the length of the line whatever it holds.
 */
function hasUntrustedExpr(line: string): boolean {
  let at = 0
  for (;;) {
    const open = line.indexOf('${{', at)
    if (open === -1) return false
    const close = line.indexOf('}', open + 3)
    if (close === -1) return false
    if (line[close + 1] === '}' && UNTRUSTED_INNER.test(line.slice(open + 3, close))) return true
    at = close
  }
}
const PROMPT_KEY = /^(\s*)(?:-\s+)?(?:prompt|direct_prompt|override_prompt|custom_instructions|claude_args)\s*:/

/** An event text a stranger writes (title, body, comment, branch name) placed in the agent's prompt or command line. */
export function untrustedTextInPrompt(text: string): boolean {
  if (logicalLines(text).some((l) => AGENT_CMD.test(l) && hasUntrustedExpr(l))) return true
  const lines = text.split(/\r?\n/)
  for (let n = 0; n < lines.length; n++) {
    const m = PROMPT_KEY.exec(lines[n]!)
    if (!m) continue
    const col = m[1]!.length
    if (hasUntrustedExpr(lines[n]!)) return true
    for (let j = n + 1; j < lines.length; j++) {
      const l = lines[j]!
      if (l.trim() === '') continue
      if (l.length - l.trimStart().length <= col) break
      if (hasUntrustedExpr(l)) return true
    }
  }
  return false
}

const ci = (key: string, test: (t: string) => boolean): FactProducer => (i) => {
  const w = readWorkflows(i)
  return yesNo(key, w.texts.some(test), w.complete)
}

const dockerfileCache = new WeakMap<FactInputs, { text: string | null; complete: boolean }>()
function readDockerfile(i: FactInputs): { text: string | null; complete: boolean } {
  const hit = dockerfileCache.get(i)
  if (hit) return hit
  const t = readInsideProject(i.reader, i.projectRoot, `${i.projectRoot}/Dockerfile`)
  const res = t.state === 'ok' ? { text: t.text, complete: true } : { text: null, complete: t.state === 'missing' }
  dockerfileCache.set(i, res)
  return res
}

const skipFlag: FactProducer = (i) => {
  const w = readWorkflows(i)
  const d = readDockerfile(i)
  const hit = w.texts.some(hasSkipFlag) || (d.text !== null && hasSkipFlag(d.text))
  return yesNo('trust.ci.skip-flag', hit, w.complete && d.complete)
}

/** One agent launching another with skip flags: hook commands, tool server launch lines and skill scripts. */
const subLaunch: FactProducer = (i) => {
  const lines: string[] = []
  for (const h of i.hooks.items) if (typeof h.hook['command'] === 'string') lines.push(h.hook['command'])
  let ok = i.hooks.complete && i.servers.complete
  for (const s of i.servers.items) {
    const c = s.entry['command']
    const a = s.entry['args']
    if (typeof c !== 'string') { if (c !== undefined) ok = false; continue }
    if (a !== undefined && (!Array.isArray(a) || !a.every((x) => typeof x === 'string'))) { ok = false; continue }
    lines.push([c, ...((a as string[] | undefined) ?? [])].join(' '))
  }
  const sc = readScripts(i)
  lines.push(...sc.texts)
  return yesNo('sub.launches-agent-with-skip-flag', lines.some(launchesAgentWithSkipFlag), ok && sc.complete)
}

export const CI_PRODUCERS: readonly FactProducer[] = [
  ci('trust.ci.claude-p-without-bare', runsClaudePrintWithoutBare),
  skipFlag,
  ci('trust.ci.target-checks-out-pr-head', checksOutPrHead),
  ci('trust.ci.untrusted-text-in-prompt', untrustedTextInPrompt),
  subLaunch,
]
