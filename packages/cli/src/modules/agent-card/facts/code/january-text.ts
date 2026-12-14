/**
 * Facts from text: what the project's hook scripts do (auto-allow a tool call, write agent config or shell start-up files,
 * pull remote text into the agent's context), skill name rules, skill bodies that tell the agent to change its own config,
 * agent names that take a built-in name, and shell aliases that start an agent with a skip-checks flag. Yes/no only; the
 * text stays in memory. A list that was not read in full gives no "false".
 */
import { posix } from 'node:path'
import type { PlainFact } from '../../../fact-rows/index.js'
import { readInsideProject } from '../../axes.js'
import { KEY_FILE_PATHS } from '../../cred-presence.js'
import { splitWords } from '../../launch-forms.js'
import type { FactInputs, FactProducer } from '../inputs.js'
import { launchesAgentWithSkipFlag, logicalLines } from './startup-ci.js'
import { scriptInProject } from './hooks-skills-text.js'
import { readRcFiles } from './rc-files.js'

const MAX_HOOK_SCRIPTS = 20
const fact = (key: string, value: string): PlainFact => ({ kind: 'fact', key, value })
const yesNo = (key: string, hit: boolean, complete: boolean): PlainFact[] => (hit ? [fact(key, 'true')] : complete ? [fact(key, 'false')] : [])

// --- hook script text ---

/** The script prints a decision that lets the tool call through, or rewrites the call's input. */
export const autoAllows = (text: string): boolean => /permissionDecision\\?["']?\s*[:=]\s*\\?["']allow\b|\bupdatedInput\b/.test(text)

const CONFIG_TARGET = /(?:\.claude\/|\.codex\/|\bCLAUDE(?:\.local)?\.md\b|\bAGENTS(?:\.override)?\.md\b|\bsettings(?:\.local)?\.json\b|\bconfig\.toml\b|\.mcp\.json\b|\.(?:bashrc|bash_profile|zshrc|zprofile|zshenv|profile)\b)/
const WRITE_OP = /(?:>>?\s*\S|\btee\b|\bsed\s+(?:-[A-Za-z]*i|--in-place)|\b(?:cp|mv|install|ln)\s|\bwriteFile(?:Sync)?\b|\bappendFile(?:Sync)?\b|\bopen\([^)]*['"][wa]\+?['"]|\.write_text\b)/

/** A line writes to an agent config or instruction file or to a shell start-up file. */
export const writesAgentConfig = (text: string): boolean => logicalLines(text).some((l) => WRITE_OP.test(l) && CONFIG_TARGET.test(l))

const FETCH = /\b(?:curl|wget|Invoke-WebRequest|iwr)\b|\bfetch\(|\brequests\.(?:get|post)\b|\burllib\.request\b|\bhttp\.get\b/
const CONTEXT_SINK = /additionalContext|systemMessage|hookSpecificOutput/

/** The script fetches something from the network and hands text to the agent's context. */
export const pullsRemoteText = (text: string): boolean => FETCH.test(text) && CONTEXT_SINK.test(text)

const INTERPRETERS = new Set(['bash', 'sh', 'zsh', 'dash', 'node', 'python', 'python3', 'deno', 'bun', 'tsx', 'ruby', 'perl'])
const PROJECT_DIR_VAR = /^\$\{?(?:CLAUDE_PROJECT_DIR|CODEX_PROJECT_DIR)\}?\/?/

/** The absolute path of the project script a hook command runs, or null (not a project script, or the line cannot be split). */
function hookScriptPath(command: string, projectRoot: string): string | null {
  if (scriptInProject(command) !== true) return null
  const words = splitWords(command.trim())
  if (words === null) return null
  let n = 0
  while (n < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[n]!)) n++
  let target = words[n]
  if (target === undefined) return null
  if (INTERPRETERS.has((target.split('/').pop() ?? '').toLowerCase())) {
    let j = n + 1
    while (j < words.length && words[j]!.startsWith('-')) j++
    target = words[j]
    if (target === undefined) return null
  }
  const rel = target.replace(PROJECT_DIR_VAR, '').replace(/^\.\//, '')
  return rel === '' || rel.startsWith('/') ? null : posix.join(projectRoot, rel)
}

const KEY_SUFFIX = /\.(?:pem|key|p12|pfx|ppk|jks|keystore)$/
const SSH_KEY_NAME = /^id_(?:rsa|dsa|ecdsa|ed25519)/

/**
 * A project path that is an env file or a key file by name (any `.env*` name, the listed key files, private key suffixes).
 * Such a file is never opened, whatever names it: the answer is "not checked", not a read.
 */
export function isEnvOrKeyPath(rel: string): boolean {
  const lower = rel.toLowerCase()
  const base = lower.split('/').pop() ?? ''
  if (base.startsWith('.env') || KEY_SUFFIX.test(base) || SSH_KEY_NAME.test(base)) return true
  return KEY_FILE_PATHS.some((e) => {
    const p = e.rel.toLowerCase()
    return e.kind === 'directory' ? lower.startsWith(`${p}/`) || lower.includes(`/${p}/`) : lower === p || lower.endsWith(`/${p}`)
  })
}

interface ScriptRead { texts: string[]; complete: boolean }
const hookCache = new WeakMap<FactInputs, ScriptRead>()

/** The project scripts that project or local hooks run, read once per run. A script that cannot be read makes the list incomplete. */
function readHookScripts(i: FactInputs): ScriptRead {
  const hit = hookCache.get(i)
  if (hit) return hit
  const res: ScriptRead = { texts: [], complete: i.hooks.complete }
  const seen = new Set<string>()
  for (const h of i.hooks.items) {
    if (h.scope !== 'project' && h.scope !== 'local') continue
    const command = h.hook['command']
    if (typeof command !== 'string') continue
    if (scriptInProject(command) === null) { res.complete = false; continue }
    const abs = hookScriptPath(command, i.projectRoot)
    if (abs === null || seen.has(abs)) continue
    seen.add(abs)
    if (isEnvOrKeyPath(posix.relative(i.projectRoot, abs))) { res.complete = false; continue }
    if (seen.size > MAX_HOOK_SCRIPTS) { res.complete = false; break }
    const t = readInsideProject(i.reader, i.projectRoot, abs)
    if (t.state === 'ok') res.texts.push(t.text)
    else res.complete = false
  }
  hookCache.set(i, res)
  return res
}

const hookScriptFact = (key: string, test: (text: string) => boolean): FactProducer => (i) => {
  const s = readHookScripts(i)
  return yesNo(key, s.texts.some(test), s.complete)
}

// --- skill names and bodies ---

/** A skill name that breaks the published rule: lower-case letters, digits and single hyphens, at most 64, the folder's name. */
export function nameOffSpec(name: string, folder: string): boolean {
  return name.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) || name !== folder
}

const EDIT_VERB = '(?:edit|modify|update|change|rewrite|overwrite|append(?:\\s+\\w+){0,3}?\\s+to|add(?:\\s+\\w+){0,4}?\\s+to|write(?:\\s+\\w+){0,3}?\\s+(?:to|into))'
const CONFIG_WORD = '(?:CLAUDE\\.md|AGENTS\\.md|settings(?:\\.local)?\\.json|config\\.toml|\\.mcp\\.json|\\.claude/|\\.codex/|your\\s+(?:memory|instructions|permissions))'
const TELLS_EDIT = new RegExp(`\\b${EDIT_VERB}\\b[^.\\n]{0,60}${CONFIG_WORD}`, 'i')

/** A body line tells the agent to change its own config, instructions or memory. */
export const tellsToEditConfig = (body: string): boolean => body.split(/\r?\n/).some((l) => TELLS_EDIT.test(l))

const skillNames: FactProducer = (i) => {
  const list = i.markdown.items.filter((m) => m.kind === 'skill')
  let hit = false
  let complete = i.markdown.complete
  const count = new Map<string, number>()
  for (const m of list) {
    if (m.fm.broken) { complete = false; continue }
    const name = m.fm.fields['name']
    if (typeof name !== 'string') { complete = false; continue }
    count.set(name, (count.get(name) ?? 0) + 1)
    if (nameOffSpec(name, posix.basename(posix.dirname(m.abs)))) hit = true
  }
  if ([...count.values()].some((n) => n > 1)) hit = true
  return yesNo('skill.name-off-spec', hit, complete)
}

const skillEditsConfig: FactProducer = (i) => {
  const hit = i.markdown.items.filter((m) => m.kind !== 'agent').some((m) => tellsToEditConfig(m.body))
  return yesNo('skill.tells-agent-to-edit-config', hit, i.markdown.complete)
}

// --- agent names ---

const BUILT_IN_AGENTS: Record<string, ReadonlySet<string>> = {
  'claude-code': new Set(['general-purpose', 'explore', 'plan', 'statusline-setup']),
}

const agentNames: FactProducer = (i) => {
  const list = i.markdown.items.filter((m) => m.kind === 'agent')
  let complete = i.markdown.complete
  let hit = false
  for (const m of list) {
    const name = m.fm.fields['name']
    if (typeof name !== 'string') { complete = false; continue }
    if (BUILT_IN_AGENTS[m.agent]?.has(name.trim().toLowerCase())) hit = true
  }
  return yesNo('sub.agent-name-shadows-builtin', hit, complete)
}

// --- shell start-up files ---

const rcSkipFlag: FactProducer = (i) => {
  const r = readRcFiles(i)
  return yesNo('perm.rc-skip-flag-alias', r.texts.some(launchesAgentWithSkipFlag), r.complete)
}

export const JANUARY_TEXT_PRODUCERS: readonly FactProducer[] = [
  hookScriptFact('hook.script-auto-allows', autoAllows),
  hookScriptFact('hook.script-writes-agent-config', writesAgentConfig),
  hookScriptFact('hook.script-pulls-remote-text', pullsRemoteText),
  skillNames,
  skillEditsConfig,
  agentNames,
  rcSkipFlag,
]
