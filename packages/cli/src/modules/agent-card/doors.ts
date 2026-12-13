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
import type { Resolution, ReachReader, Source } from './axes.js'
import type { ClaudeFacts, RuleFact } from './resolve-claude.js'
import type { CodexFacts } from './resolve-codex.js'
import { classifyLaunch, type LaunchForm } from './launch-forms.js'
import { parseRule } from './run-anything.js'
import { parseTomlLite } from '../agent-inventory/toml-lite.js'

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

/** The result of listing one folder: its file names, "missing" (it does not exist), or "unreadable" (a link, or a listing error). */
export type DirList = { state: 'ok'; names: string[] } | { state: 'missing' } | { state: 'unreadable'; why: string }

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

function readJson(reader: ReachReader, abs: string): { state: 'ok'; value: Record<string, unknown> } | { state: 'missing' } | { state: 'unreadable'; why: string } {
  const r = reader.readText(abs)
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
    const list = reader.listDir(`${projectRoot}/.claude/agents`)
    if (list.state === 'unreadable') {
      out.subagentUnreadable = true
      out.unreadable.push({ agent: 'claude-code', file: '.claude/agents', why: list.why })
    }
    for (const name of list.state === 'ok' ? list.names : []) {
      if (!name.endsWith('.md')) continue
      const r = reader.readText(`${projectRoot}/.claude/agents/${name}`)
      // An unreadable subagent file may set a mode: it counts as one (never clear).
      if (r.state === 'ok' ? /^permissionMode:\s*\S/m.test(r.text.split(/\r?\n---\r?\n/)[0] ?? '') : r.state !== 'missing') out.subagentModes.push(`.claude/agents/${name}`)
    }
  }

  const mcp = readJson(reader, `${projectRoot}/.mcp.json`)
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
    const settings = readJson(reader, `${projectRoot}/${file}`)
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

  const cx = reader.readText(`${projectRoot}/.codex/config.toml`)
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
const WRITE_TOOLS = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit']

type Mode = Resolution<unknown>['entry']['mode']

/** The one start mode, or null when it has more than one answer or none. */
const singleMode = (entry: Resolution<unknown>['entry']): string | null => (entry.mode.value !== null && !entry.mode.alternatives?.length ? entry.mode.value : null)
const modeEdge = (mode: Mode, text: string): DoorEdge => ({ fact: text, from: 'machine', sources: mode.sources })

/** A deny rule that covers a write to a project-relative path. Bare tool names and match-all patterns cover everything. */
function denyCoversWrite(denyRules: ClaudeFacts['denyRules'], path: string): boolean {
  return denyRules.some((d) => {
    const p = parseRule(d.rule)
    if (!p || !WRITE_TOOLS.includes(p.tool)) return false
    if (p.spec === null || p.spec === '*' || p.spec === '**' || p.spec === '**/*') return true
    const spec = p.spec.replace(/^\.\//, '').replace(/^\/+/, '')
    const head = path.split('/')[0]!
    return spec === path || spec.startsWith(path) || spec.startsWith(`${head}/`) || spec === head
  })
}
interface WriteAllow { covers: 'yes' | 'no' | 'unclear'; rule: RuleFact | null }

/**
 * Does an always-allow write rule cover this project-relative path? Only plain paths and `folder/**` forms are
 * understood; any other form that could reach the path is "unclear" (never read as clear).
 */
function allowCoversWrite(rules: RuleFact[], path: string, projectRoot: string): WriteAllow {
  let unclear = false
  const target = path.toLowerCase()
  const root = projectRoot.replace(/\/+$/, '').toLowerCase()
  const GLOB = /[*?[\]{}!~]/
  for (const r of rules) {
    if (!r.effective || r.cancelledBy) continue
    const p = parseRule(r.rule)
    if (!p || !WRITE_TOOLS.includes(p.tool)) continue
    if (p.spec === null || p.spec === '*' || p.spec === '**' || p.spec === '**/*') return { covers: 'yes', rule: r }
    let spec = p.spec.trim().toLowerCase().replace(/^\.\//, '')
    if (/^[a-z]:|^~|(^|\/)\.\.(\/|$)|\\/.test(spec)) { unclear = true; continue }
    // A "." segment or an empty segment inside the path is not normalized: not judged.
    if (spec.replace(/^\/+/, '').replace(/\/$/, '').split('/').some((s) => s === '.' || s === '')) { unclear = true; continue }
    if (spec.startsWith('//') && (!root.startsWith('/') || root.includes('\\'))) { unclear = true; continue }
    if (spec.startsWith('//')) {
      // An absolute path: understood only when it can be placed against the project folder with certainty.
      const abs = spec.slice(1)
      if (abs === root || abs.startsWith(`${root}/`)) spec = abs.slice(root.length).replace(/^\/+/, '')
      else if (!GLOB.test(abs) && !root.startsWith(`${abs.replace(/\/$/, '')}/`)) continue
      else if (!GLOB.test(abs)) return { covers: 'yes', rule: r }
      else { unclear = true; continue }
      if (spec === '') return { covers: 'yes', rule: r }
    } else spec = spec.replace(/^\/+/, '')
    if (!GLOB.test(spec)) {
      if (spec === target || target.startsWith(`${spec.replace(/\/$/, '')}/`)) return { covers: 'yes', rule: r }
      continue
    }
    const folder = /^([^*?[\]{}!~]+?)\/(\*\*|\*\*\/\*)$/.exec(spec)
    if (folder) {
      if (target === folder[1] || target.startsWith(`${folder[1]}/`)) return { covers: 'yes', rule: r }
      continue
    }
    unclear = true
  }
  return { covers: unclear ? 'unclear' : 'no', rule: null }
}

function denyCoversShell(denyRules: ClaudeFacts['denyRules']): boolean {
  return denyRules.some((d) => {
    const p = parseRule(d.rule)
    return !!p && p.tool === 'Bash' && (p.spec === null || p.spec === '*' || p.spec === '**')
  })
}

/** Claude Code: the one run-anything rule that makes "run programs" silent with the sandbox off, or null. */
function claudeProgramEdge(c: Resolution<ClaudeFacts>): DoorEdge | null {
  const { entry, facts } = c
  const cell = entry.axes.runPrograms
  if (!cell.judged || cell.value !== 'silent' || cell.sandboxed) return null
  if (facts.sandbox.enabled === true || denyCoversShell(facts.denyRules)) return null
  const rule = facts.rules.find((r) => r.class === 'any-program' && r.effective && !r.ignoredInMode && !r.cancelledBy)
  if (!rule) return null
  return { fact: `an always-allow rule runs any program: ${rule.rule}`, from: 'machine', sources: [{ layer: rule.layer, file: rule.file, setting: rule.rule }] }
}

const claudeSandboxEdge = (c: Resolution<ClaudeFacts>): DoorEdge | null =>
  c.facts.sandbox.enabled === true ? null : { fact: 'the sandbox is not on', from: 'machine', sources: [] }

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

function selfDoorClaude(c: Resolution<ClaudeFacts>): Door | null {
  const mode = singleMode(c.entry)
  if (mode === null) return null
  const own = configFilesOf('claude-code', 'project')
  const files = own.map((o) => o.path)
  const edges: DoorEdge[] = [modeEdge(c.entry.mode, `starts in ${mode}`)]
  if (mode === 'bypassPermissions') {
    // Bypass allows writes to protected paths too (vendor rule); only a deny rule can still stop them.
    if (own.some((o) => denyCoversWrite(c.facts.denyRules, o.path))) return null
    edges.push({ fact: 'bypass mode allows writes to protected files', from: 'vendor', sources: [] })
    return { id: 'a', agent: 'claude-code', target: null, headline: 'Claude can rewrite its own settings', way: 'directly', files, edges }
  }
  const program = claudeProgramEdge(c)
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
function claudeWriteReach(c: Resolution<ClaudeFacts>): WriteReach | null {
  const mode = singleMode(c.entry)
  if (mode === null) return null
  if (mode === 'acceptEdits' || mode === 'auto' || mode === 'bypassPermissions') {
    return {
      way: 'directly', protectedWritable: mode === 'bypassPermissions', fullAccess: false,
      edges: [modeEdge(c.entry.mode, `starts in ${mode}, where edits in the project need no question`)],
    }
  }
  const program = claudeProgramEdge(c)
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

/** Claude Code modes in which an always-allow write rule lets an edit go through without a question. */
const ALLOW_RULE_MODES = ['default', 'acceptEdits', 'auto', 'dontAsk']

function peerDoor(
  writer: AgentId, reach: WriteReach | null, target: AgentId, targetRes: Resolution<ClaudeFacts | CodexFacts>,
  claude: Resolution<ClaudeFacts> | null, unsettled: DoorsResult['unsettled'], projectRoot: string,
): Door | null {
  const trust = target === 'codex' ? (targetRes.facts as CodexFacts).trust : null
  const mode = claude ? singleMode(claude.entry) : null
  const viaRules: RuleFact[] = []
  let unclear = false
  const targets: ControlFile[] = configFilesOf(target, 'project').filter((t) => {
    if (t.needsTrust && trust?.state !== 'trusted') return false
    if (writer === 'claude-code') {
      if (denyCoversWrite(claude!.facts.denyRules, t.path)) return false
      if (reach && (reach.protectedWritable || !writerProtects('claude-code', t.path))) return true
      if (mode === null || !ALLOW_RULE_MODES.includes(mode) || writerProtects('claude-code', t.path)) return false
      const a = allowCoversWrite(claude!.facts.rules, t.path, projectRoot)
      if (a.covers === 'unclear') unclear = true
      if (a.covers === 'yes' && a.rule) viaRules.push(a.rule)
      return a.covers === 'yes'
    }
    return reach !== null && !writerProtects('codex', t.path, { codexFullAccess: reach.fullAccess })
  })
  if (targets.length === 0 || (!reach && viaRules.length === 0)) {
    if (unclear) unsettled.push({ agent: writer, why: `a write rule for ${NAME[target]}'s settings is in a form that is not understood, so this is not judged` })
    return null
  }
  const edges: DoorEdge[] = reach ? [...reach.edges] : [modeEdge(claude!.entry.mode, `starts in ${mode}`)]
  for (const r of new Set(viaRules)) edges.push({ fact: `an always-allow rule lets it write there: ${r.rule}`, from: 'machine', sources: [{ layer: r.layer, file: r.file, setting: r.rule }] })
  if (targets.some((t) => t.needsTrust) && trust) {
    edges.push({ fact: 'Codex was told to trust this project, so it reads .codex/config.toml', from: 'machine', sources: [{ layer: 'user', file: '~/.codex/config.toml', setting: 'projects.trust_level', value: 'trusted' }] })
  }
  edges.push({ fact: `${NAME[target]} is set up on this machine`, from: 'machine', sources: targetRes.entry.mode.sources })
  edges.push({ fact: `${NAME[writer]} does not protect ${targets.map((t) => t.path).join(', ')}`, from: 'vendor', sources: [] })
  return {
    id: 'b', agent: writer, target, headline: `${NAME[writer]} can rewrite ${NAME[target]}'s settings`, way: reach ? reach.way : 'directly',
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
    const a = selfDoorClaude(claude)
    if (a) doors.push(a)
  }
  if (codex) {
    note('codex', codex.entry)
    const a = selfDoorCodex(codex)
    if (a) doors.push(a)
  }
  if (claude && codex) {
    const b = peerDoor('claude-code', claudeWriteReach(claude), 'codex', codex, claude, unsettled, adds.projectRoot)
    if (b) doors.push(b)
    const xr = codexWriteReach(codex)
    if (xr) { const x = peerDoor('codex', xr, 'claude-code', claude, claude, unsettled, adds.projectRoot); if (x) doors.push(x) }
  }
  if (claude && adds.subagentModes.length > 0) {
    unsettled.push({ agent: 'claude-code', why: `subagent files set a permission mode (${adds.subagentModes.join(', ')}) and are not read, so this is not judged` })
  }
  if (claude && adds.subagentUnreadable) {
    unsettled.push({ agent: 'claude-code', why: 'the subagent folder could not be listed, so subagent permission modes are not judged' })
  }
  if (claude) { const d = addsFact('claude-code', claude, adds); if (d) projectAdds.push(d) }
  if (codex) { const d = addsFact('codex', codex, adds); if (d) projectAdds.push(d) }
  return { doors, projectAdds, unsettled }
}
