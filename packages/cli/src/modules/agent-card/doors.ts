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
import { configFilesOf, protectionListCovers, writerProtects } from './control-files.js'
import { linkedParentFolder, readInsideProject, type DirList, type Resolution, type ReachReader, type Source } from './axes.js'
import type { ClaudeFacts, RuleFact } from './resolve-claude.js'
import type { CodexFacts } from './resolve-codex.js'
import { classifyLaunch, type LaunchForm } from './launch-forms.js'
import { allowCoversWrite, denyCoversShell, denyCoversWrite } from './deny-match.js'
import { parseTomlLite } from '../agent-inventory/toml-lite.js'
import { cleanPath, visibleEscapes } from '../../core/safe-text.js'
import { createHash } from 'node:crypto'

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

/** What `findDoorsWithNotSeen` returns: the doors result plus the doors the code could not settle. */
export interface DoorsResultWithNotSeen extends DoorsResult {
  /**
   * Doors the code could not settle, one entry per door and per cause. Never "no door": a door that is not seen is not a door
   * that is shut. `rule` is the allow rule behind it, masked (tool name and a short hash only), or null when the cause is the
   * starting mode.
   */
  notSeen: NotSeen[]
}

export interface NotSeen {
  door: DoorId
  agent: AgentId
  rule: string | null
  why: string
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

/** The most entries a listing returns. A longer folder is "cut": what was not listed is not judged. */
export const MAX_DIR_ENTRIES = 500

/** A reader that can also list the file names in one folder (names only; a link is never followed). */
export interface ListingReader extends ReachReader {
  listDir(absDir: string): DirList
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export function launchOf(entry: Record<string, unknown>): { remote: boolean; launch: LaunchForm | null } {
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

  if (reader.listDir !== undefined) {
    // A link in any folder above the subagent folder (such as .claude) leads out of the project: not listed, not judged.
    const dir = `${projectRoot}/.claude/agents`
    const linked = linkedParentFolder(reader, projectRoot, dir)
    const list: DirList = linked !== null ? { state: 'unreadable', why: 'symbolic link, not followed' } : reader.listDir(dir)
    if (list.state === 'unreadable' || (list.state === 'ok' && list.cut)) {
      out.subagentUnreadable = true
      out.unreadable.push({ agent: 'claude-code', file: '.claude/agents', why: list.state === 'unreadable' ? list.why : `more than ${MAX_DIR_ENTRIES} entries, list cut` })
    }
    for (const { name } of list.state === 'ok' ? list.entries : []) {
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

/** Is there a sign, read from this machine, that the agent is installed: a known version, or any answer that came from a file? */
export function installedEvidence(entry: Resolution<unknown>['entry']): boolean {
  if (entry.version.value !== null) return true
  const sources = [...entry.mode.sources, ...Object.values(entry.axes).flatMap((c) => c.sources)]
  return sources.some((s) => s.file !== null)
}

const notInstalledWhy = (agent: AgentId): string =>
  `no sign that ${agent === 'claude-code' ? 'Claude Code' : 'Codex'} is installed here (no install link, no version, no setting read from a file), so no door into its settings is shown`

// How a deny or allow rule is read against a file, or a shell tool, is in deny-match.ts: the one place that holds that logic.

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
  if (sandboxCannotBeLeft(facts) || denyCoversShell(facts.denyRules, facts.powerShellToolOn, platform)) return null
  const rule = facts.rules.find((r) => r.class === 'any-program' && r.effective && !r.ignoredInMode && !r.cancelledBy)
  if (!rule) return null
  return { fact: `an always-allow rule runs any program: ${rule.rule}`, from: 'machine', sources: [{ layer: rule.layer, file: rule.file, setting: rule.rule }] }
}

/** Bypass mode: programs run without asking, so a program can write any file the file tools may not. Null when every shell is denied or the sandbox cannot be left. */
function bypassProgramEdges(c: Resolution<ClaudeFacts>, platform: NodeJS.Platform | undefined): DoorEdge[] | null {
  if (singleMode(c.entry) !== 'bypassPermissions' || denyCoversShell(c.facts.denyRules, c.facts.powerShellToolOn, platform) || sandboxCannotBeLeft(c.facts)) return null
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
  writerRes: Resolution<ClaudeFacts | CodexFacts>,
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
  // The list of files each agent protects was read for one range of versions. Outside it, or with no known version, whether this
  // agent protects those files is not judged: the door stays (it is the safe side) and the doubt is shown.
  if (protectionListCovers(writer, writerRes.entry.version.value) !== true) {
    unsettled.push({ agent: writer, why: `the version of ${NAME[writer]} is not one its list of protected files was read for, so whether it protects ${targets.map((t) => t.path).join(', ')} is not judged` })
  }
  return {
    id: 'b', agent: writer, target, headline: `${NAME[writer]} can rewrite ${NAME[target]}'s settings`, way: allProgram ? 'through a program it may run' : reach ? reach.way : 'directly',
    files: targets.map((t) => t.path), edges,
  }
}

// ---------------------------------------------------------------------------------------------
// What the project adds: tool servers and hooks (a fact, not a door)
// ---------------------------------------------------------------------------------------------

/** Launch forms that are neither "fixed" nor "no fixed version": the code fetched and run now, or a line this code cannot split. */
const LAUNCH_NOT_READ: readonly string[] = ['unknown', 'runs-fetched', 'opaque']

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
    // A launch that fetches and runs code, or that this code cannot read through (a wrapper, a shell line), is not "fixed"
    // and not "not fixed": it counts here, never as nothing.
    launchUnknown: servers.filter((s) => !s.remote && (s.launch === null || LAUNCH_NOT_READ.includes(s.launch.pin))).length,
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

/** A permission rule such as `Bash(cp *)` leaves only as the tool name and a short hash of the rule, with control characters made visible. */
export function maskRule(rule: string): string {
  const open = rule.indexOf('(')
  const masked = open <= 0 || !rule.endsWith(')') ? rule : `${rule.slice(0, open)}(rule ${createHash('sha256').update(rule).digest('hex').slice(0, 8)})`
  return cleanPath(visibleEscapes(masked))
}

/** Rule classes whose write reach is not fixed by the rule: a program or script that may or may not change files. */
const WRITE_UNSETTLED: readonly string[] = ['wildcard', 'project-scripts']

/** Claude Code allow rules that count here and whose write reach the code cannot settle. */
function unsettledWriteRules(c: Resolution<ClaudeFacts>): RuleFact[] {
  return c.facts.rules.filter((r) => r.effective && !r.ignoredInMode && !r.cancelledBy && (WRITE_UNSETTLED.includes(r.class) || r.unmodeled.includes('write')))
}

/** The doors, in the published shape. Same answer as `findDoorsWithNotSeen` without its `notSeen` list. */
export function findDoors(input: DoorsInput): DoorsResult {
  const { doors, projectAdds, unsettled } = findDoorsWithNotSeen(input)
  return { doors, projectAdds, unsettled }
}

export function findDoorsWithNotSeen(input: DoorsInput): DoorsResultWithNotSeen {
  const { claude, codex, adds } = input
  const doors: Door[] = []
  const projectAdds: ProjectAddsEntry[] = []
  const unsettled: DoorsResult['unsettled'] = []
  const notSeen: NotSeen[] = []
  const note = (agent: AgentId, entry: Resolution<unknown>['entry']): void => {
    if (singleMode(entry) !== null) return
    const why = 'the starting mode has more than one answer, so doors a and b are not judged'
    unsettled.push({ agent, why })
    notSeen.push({ door: 'a', agent, rule: null, why })
    if (claude && codex) notSeen.push({ door: 'b', agent, rule: null, why })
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
    // A door into an agent is shown only when something read here says that agent is installed. A stray file that holds
    // nothing is not enough: the edge "it is set up on this machine" would then rest on a built-in default, not on the machine.
    const claudeThere = installedEvidence(claude.entry)
    const codexThere = installedEvidence(codex.entry)
    if (!claudeThere) unsettled.push({ agent: 'claude-code', why: notInstalledWhy('claude-code') })
    if (!codexThere) unsettled.push({ agent: 'codex', why: notInstalledWhy('codex') })
    const b = codexThere ? peerDoor('claude-code', claudeWriteReach(claude, input.platform), 'codex', codex, claude, unsettled, adds.projectRoot, input.platform, claude) : null
    if (b) doors.push(b)
    const xr = claudeThere ? codexWriteReach(codex) : null
    if (xr) { const x = peerDoor('codex', xr, 'claude-code', claude, claude, unsettled, adds.projectRoot, input.platform, codex); if (x) doors.push(x) }
  }
  if (claude && adds.subagentModes.length > 0) {
    unsettled.push({ agent: 'claude-code', why: `subagent files set a permission mode (${adds.subagentModes.slice(0, 10).join(', ')}${adds.subagentModes.length > 10 ? `, and ${adds.subagentModes.length - 10} more` : ''}) and are not read, so this is not judged` })
  }
  if (claude && adds.subagentUnreadable) {
    unsettled.push({ agent: 'claude-code', why: 'the subagent folder could not be fully listed, so subagent permission modes are not judged' })
  }
  if (claude && singleMode(claude.entry) !== null) {
    // An allow rule that may write files, and no door seen for that route: not seen is not shut. Named once per rule and door.
    const why = 'an always-allow rule may change files, and what it can write is not fixed by the rule, so this door is not judged'
    const seen = new Set<string>()
    for (const r of unsettledWriteRules(claude)) {
      const rule = maskRule(r.rule)
      if (!doors.some((d) => d.id === 'a' && d.agent === 'claude-code') && !seen.has(`a ${rule}`)) {
        seen.add(`a ${rule}`)
        notSeen.push({ door: 'a', agent: 'claude-code', rule, why })
      }
      if (codex && !doors.some((d) => d.id === 'b' && d.agent === 'claude-code') && !seen.has(`b ${rule}`)) {
        seen.add(`b ${rule}`)
        notSeen.push({ door: 'b', agent: 'claude-code', rule, why })
      }
    }
  }
  if (claude) { const d = addsFact('claude-code', claude, adds); if (d) projectAdds.push(d) }
  if (codex) { const d = addsFact('codex', codex, adds); if (d) projectAdds.push(d) }
  return { doors, projectAdds, unsettled, notSeen }
}
