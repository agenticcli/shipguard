/**
 * report/checks.ts: the Free checks, exactly as many as the code can answer today. One check is one question with its own fix;
 * it is never multiplied by the agents or the files it looks at. A check that cannot run says why, with a fixed reason.
 *
 *   Agent permissions   4 cells, starting mode, policy layer, run-any-program rules, door a, door b (two agents needed)
 *   MCP security        version not fixed, launch unknown, approved without asking, token typed in (and a note: outside the sandbox)
 *   Hooks               hook download
 *   Keys within reach   one question over the closed list of key file paths
 */
import { maskRule } from '../agent-card/doors.js'
import type { AxisKey } from '../agent-card/axes.js'
import type { KeyFilePresence } from '../agent-card/cred-presence.js'
import { REASON } from './constants.js'
import type { Basis } from './confidence.js'
import { freeAgentChecks } from './free/index.js'
import { agree, nameList, safeName } from './text.js'
import type { DimensionId, ReportAgent, ReportInput, Severity } from './types.js'

export interface CheckHit {
  title: string
  severity: Severity
  evidence: { path: string; key?: string }
  fix: string
}

export interface CodeCheck {
  id: string
  dimension: DimensionId
  practice: string
  basis: Basis
  ran: boolean
  /** When it did not run: a fixed reason, and the file when the reason names one. */
  reason?: string
  file?: string
  /** When it ran and the practice is not followed. */
  hit?: CheckHit
  /** true = a note: listed, never counted as followed or not followed. */
  note?: boolean
}

/** A line under an area that is not tied to one check (a source nobody reads yet). */
export interface InfoLine { dimension: DimensionId; reason: string; file?: string }

const ran = (c: Omit<CodeCheck, 'ran'>, hit?: CheckHit): CodeCheck => ({ ...c, ran: true, ...(hit ? { hit } : {}) })
const notRun = (c: Omit<CodeCheck, 'ran'>, reason: string, file?: string): CodeCheck => ({ ...c, ran: false, reason, ...(file !== undefined ? { file } : {}) })

// ---------------------------------------------------------------------------------------------
// Agent permissions
// ---------------------------------------------------------------------------------------------

const CELLS: Record<AxisKey, { practice: string; phrase: string; severity: Severity; fix: string }> = {
  runPrograms: { practice: 'Ask before running programs', phrase: 'runs programs without asking', severity: 'high', fix: 'Remove the always-allow rules that run programs, so the agent asks first.' },
  writeOutsideProject: { practice: 'Ask before writing outside the project', phrase: 'writes outside the project without asking', severity: 'medium', fix: 'Keep file writes inside the project, or make the agent ask before writing elsewhere.' },
  network: { practice: 'Ask before using the network', phrase: 'reaches the network without asking', severity: 'medium', fix: 'Make the agent ask before it reaches the network.' },
  readKeyFiles: { practice: 'Ask before reading key files', phrase: 'reads key files without asking', severity: 'medium', fix: 'Deny reads of key files, or make the agent ask first.' },
}

/** What one agent says about one check: it ran and (maybe) is open, or it did not run. */
type AgentState = { state: 'open' } | { state: 'closed' } | { state: 'not-run'; reason: string; file?: string }

/** The first file that could not be read, if this agent has any: every check its settings feed did not run. */
const unreadableOf = (a: ReportAgent): AgentState | null =>
  a.unreadable.length > 0
    ? { state: 'not-run', reason: REASON.couldNotRead, file: safeName(a.unreadable[0]!) }
    : a.homeNotRead === true ? { state: 'not-run', reason: REASON.homeFolderNotRead } : null

function combine(states: AgentState[], base: Omit<CodeCheck, 'ran'>, hitOf: (openIdx: number[]) => CheckHit): CodeCheck {
  const open = states.flatMap((s, i) => (s.state === 'open' ? [i] : []))
  if (open.length > 0) return ran(base, hitOf(open))
  const missing = states.find((s): s is Extract<AgentState, { state: 'not-run' }> => s.state === 'not-run')
  if (missing) return notRun(base, missing.reason, missing.file)
  return ran(base)
}

function permissionChecks(input: ReportInput): CodeCheck[] {
  const agents = input.localFacts.agents
  const out: CodeCheck[] = []
  const name = (i: number): string => safeName(agents[i]!.name)
  const names = (idx: number[]): string => nameList(idx.map((i) => agents[i]!.name))
  const noAgents = (base: Omit<CodeCheck, 'ran'>): CodeCheck => notRun(base, REASON.notSeen)

  for (const axis of ['runPrograms', 'writeOutsideProject', 'network', 'readKeyFiles'] as const) {
    const c = CELLS[axis]
    const base = { id: `permissions.cell.${axis}`, dimension: 'permissions', practice: c.practice, basis: 'direct' } as const
    if (agents.length === 0) { out.push(noAgents(base)); continue }
    const states = agents.map((a): AgentState => {
      const u = unreadableOf(a)
      if (u) return u
      const cell = a.axes[axis]
      if (!cell.judged || cell.value === null) return { state: 'not-run', reason: REASON.notSeen }
      // A program that runs unasked inside a sandbox that holds it is confined: its writes and network have their own cells.
      if (axis === 'runPrograms' && cell.sandboxed === true) return { state: 'closed' }
      return cell.value === 'silent' ? { state: 'open' } : { state: 'closed' }
    })
    out.push(combine(states, base, (idx) => ({
      title: `${names(idx)} ${agree(idx.length, c.phrase)}`, severity: c.severity, evidence: { path: safeName(agents[idx[0]!]!.id), key: axis }, fix: c.fix,
    })))
  }

  const modeBase = { id: 'permissions.mode', dimension: 'permissions', practice: 'Start in a mode that asks', basis: 'direct' } as const
  if (agents.length === 0) out.push(noAgents(modeBase))
  else {
    out.push(combine(agents.map((a): AgentState => {
      const u = unreadableOf(a)
      if (u) return u
      if (a.mode === null) return { state: 'not-run', reason: REASON.notSeen }
      // Claude Code bypassPermissions, and Codex full access with never-ask: both start with nothing asked.
      return a.mode === 'bypassPermissions' || a.mode === 'danger-full-access + never' ? { state: 'open' } : { state: 'closed' }
    }), modeBase, (idx) => ({
      title: `${names(idx)} ${agree(idx.length, 'starts')} in a mode that asks nothing`, severity: 'high', evidence: { path: safeName(agents[idx[0]!]!.id), key: 'mode' },
      fix: 'Start in a mode that asks before it acts.',
    })))
  }

  // The policy layer is a note, never counted: a layer that is delivered by a server or a device cannot be seen from disk, so the run
  // can only say it may exist. It can never be "not followed". Said only when an agent's layer was not visible.
  if (agents.some((a) => a.managedLayer === 'not-visible')) {
    out.push({ id: 'permissions.policy-layer', dimension: 'permissions', practice: 'An organization policy layer may apply that this run cannot see', basis: 'direct', ran: true, note: true })
  }

  const anyBase = { id: 'permissions.run-anything', dimension: 'permissions', practice: 'No always-allow rule that runs any program', basis: 'direct' } as const
  if (agents.length === 0) out.push(noAgents(anyBase))
  else {
    out.push(combine(agents.map((a): AgentState => {
      const u = unreadableOf(a)
      if (u) return u
      return a.runAnything.length > 0 ? { state: 'open' } : { state: 'closed' }
    }), anyBase, (idx) => {
      const first = agents[idx[0]!]!
      return {
        title: `${names(idx)} ${agree(idx.length, 'runs')} any program: ${safeName(maskRule(first.runAnything[0]!))}`, severity: 'high',
        evidence: { path: safeName(first.id), key: safeName(maskRule(first.runAnything[0]!)) },
        fix: 'Remove the always-allow rule that runs any program, or name the one program it may run.',
      }
    }))
  }

  for (const id of ['a', 'b'] as const) {
    const base = {
      id: `permissions.door.${id}`, dimension: 'permissions', basis: 'pattern',
      practice: id === 'a' ? 'An agent cannot change its own settings unasked' : "An agent cannot change another agent's settings unasked",
    } as const
    if (id === 'b' && agents.length < 2) continue
    if (agents.length === 0) { out.push(noAgents(base)); continue }
    const found = input.doors.doors.filter((d) => d.id === id)
    if (found.length > 0) {
      const d = found[0]!
      const who = safeName(agents.find((a) => a.id === d.agent)?.name ?? d.agent)
      out.push(ran(base, {
        title: id === 'a' ? `${who} can change its own settings` : `${who} can change ${safeName(agents.find((a) => a.id === d.target)?.name ?? String(d.target))} settings`,
        severity: 'medium', evidence: { path: safeName(d.files[0] ?? d.agent), key: `door ${id}` },
        fix: id === 'a' ? 'Deny writes to the agent settings files, or start in a mode that asks before it edits.' : 'Deny writes to the other agent settings files, or make the agent ask before it edits them.',
      }))
      continue
    }
    if (input.doors.notSeen.some((n) => n.door === id)) { out.push(notRun(base, REASON.notSeen)); continue }
    const u = agents.map(unreadableOf).find((s) => s !== null)
    out.push(u && u.state === 'not-run' ? notRun(base, u.reason, u.file) : ran(base))
  }
  return out
}

// ---------------------------------------------------------------------------------------------
// Servers and hooks
// ---------------------------------------------------------------------------------------------

/** Files that hold only tool servers or sub-agents, never hooks. */
const SERVER_ONLY_FILE = /(^|\/)(\.mcp\.json|\.claude\.json|\.claude\/agents)$/

function serverChecks(input: ReportInput): CodeCheck[] {
  const s = input.localFacts.servers
  const bases = [
    // Direct: the launch is parsed by the closed table of launch forms; a package spec without a version is an exact read.
    { id: 'servers.version-not-fixed', practice: 'Fix the version of each tool server', basis: 'direct' },
    // Direct: a launch the table does not recognize is an exact fact about that launch.
    { id: 'servers.launch-unknown', practice: 'Tool server launch can be read', basis: 'direct' },
    { id: 'servers.approved-without-asking', practice: 'Ask before approving project tool servers', basis: 'direct' },
    { id: 'servers.token-typed-in', practice: 'No secret typed into a tool server', basis: 'pattern' },
    { id: 'servers.hook-fetch-pipe', practice: 'No hook downloads and runs code', basis: 'pattern' },
  ] as const
  // The hook check is the "Hooks" area; every tool-server practice is "MCP security".
  const withDim = bases.map((b) => ({ ...b, dimension: b.id === 'servers.hook-fetch-pipe' ? ('hooks' as const) : ('mcp' as const) }))
  const firstUnreadable = s.unreadable[0] !== undefined ? safeName(s.unreadable[0]) : undefined
  // The Hooks area names a file that can hold hooks: a tool server list or the sub-agent folder never feeds it.
  const hookFile = s.unreadable.find((f) => !SERVER_ONLY_FILE.test(f))
  const firstHookUnreadable = hookFile !== undefined ? safeName(hookFile) : undefined
  const unreadableFor = (dim: 'mcp' | 'hooks'): string | undefined => (dim === 'hooks' ? firstHookUnreadable : firstUnreadable)
  if (!s.read) return withDim.map((b) => { const f = unreadableFor(b.dimension); return f !== undefined ? notRun(b, REASON.couldNotRead, f) : notRun(b, REASON.notSeen) })

  const where = (file: string | undefined, fallback: string): string => safeName(file ?? fallback)
  const versions = s.servers.filter((x) => x.versionNotFixed)
  const unknown = s.servers.filter((x) => x.launchUnknown)
  const tokens = s.servers.filter((x) => x.tokenTypedIn)
  const hooks = s.hooks.filter((h) => h.fetchPipe)
  const hits: (CheckHit | null)[] = [
    versions.length > 0 ? {
      title: `${nameList(versions.map((x) => x.name))}: version not fixed`, severity: 'medium',
      evidence: { path: where(versions[0]!.file, 'project tool servers'), key: safeName(versions[0]!.name) },
      fix: 'Pin each tool server to one exact version.',
    } : null,
    unknown.length > 0 ? {
      title: `${nameList(unknown.map((x) => x.name))}: launch not understood`, severity: 'low',
      evidence: { path: where(unknown[0]!.file, 'project tool servers'), key: safeName(unknown[0]!.name) },
      fix: 'Write the launch command in a plain form, so what it starts can be read.',
    } : null,
    s.approvedWithoutAsking ? {
      title: 'Every project tool server is approved without asking', severity: 'medium',
      evidence: { path: 'settings', key: 'enableAllProjectMcpServers' },
      fix: 'Turn off the setting that approves every project tool server, and approve them one by one.',
    } : null,
    tokens.length > 0 ? {
      title: `${nameList(tokens.map((x) => x.name))}: token typed in`, severity: 'high',
      evidence: { path: where(tokens[0]!.file, 'project tool servers'), key: safeName(tokens[0]!.name) },
      fix: 'Move the token out of the file and read it from the environment.',
    } : null,
    hooks.length > 0 ? {
      title: `${nameList(hooks.map((h) => h.name))}: hook downloads and runs code`, severity: 'high',
      evidence: { path: where(hooks[0]!.file, 'project hooks'), key: safeName(hooks[0]!.name) },
      fix: 'Do not pipe a download into a shell in a hook. Save the script, read it, then run it.',
    } : null,
  ]
  // A file that could not be read means a clean answer is not proven: only a hit counts as run.
  const rated = withDim.map((b, i) => {
    const hit = hits[i]
    if (hit) return ran(b, hit)
    // A launch that was not recognized cannot be judged for a fixed version: a clean answer is not proven.
    if (b.id === 'servers.version-not-fixed' && unknown.length > 0) return notRun(b, REASON.notSeen)
    const unread = unreadableFor(b.dimension)
    return unread !== undefined ? notRun(b, REASON.couldNotRead, unread) : ran(b)
  })
  // Servers and hooks start outside the sandbox: said as a note (never rated, never counted), because it is how the sandbox works.
  const noted: CodeCheck[] = s.runsOutsideSandbox && s.servers.length + s.hooks.length > 0
    ? [{ id: 'servers.outside-sandbox', dimension: 'mcp', practice: 'Tool servers and hooks run outside the sandbox', basis: 'direct', ran: true, note: true }]
    : []
  return [...rated, ...noted]
}

// ---------------------------------------------------------------------------------------------
// Keys within reach
// ---------------------------------------------------------------------------------------------

function keyCheck(input: ReportInput): { check: CodeCheck; info: InfoLine[]; extra?: CodeCheck[] } {
  const base = { id: 'keys.files', dimension: 'keys', practice: 'Keep key files out of reach', basis: 'direct' } as const
  const info: InfoLine[] = []
  const { project, home } = input.keyFiles
  const agents = input.localFacts.agents
  if (home === null) info.push({ dimension: 'keys', reason: REASON.homeFolderNotRead })
  const all: KeyFilePresence[] = [...project, ...(home ?? [])]
  const inProject = project.filter((k) => k.exists === true)
  // A file other users can open. Only plain files with a mode count (a socket, a folder or a link has no useful mode; Windows gives none).
  const open = (k: KeyFilePresence): boolean => k.exists === true && k.type !== 'directory' && k.type !== 'socket' && k.ownerOnly === false && k.name !== '~/.aws/config'
  const shared = all.filter(open)
  // An agent that can read key files without asking, and the agents whose cell was not judged.
  const reads = agents.filter((a) => a.unreadable.length === 0 && a.axes.readKeyFiles.judged && a.axes.readKeyFiles.value === 'silent')
  const notJudged = agents.some((a) => a.unreadable.length > 0 || !a.axes.readKeyFiles.judged || a.axes.readKeyFiles.value === null)
  // Key files in the home folder alone are a note: they are listed in "found" and never counted.
  const homeOnly = (home ?? []).filter((k) => k.exists === true && !open(k)).length
  const note: CodeCheck[] = homeOnly > 0
    ? [{ id: 'keys.home-present', dimension: 'keys', practice: 'Key files in the home folder are listed, not counted', basis: 'direct', ran: true, note: true }]
    : []

  const reachable = inProject.length > 0 && reads.length > 0
  if (reachable || shared.length > 0) {
    const first = reachable ? inProject[0]! : shared[0]!
    const count = reachable ? inProject.length : shared.length
    const why = reachable ? ` (${nameList(reads.map((a) => a.name))} ${agree(reads.length, 'reads')} key files without asking)` : ` (readable by others, mode ${first.mode ?? 'unknown'})`
    const fixes = [
      ...(reachable ? ['deny the agent reads of key files, or make it ask first'] : []),
      ...(shared.length > 0 ? ['make the key file readable by you only (for example mode 0600)'] : []),
    ]
    return {
      info,
      check: ran(base, {
        title: `${safeName(first.name)} within reach${why}${count > 1 ? ` and ${count - 1} more` : ''}`, severity: 'medium',
        evidence: { path: safeName(first.name) },
        fix: `${fixes.join('; ').replace(/^./, (c) => c.toUpperCase())}.`,
      }),
      ...(note.length > 0 ? { extra: note } : {}),
    }
  }
  // A project path that could not be checked is not a clean answer; nor is a key file in the project when no agent was judged.
  if (project.some((k) => k.exists === null) || (inProject.length > 0 && notJudged)) return { info, check: notRun(base, REASON.notSeen), ...(note.length > 0 ? { extra: note } : {}) }
  const homeUnread = (home ?? []).some((k) => k.exists === null)
  if (homeUnread) info.push({ dimension: 'keys', reason: REASON.homeFolderNotRead })
  return { info, check: ran(base), ...(note.length > 0 ? { extra: note } : {}) }
}

/** Every Free check, in the order the areas are printed. */
export function codeChecks(input: ReportInput): { checks: CodeCheck[]; info: InfoLine[] } {
  const info: InfoLine[] = []
  const { launchFlagsRead = false, toolDescriptionsRead = false, servers } = input.localFacts
  if (!launchFlagsRead) info.push({ dimension: 'permissions', reason: REASON.launchFlagsNotRead })
  if (!toolDescriptionsRead && servers.servers.length > 0) info.push({ dimension: 'mcp', reason: REASON.toolDescriptionsNotRead })
  // Always said: nothing reads plugin-provided servers or hooks, so the area is never silent about them.
  info.push({ dimension: 'mcp', reason: REASON.pluginPartsNotRead })
  // Every tool-server or hook file that could not be read is named once by its short name (never its text), not only the first.
  for (const f of new Set(servers.unreadable)) info.push({ dimension: 'mcp', reason: REASON.couldNotRead, file: safeName(f) })
  const keys = keyCheck(input)
  // The agent-fact checks run only when this run read the agent facts (a caller that gives none gets the checks above only).
  const facts = input.localFacts.facts
  const fromFacts = facts !== undefined ? freeAgentChecks(facts, input.localFacts.agents.map((a) => a.id)) : []
  return { checks: [...permissionChecks(input), ...serverChecks(input), keys.check, ...(keys.extra ?? []), ...fromFacts], info: [...info, ...keys.info] }
}
