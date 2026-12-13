/**
 * agent-card/doors.ts: the doors one agent opens for itself or for another agent, from facts read on this machine.
 *
 *   (a) an agent can rewrite its own settings without asking
 *   (b) an agent can rewrite another agent's settings, tool server or hook files without asking
 *
 * What the project folder itself adds (tool servers, hooks) is not a door: it is listed as a plain fact
 * in `projectAdds`, because it is the project doing what a project does.
 *
 * Pure: resolver output and launch form facts in, doors out. Files are read only by `readProjectAdds`, through the
 * injectable reader, and only the project files named in control-files.ts; nothing is opened, started or sent.
 *
 * Rule: a door is returned only when EVERY edge behind it was read from the machine (a start mode with one answer, a
 * cell that says "silent", a setting that was seen). One edge missing, unknown or answered both ways = no door, and the
 * agent shows up in `unsettled` when the start mode is the missing edge. A rule that "may reach more" (the wildcard
 * class) never opens a door: only a rule that runs any program does. A model deciding is not a door: only "silent" is.
 * No file content is copied: names, counts and setting paths only.
 */
import type { AgentId, ControlFile } from './control-files.js'
import { configFilesOf, writerProtects } from './control-files.js'
import { linkedParentFolder, readInsideProject, type Resolution, type ReachReader, type Source } from './axes.js'
import type { ClaudeFacts, RuleFact } from './resolve-claude.js'
import type { CodexFacts } from './resolve-codex.js'
import { classifyLaunch, type LaunchForm } from './launch-forms.js'
import { parseRule, type ParsedRule } from './run-anything.js'
import { parseTomlLite } from '../agent-inventory/toml-lite.js'
import { cleanPath } from '../../core/safe-text.js'

export type DoorId = 'a' | 'b'

/** One fact behind a door. `machine` = read from a file here; `vendor` = the vendor's documented rule for this agent. */
export interface DoorEdge {
  fact: string
  from: 'machine' | 'vendor'
  sources: Source[]
}

export interface ProjectAddsFacts {
  servers: number
  /** Servers whose launch is read and whose version is not fixed. */
  versionNotFixed: number
  /** Servers whose launch could not be read for sure (not counted as fixed or not fixed). */
  launchUnknown: number
  hooks: number
  /** Claude Code only: a user, managed or local setting approves every project tool server. */
  approvedWithoutAsking: boolean
  /** true when the Claude Code sandbox is on: these run outside it, as the user. */
  runsOutsideSandbox: boolean
  /** Project files that could not be read: their part of the count is unknown. */
  unreadable: string[]
}

export interface Door {
  id: DoorId
  /** The agent that opens the door. */
  agent: AgentId
  /** Door b: the agent whose files get rewritten. */
  target: AgentId | null
  headline: string
  /** Door a and b: how the write happens. */
  way: 'directly' | 'through a program it may run' | null
  /** The control files behind the door, as a person writes them (project-relative). */
  files: string[]
  edges: DoorEdge[]
}

/** What the project folder adds for one agent. A fact, not a door. */
export interface ProjectAddsEntry extends ProjectAddsFacts {
  agent: AgentId
  headline: string
  /** Project-relative files that hold them. */
  files: string[]
  edges: DoorEdge[]
}

export interface DoorsResult {
  doors: Door[]
  /** Tool servers and hooks the project adds, one entry per agent that loads any. Never a door. */
  projectAdds: ProjectAddsEntry[]
  /** Agents whose start mode has more than one answer: their doors a and b are not judged. */
  unsettled: { agent: AgentId; why: string }[]
}

// ---------------------------------------------------------------------------------------------
// What the project adds (the only part that reads files)
// ---------------------------------------------------------------------------------------------

export interface AddedServer {
  agent: AgentId
  name: string
  /** Project-relative file. */
  file: string
  /** A url instead of a program: nothing is launched here. */
  remote: boolean
  launch: LaunchForm | null
}

export interface ProjectAdds {
  servers: AddedServer[]
  /** Hook commands in .claude/settings.json and .claude/settings.local.json (the command text is never copied). */
  hooks: { agent: 'claude-code'; file: string; event: string }[]
  unreadable: { agent: AgentId; file: string; why: string }[]
  /** Subagent files in .claude/agents that set a permission mode (project-relative). They are detected, not judged. */
  subagentModes: string[]
  /** The subagent folder is a link or could not be listed: its modes are not known. */
  subagentUnreadable: boolean
  projectRoot: string
}

/** The result of listing one folder: its file names (`cut` = more than MAX_DIR_ENTRIES, the rest not listed), "missing" (it does not exist), or "unreadable" (a link, or a listing error). */
export type DirList = { state: 'ok'; names: string[]; cut?: true } | { state: 'missing' } | { state: 'unreadable'; why: string }

/** The most names a listing returns. A longer folder is "cut": what was not listed is not judged. */
export const MAX_DIR_ENTRIES = 500

/** A reader that can also list the file names in one folder (names only; a link is never followed). */
export interface ListingReader extends ReachReader {
  listDir(absDir: string): DirList
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

function launchOf(entry: Record<string, unknown>): { remote: boolean; launch: LaunchForm | null } {
  if (typeof entry['url'] === 'string') return { remote: true, launch: null }
  const command = entry['command']
  if (typeof command !== 'string') return { remote: false, launch: null }
  const args = Array.isArray(entry['args']) ? entry['args'].filter((a): a is string => typeof a === 'string') : []
  return { remote: false, launch: classifyLaunch(command, args) }
}

function readJson(reader: ReachReader, projectRoot: string, abs: string): { state: 'ok'; value: Record<string, unknown> } | { state: 'missing' } | { state: 'unreadable'; why: string } {
  const r = readInsideProject(reader, projectRoot, abs)
  if (r.state === 'missing') return { state: 'missing' }
  if (r.state === 'symlink') return { state: 'unreadable', why: 'symbolic link, not followed' }
  if (r.state === 'unreadable') return { state: 'unreadable', why: r.why }
  try {
    const v: unknown = JSON.parse(r.text)
    return isObj(v) ? { state: 'ok', value: v } : { state: 'unreadable', why: 'not a JSON object' }
  } catch {
    return { state: 'unreadable', why: 'not valid JSON' }
  }
}

/** Tool servers and hooks the project folder adds, from .mcp.json, .claude/settings.json and .codex/config.toml. */
export function readProjectAdds(reader: ReachReader | ListingReader, projectRoot: string): ProjectAdds {
  const out: ProjectAdds = { servers: [], hooks: [], unreadable: [], subagentModes: [], subagentUnreadable: false, projectRoot }

  if ('listDir' in reader) {
    // A link in any folder above the subagent folder (such as .claude) leads out of the project: not listed, not judged.
    const dir = `${projectRoot}/.claude/agents`
    const linked = linkedParentFolder(reader, projectRoot, dir)
    const list: DirList = linked !== null ? { state: 'unreadable', why: 'symbolic link, not followed' } : reader.listDir(dir)
    if (list.state === 'unreadable' || (list.state === 'ok' && list.cut)) {
      out.subagentUnreadable = true
      out.unreadable.push({ agent: 'claude-code', file: '.claude/agents', why: list.state === 'unreadable' ? list.why : `more than ${MAX_DIR_ENTRIES} entries, list cut` })
    }
    for (const name of list.state === 'ok' ? list.names : []) {
      if (!name.endsWith('.md')) continue
      const r = reader.readText(`${dir}/${name}`)
      // An unreadable subagent file may set a mode: it counts as one (never clear). Names come from the project: escaped before any output.
      if (r.state === 'ok' ? /^permissionMode:\s*\S/m.test(r.text.split(/\r?\n---\r?\n/)[0] ?? '') : r.state !== 'missing') out.subagentModes.push(cleanPath(`.claude/agents/${name}`))
    }
  }

  const mcp = readJson(reader, projectRoot, `${projectRoot}/.mcp.json`)
  if (mcp.state === 'unreadable') out.unreadable.push({ agent: 'claude-code', file: '.mcp.json', why: mcp.why })
  if (mcp.state === 'ok') {
    const servers = mcp.value['mcpServers']
    if (isObj(servers)) {
      for (const [name, entry] of Object.entries(servers)) {
        if (isObj(entry)) out.servers.push({ agent: 'claude-code', name, file: '.mcp.json', ...launchOf(entry) })
      }
    }
  }

  for (const file of ['.claude/settings.json', '.claude/settings.local.json']) {
    const settings = readJson(reader, projectRoot, `${projectRoot}/${file}`)
    if (settings.state === 'unreadable') out.unreadable.push({ agent: 'claude-code', file, why: settings.why })
    if (settings.state !== 'ok') continue
    const hooks = settings.value['hooks']
    if (!isObj(hooks)) continue
    for (const [event, groups] of Object.entries(hooks)) {
      if (!Array.isArray(groups)) continue
      for (const group of groups) {
        const list = isObj(group) && Array.isArray(group['hooks']) ? group['hooks'] : []
        for (const h of list) {
          if (isObj(h) && typeof h['command'] === 'string' && h['command'].trim() !== '') out.hooks.push({ agent: 'claude-code', file, event })
        }
      }
    }
  }

  const cx = readInsideProject(reader, projectRoot, `${projectRoot}/.codex/config.toml`)
  if (cx.state === 'symlink') out.unreadable.push({ agent: 'codex', file: '.codex/config.toml', why: 'symbolic link, not followed' })
  else if (cx.state === 'unreadable') out.unreadable.push({ agent: 'codex', file: '.codex/config.toml', why: cx.why })
  else if (cx.state === 'ok') {
    const toml = parseTomlLite(cx.text)
    if (toml === null) out.unreadable.push({ agent: 'codex', file: '.codex/config.toml', why: 'not valid TOML or not understood' })
    else {
      const servers = toml['mcp_servers']
      if (isObj(servers)) {
        for (const [name, entry] of Object.entries(servers)) {
          if (isObj(entry)) out.servers.push({ agent: 'codex', name, file: '.codex/config.toml', ...launchOf(entry) })
        }
      }
    }
  }
  return out
}

// ---------------------------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------------------------

const NAME: Record<AgentId, string> = { 'claude-code': 'Claude', codex: 'Codex' }

type Mode = Resolution<unknown>['entry']['mode']

/** The one start mode, or null when it has more than one answer or none. */
const singleMode = (entry: Resolution<unknown>['entry']): string | null => (entry.mode.value !== null && !entry.mode.alternatives?.length ? entry.mode.value : null)
const modeEdge = (mode: Mode, text: string): DoorEdge => ({ fact: text, from: 'machine', sources: mode.sources })

type Covers = 'yes' | 'no' | 'unclear'

/** Settings layers whose single-slash path starts at the project folder (vendor permissions page, "Where a pattern anchors"). */
const PROJECT_LAYERS: readonly string[] = ['project', 'project-local']
/** The tools that can pre-approve a write by name alone. A path on any of them but `Edit` matches nothing (vendor page, read 2026-12-13). */
const OTHER_WRITE_TOOLS = ['Write', 'MultiEdit', 'NotebookEdit']

/**
 * Does one write rule (allow or deny) cover this project-relative path? Only plain paths, bare file names, `folder/**`
 * forms, bare tool names and match-all patterns are understood; any other form that could reach the path is "unclear"
 * (never read as "no").
 *   - deny: only `Edit` rules count. `Edit` rules apply to every built-in tool that edits files; `Write(path)`,
 *     `MultiEdit(path)` and `NotebookEdit(path)` match nothing, and a bare one of those blocks only that one tool.
 *   - allow: `Edit(path)`, or another write tool by name alone (or with `*`).
 *   - a single leading "/" starts at the project folder only for project settings, at ~/.claude for user settings
 *     (so it never reaches the project: "no"), and is not placed for any other layer ("unclear").
 *   - an allow rule is compared without regard to letter case (it then over-reports); a deny rule by exact case.
 */
function ruleCoversWrite(p: ParsedRule, path: string, projectRoot: string, layer: string, kind: 'allow' | 'deny'): Covers {
  if (p.tool !== 'Edit') {
    if (kind === 'deny' || !OTHER_WRITE_TOOLS.includes(p.tool)) return 'no'
    return p.spec === null || p.spec === '*' ? 'yes' : 'no'
  }
  if (p.spec === null || p.spec === '*' || p.spec === '**' || p.spec === '**/*') return 'yes'
  const fold = kind === 'allow'
  const norm = (v: string): string => (fold ? v.toLowerCase() : v)
  const target = norm(path)
  const root = norm(projectRoot.replace(/\/+$/, ''))
  const GLOB = /[*?[\]{}!~]/
  let spec = norm(p.spec.trim())
  const dotSlash = spec.startsWith('./')
  if (dotSlash) spec = spec.slice(2)
  if (/^[a-z]:|^~|(^|\/)\.\.(\/|$)|\\/i.test(spec)) return 'unclear'
  // A "." segment or an empty segment inside the path is not normalized: not judged.
  if (spec.replace(/^\/+/, '').replace(/\/$/, '').split('/').some((x) => x === '.' || x === '')) return 'unclear'
  if (spec.startsWith('//') && (!root.startsWith('/') || root.includes('\\'))) return 'unclear'
  let anchored = dotSlash
  if (spec.startsWith('//')) {
    // An absolute path: understood only when it can be placed against the project folder with certainty.
    const abs = spec.slice(1)
    if (abs === root || abs.startsWith(`${root}/`)) spec = abs.slice(root.length).replace(/^\/+/, '')
    else if (!GLOB.test(abs) && !root.startsWith(`${abs.replace(/\/$/, '')}/`)) return 'no'
    else if (!GLOB.test(abs)) return 'yes'
    else return 'unclear'
    if (spec === '') return 'yes'
    anchored = true
  } else if (spec.startsWith('/')) {
    if (layer === 'user') return 'no'
    if (!PROJECT_LAYERS.includes(layer)) return 'unclear'
    spec = spec.replace(/^\/+/, '')
    anchored = true
  }
  if (!GLOB.test(spec)) {
    const bare = spec.replace(/\/$/, '')
    if (!anchored && !bare.includes('/')) {
      // A bare name follows gitignore: it matches at any depth, and a folder of that name covers the files under it.
      if (!target.split('/').includes(bare)) return 'no'
      return kind === 'deny' ? 'yes' : 'unclear'
    }
    return bare === target || target.startsWith(`${bare}/`) ? 'yes' : 'no'
  }
  const folder = /^([^*?[\]{}!~]+?)\/(\*\*|\*\*\/\*)$/.exec(spec)
  if (folder) return target === folder[1] || target.startsWith(`${folder[1]}/`) ? 'yes' : 'no'
  return 'unclear'
}

/**
 * Do the deny rules close the Edit tool on this exact file? "yes" only when a rule provably does; "unclear" = a rule
 * that might, in a form that is not understood. Never "yes" when:
 *   - the rule is in a layer that is not placed (managed, command line), or its path form is not understood;
 *   - a `!` carve-out in the same layer could reopen the file;
 *   - the file system may ignore letter case (anything but Linux) and the rule matched by exact case.
 * A closed Edit tool does not close a program that writes the file: see the program route in selfDoorClaude.
 */
function denyCoversWrite(denyRules: ClaudeFacts['denyRules'], path: string, projectRoot: string, platform: NodeJS.Platform | undefined): Covers {
  let unclear = false
  for (const d of denyRules) {
    const p = parseRule(d.rule)
    if (!p || p.tool !== 'Edit' || p.spec?.trim().startsWith('!')) continue
    let c = ruleCoversWrite(p, path, projectRoot, d.layer, 'deny')
    if (c === 'yes') {
      const reopened = denyRules.some((n) => {
        const np = parseRule(n.rule)
        if (!np || np.tool !== 'Edit' || n.layer !== d.layer || np.spec === null || !np.spec.trim().startsWith('!')) return false
        const rest = np.spec.trim().slice(1)
        // A "!" pattern is read from the current folder even after a "/" or "~/": a form like that is not placed.
        if (/^[/~]/.test(rest)) return true
        return ruleCoversWrite({ tool: 'Edit', spec: rest }, path, projectRoot, n.layer, 'deny') !== 'no'
      })
      if (reopened) c = 'unclear'
      // On a file system that ignores letter case, a rule that matched by exact case may miss the same file in another case.
      else if (platform !== 'linux' && /[A-Za-z]/.test(p.spec ?? '')) c = 'unclear'
    }
    if (c === 'yes') return 'yes'
    if (c === 'unclear') unclear = true
  }
  return unclear ? 'unclear' : 'no'
}
interface WriteAllow { covers: Covers; rule: RuleFact | null }

/** Does an always-allow write rule cover this project-relative path? Any form that could reach it and is not understood is "unclear". */
function allowCoversWrite(rules: RuleFact[], path: string, projectRoot: string): WriteAllow {
  let unclear = false
  for (const r of rules) {
    if (!r.effective || r.cancelledBy) continue
    const p = parseRule(r.rule)
    if (!p) continue
    const c = ruleCoversWrite(p, path, projectRoot, r.layer, 'allow')
    if (c === 'yes') return { covers: 'yes', rule: r }
    if (c === 'unclear') unclear = true
  }
  return { covers: unclear ? 'unclear' : 'no', rule: null }
}

const denyOf = (denyRules: ClaudeFacts['denyRules'], tool: string): boolean =>
  denyRules.some((d) => {
    const p = parseRule(d.rule)
    return !!p && p.tool === tool && (p.spec === null || p.spec === '*' || p.spec === '**')
  })

/**
 * Every shell tool is denied, so no program can be started. A Bash deny alone does not cover the PowerShell tool:
 * it is on by default on Windows, and anywhere a settings file switches it on. On Linux or macOS without that switch
 * it is off. When the platform is not known, the PowerShell tool may be on, so it needs its own deny too.
 * (The process environment is not read, so a switch set only there is not seen.)
 */
function denyCoversShell(facts: ClaudeFacts, platform: NodeJS.Platform | undefined): boolean {
  if (!denyOf(facts.denyRules, 'Bash')) return false
  const powerShellOff = (platform === 'linux' || platform === 'darwin') && !facts.powerShellToolOn
  return powerShellOff || denyOf(facts.denyRules, 'PowerShell')
}

/**
 * The sandbox is on and a command cannot leave it: strict mode (no unsandboxed retry), no excluded command, the sandbox
 * must start (else commands run unsandboxed), and filesystem isolation is on. Any value that is not read, or a settings
 * file that could not be read, counts as "can be left".
 */
function sandboxCannotBeLeft(facts: ClaudeFacts, unreadable = facts.unreadableLayers.length > 0): boolean {
  const sb = facts.sandbox
  return (
    !unreadable && sb.enabled === true && sb.allowUnsandboxedCommands === false && sb.failIfUnavailable === true &&
    sb.excludedCommands !== null && sb.excludedCommands.length === 0 && sb.filesystemDisabled === false
  )
}

/** Claude Code: the one run-anything rule that makes "run programs" silent (also by an unsandboxed retry), or null. */
function claudeProgramEdge(c: Resolution<ClaudeFacts>, platform: NodeJS.Platform | undefined): DoorEdge | null {
  const { entry, facts } = c
  const cell = entry.axes.runPrograms
  if (!cell.judged || cell.value !== 'silent') return null
  if (sandboxCannotBeLeft(facts) || denyCoversShell(facts, platform)) return null
  const rule = facts.rules.find((r) => r.class === 'any-program' && r.effective && !r.ignoredInMode && !r.cancelledBy)
  if (!rule) return null
  return { fact: `an always-allow rule runs any program: ${rule.rule}`, from: 'machine', sources: [{ layer: rule.layer, file: rule.file, setting: rule.rule }] }
}

/** Bypass mode: programs run without asking, so a program can write any file the file tools may not. Null when every shell is denied or the sandbox cannot be left. */
function bypassProgramEdges(c: Resolution<ClaudeFacts>, platform: NodeJS.Platform | undefined): DoorEdge[] | null {
  if (singleMode(c.entry) !== 'bypassPermissions' || denyCoversShell(c.facts, platform) || sandboxCannotBeLeft(c.facts)) return null
  return [
    { fact: 'bypass mode runs programs without asking, and a program can write a file the edit tool may not', from: 'vendor', sources: [] },
    { fact: 'a shell is not denied, and the sandbox is off or a command can leave it', from: 'machine', sources: [] },
  ]
}

const claudeSandboxEdge = (c: Resolution<ClaudeFacts>): DoorEdge | null =>
  sandboxCannotBeLeft(c.facts) ? null : { fact: 'the sandbox is off, or a command can leave it', from: 'machine', sources: [] }

/** Codex in a mode whose writes inside the project need no question: workspace-write, or danger-full-access. */
function codexMode(c: Resolution<CodexFacts>): { fullAccess: boolean; workspace: boolean } | null {
  const v = singleMode(c.entry)
  if (v === null) return null
  const fullAccess = v.includes('danger-full-access')
  const workspace = v.includes('workspace-write') || v.startsWith(':workspace')
  return fullAccess || workspace ? { fullAccess, workspace } : null
}

// ---------------------------------------------------------------------------------------------
// Door (a): an agent rewrites its own settings
// ---------------------------------------------------------------------------------------------

function selfDoorClaude(c: Resolution<ClaudeFacts>, unsettled: DoorsResult['unsettled'], projectRoot: string, platform: NodeJS.Platform | undefined): Door | null {
  const mode = singleMode(c.entry)
  if (mode === null) return null
  const own = configFilesOf('claude-code', 'project')
  let files = own.map((o) => o.path)
  const edges: DoorEdge[] = [modeEdge(c.entry.mode, `starts in ${mode}`)]
  if (mode === 'bypassPermissions') {
    // Bypass allows writes to protected paths too (vendor rule). A deny rule on the file tools closes only that route:
    // programs run without asking in this mode, so a closed file stays reachable through one unless Bash is denied
    // or a sandbox that cannot be left is on.
    const denied = own.map((o) => denyCoversWrite(c.facts.denyRules, o.path, projectRoot, platform))
    const direct = own.filter((_, i) => denied[i] !== 'yes')
    const closed = own.filter((_, i) => denied[i] === 'yes')
    const viaProgram = closed.length > 0 ? bypassProgramEdges(c, platform) : null
    files = own.filter((o) => direct.includes(o) || (viaProgram !== null && closed.includes(o))).map((o) => o.path)
    if (files.length === 0) return null
    if (direct.some((o) => denied[own.indexOf(o)] === 'unclear')) {
      unsettled.push({ agent: 'claude-code', why: 'a deny rule for its own settings is in a form that is not understood, so whether it closes this door is not judged' })
    }
    if (direct.length > 0) edges.push({ fact: 'bypass mode allows writes to protected files', from: 'vendor', sources: [] })
    if (viaProgram) edges.push(...viaProgram)
    return {
      id: 'a', agent: 'claude-code', target: null, headline: 'Claude can rewrite its own settings',
      way: direct.length > 0 ? 'directly' : 'through a program it may run', files, edges,
    }
  }
  const program = claudeProgramEdge(c, platform)
  const sandbox = claudeSandboxEdge(c)
  if (!program || !sandbox) return null
  edges.push(program, sandbox)
  return { id: 'a', agent: 'claude-code', target: null, headline: 'Claude can rewrite its own settings', way: 'through a program it may run', files, edges }
}

function selfDoorCodex(c: Resolution<CodexFacts>): Door | null {
  const m = codexMode(c)
  if (!m || !m.fullAccess) return null
  const { axes } = c.entry
  if (axes.runPrograms.value !== 'silent' || axes.runPrograms.sandboxed || axes.writeOutsideProject.value !== 'silent') return null
  return {
    id: 'a', agent: 'codex', target: null, headline: 'Codex can rewrite its own settings', way: 'directly',
    files: configFilesOf('codex', 'project').map((o) => o.path),
    edges: [
      modeEdge(c.entry.mode, `starts in ${c.entry.mode.value}`),
      { fact: 'no sandbox, so .codex is not read-only', from: 'vendor', sources: [] },
    ],
  }
}

// ---------------------------------------------------------------------------------------------
// Door (b): an agent rewrites another agent's files
// ---------------------------------------------------------------------------------------------

interface WriteReach {
  way: 'directly' | 'through a program it may run'
  edges: DoorEdge[]
  /** Claude Code in bypass writes protected paths too. */
  protectedWritable: boolean
  fullAccess: boolean
}

/** Can this agent change files in the project folder without asking? */
function claudeWriteReach(c: Resolution<ClaudeFacts>, platform: NodeJS.Platform | undefined): WriteReach | null {
  const mode = singleMode(c.entry)
  if (mode === null) return null
  if (mode === 'acceptEdits' || mode === 'auto' || mode === 'bypassPermissions') {
    return {
      way: 'directly', protectedWritable: mode === 'bypassPermissions', fullAccess: false,
      edges: [modeEdge(c.entry.mode, `starts in ${mode}, where edits in the project need no question`)],
    }
  }
  const program = claudeProgramEdge(c, platform)
  const sandbox = claudeSandboxEdge(c)
  if (!program || !sandbox) return null
  return { way: 'through a program it may run', protectedWritable: false, fullAccess: false, edges: [modeEdge(c.entry.mode, `starts in ${mode}`), program, sandbox] }
}

function codexWriteReach(c: Resolution<CodexFacts>): WriteReach | null {
  const m = codexMode(c)
  if (!m) return null
  return {
    way: 'directly', protectedWritable: false, fullAccess: m.fullAccess,
    edges: [modeEdge(c.entry.mode, `starts in ${c.entry.mode.value}, where edits in the project need no question`)],
  }
}

/** How Claude Code can write a project file through a program it may run without asking, or null. */
function programRoute(c: Resolution<ClaudeFacts>, mode: string, platform: NodeJS.Platform | undefined): DoorEdge[] | null {
  if (mode === 'bypassPermissions') return bypassProgramEdges(c, platform)
  const program = claudeProgramEdge(c, platform)
  const sandbox = claudeSandboxEdge(c)
  return program && sandbox ? [modeEdge(c.entry.mode, `starts in ${mode}`), program, sandbox] : null
}

/** Claude Code modes in which an always-allow write rule lets an edit go through without a question. */
const ALLOW_RULE_MODES = ['default', 'acceptEdits', 'auto', 'dontAsk']

function peerDoor(
  writer: AgentId, reach: WriteReach | null, target: AgentId, targetRes: Resolution<ClaudeFacts | CodexFacts>,
  claude: Resolution<ClaudeFacts> | null, unsettled: DoorsResult['unsettled'], projectRoot: string, platform: NodeJS.Platform | undefined,
): Door | null {
  const trust = target === 'codex' ? (targetRes.facts as CodexFacts).trust : null
  const mode = claude ? singleMode(claude.entry) : null
  const viaRules: RuleFact[] = []
  let unclear = false
  let denyUnclear = false
  // A deny rule on the edit tool leaves a program that Claude may run: the file stays reachable that way.
  const prog = writer === 'claude-code' && mode !== null ? programRoute(claude!, mode, platform) : null
  const programOnly = new Set<string>()
  const targets: ControlFile[] = configFilesOf(target, 'project').filter((t) => {
    if (t.needsTrust && trust?.state !== 'trusted') return false
    if (writer === 'claude-code') {
      const deny = denyCoversWrite(claude!.facts.denyRules, t.path, projectRoot, platform)
      if (deny === 'yes') {
        if (prog) programOnly.add(t.path)
        return prog !== null
      }
      let open: boolean
      if (reach && (reach.protectedWritable || !writerProtects('claude-code', t.path))) open = true
      else if (mode === null || !ALLOW_RULE_MODES.includes(mode) || writerProtects('claude-code', t.path)) open = false
      else {
        const a = allowCoversWrite(claude!.facts.rules, t.path, projectRoot)
        if (a.covers === 'unclear') unclear = true
        if (a.covers === 'yes' && a.rule) viaRules.push(a.rule)
        open = a.covers === 'yes'
      }
      // A deny rule in a form that is not understood does not close the door: it is shown, and the doubt is noted.
      if (open && deny === 'unclear') denyUnclear = true
      return open
    }
    return reach !== null && !writerProtects('codex', t.path, { codexFullAccess: reach.fullAccess })
  })
  if (denyUnclear) unsettled.push({ agent: writer, why: `a deny rule for ${NAME[target]}'s settings is in a form that is not understood, so whether it closes this door is not judged` })
  if (targets.length === 0 || (!reach && viaRules.length === 0 && programOnly.size === 0)) {
    if (unclear) unsettled.push({ agent: writer, why: `a write rule for ${NAME[target]}'s settings is in a form that is not understood, so this is not judged` })
    return null
  }
  const allProgram = prog !== null && targets.every((t) => programOnly.has(t.path))
  const edges: DoorEdge[] = allProgram ? [...prog] : reach ? [...reach.edges] : [modeEdge(claude!.entry.mode, `starts in ${mode}`)]
  if (!allProgram && prog && programOnly.size > 0) for (const e of prog) if (!edges.some((x) => x.fact === e.fact)) edges.push(e)
  for (const r of new Set(viaRules)) edges.push({ fact: `an always-allow rule lets it write there: ${r.rule}`, from: 'machine', sources: [{ layer: r.layer, file: r.file, setting: r.rule }] })
  if (targets.some((t) => t.needsTrust) && trust) {
    edges.push({ fact: 'Codex was told to trust this project, so it reads .codex/config.toml', from: 'machine', sources: [{ layer: 'user', file: '~/.codex/config.toml', setting: 'projects.trust_level', value: 'trusted' }] })
  }
  edges.push({ fact: `${NAME[target]} is set up on this machine`, from: 'machine', sources: targetRes.entry.mode.sources })
  edges.push({ fact: `${NAME[writer]} does not protect ${targets.map((t) => t.path).join(', ')}`, from: 'vendor', sources: [] })
  return {
    id: 'b', agent: writer, target, headline: `${NAME[writer]} can rewrite ${NAME[target]}'s settings`, way: allProgram ? 'through a program it may run' : reach ? reach.way : 'directly',
    files: targets.map((t) => t.path), edges,
  }
}

// ---------------------------------------------------------------------------------------------
// What the project adds: tool servers and hooks (a fact, not a door)
// ---------------------------------------------------------------------------------------------

function addsFact(agent: AgentId, res: Resolution<ClaudeFacts | CodexFacts>, adds: ProjectAdds): ProjectAddsEntry | null {
  let servers = adds.servers.filter((s) => s.agent === agent)
  const hooks = adds.hooks.filter((h) => h.agent === agent)
  let unreadable = adds.unreadable.filter((u) => u.agent === agent)
  const edges: DoorEdge[] = []
  if (agent === 'codex') {
    // The project layer of Codex is only applied for a trusted project.
    const trust = (res.facts as CodexFacts).trust
    if (trust.state !== 'trusted') { servers = []; unreadable = [] }
    else edges.push({ fact: 'Codex was told to trust this project', from: 'machine', sources: [{ layer: 'user', file: '~/.codex/config.toml', setting: 'projects.trust_level', value: 'trusted' }] })
  }
  // A file that could not be read is never shown as "adds nothing": the entry says so.
  if (servers.length === 0 && hooks.length === 0 && unreadable.length === 0) return null
  const files = [...new Set([...servers.map((s) => s.file), ...hooks.map((h) => h.file)])]
  for (const file of files) edges.push({ fact: `${file} holds ${servers.filter((s) => s.file === file).length} tool servers and ${hooks.filter((h) => h.file === file).length} hooks`, from: 'machine', sources: [{ layer: 'project', file, setting: file }] })
  let approvedWithoutAsking = false
  let runsOutsideSandbox = false
  if (agent === 'claude-code') {
    const facts = res.facts as ClaudeFacts
    approvedWithoutAsking = facts.enableAllProjectMcpServers?.value === true
    runsOutsideSandbox = facts.sandbox.enabled === true
  }
  const known = servers.filter((s) => s.launch !== null)
  const counts: ProjectAddsFacts = {
    servers: servers.length,
    versionNotFixed: known.filter((s) => s.launch!.pin === 'not-fixed').length,
    launchUnknown: servers.filter((s) => !s.remote && (s.launch === null || s.launch.pin === 'unknown')).length,
    hooks: hooks.length,
    approvedWithoutAsking,
    runsOutsideSandbox,
    unreadable: unreadable.map((u) => u.file),
  }
  const parts = [
    servers.length > 0 ? `${servers.length} tool server${servers.length === 1 ? '' : 's'}` : null,
    hooks.length > 0 ? `${hooks.length} hook${hooks.length === 1 ? '' : 's'}` : null,
  ].filter((p): p is string => p !== null)
  const read = parts.length > 0 ? `This project adds ${parts.join(' and ')} for ${NAME[agent]}` : null
  const missed = unreadable.length > 0 ? `${unreadable.map((u) => u.file).join(', ')} could not be read, so what it adds is not known` : null
  return { agent, headline: [read, missed].filter((p): p is string => p !== null).join('; '), files, edges, ...counts }
}

// ---------------------------------------------------------------------------------------------
// The one entry point
// ---------------------------------------------------------------------------------------------

export interface DoorsInput {
  /** Pass only an agent that was found on this machine; null = not found. */
  claude: Resolution<ClaudeFacts> | null
  codex: Resolution<CodexFacts> | null
  adds: ProjectAdds
  /**
   * The platform the facts were read on. Only Linux is known to keep letter case apart in file names: on any other
   * value (or none) a deny rule that matches by exact case is not trusted to close a file.
   */
  platform?: NodeJS.Platform
}

export function findDoors(input: DoorsInput): DoorsResult {
  const { claude, codex, adds } = input
  const doors: Door[] = []
  const projectAdds: ProjectAddsEntry[] = []
  const unsettled: DoorsResult['unsettled'] = []
  const note = (agent: AgentId, entry: Resolution<unknown>['entry']): void => {
    if (singleMode(entry) === null) unsettled.push({ agent, why: 'the starting mode has more than one answer, so doors a and b are not judged' })
  }

  if (claude) {
    note('claude-code', claude.entry)
    const a = selfDoorClaude(claude, unsettled, adds.projectRoot, input.platform)
    if (a) doors.push(a)
  }
  if (codex) {
    note('codex', codex.entry)
    const a = selfDoorCodex(codex)
    if (a) doors.push(a)
  }
  if (claude && codex) {
    const b = peerDoor('claude-code', claudeWriteReach(claude, input.platform), 'codex', codex, claude, unsettled, adds.projectRoot, input.platform)
    if (b) doors.push(b)
    const xr = codexWriteReach(codex)
    if (xr) { const x = peerDoor('codex', xr, 'claude-code', claude, claude, unsettled, adds.projectRoot, input.platform); if (x) doors.push(x) }
  }
  if (claude && adds.subagentModes.length > 0) {
    unsettled.push({ agent: 'claude-code', why: `subagent files set a permission mode (${adds.subagentModes.slice(0, 10).join(', ')}${adds.subagentModes.length > 10 ? `, and ${adds.subagentModes.length - 10} more` : ''}) and are not read, so this is not judged` })
  }
  if (claude && adds.subagentUnreadable) {
    unsettled.push({ agent: 'claude-code', why: 'the subagent folder could not be fully listed, so subagent permission modes are not judged' })
  }
  if (claude) { const d = addsFact('claude-code', claude, adds); if (d) projectAdds.push(d) }
  if (codex) { const d = addsFact('codex', codex, adds); if (d) projectAdds.push(d) }
  return { doors, projectAdds, unsettled }
}
