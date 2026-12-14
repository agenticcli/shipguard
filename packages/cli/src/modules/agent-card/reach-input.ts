/**
 * agent-card/reach-input.ts: the one place that turns what the resolvers, the key-file check and the setup lock read
 * into the plain data the screen prints (screen.ts). Everything the commands need from other parts comes through here, so
 * a later change to those parts touches this file only.
 *
 * Reads settings files and checks key-file presence (lstat only). Starts nothing and sends nothing. Without the person's yes
 * the home folder and machine paths are not read: the reader answers "unreadable" for them, so those cells print "not judged".
 */
import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { resolve as resolvePath } from 'node:path'
import type { ChangeReport, SetupFacts, AgentFacts, CellFacts, HookFacts, InstructionFileFacts, Pinned, PluginFacts, SecretFact, ServerFacts, SettingValue, SkillFacts } from '../change-guard/types.js'
import { AXIS_KEYS, linkedParentFolder, type DirList, type KeyFileRef, type PathKind, type ReachReader, type Resolution, type ResolveContext, type TextRead } from './axes.js'
import { collectKeyFilePresence, notFollowedFolders, type KeyFilePresence, type KeyFilePresenceResult, type PresenceDeps } from './cred-presence.js'
import { findDoorsWithNotSeen, launchOf, readProjectAdds, type DoorsResultWithNotSeen, type ProjectAdds } from './doors.js'
import { collectFound, type FoundInput } from './found.js'
import { isObject, noHomeAdds, readCodexProjectHooks, readHomeAdds, readParsed, type DeclaredHook, type HomeAdds } from './home-adds.js'
import type { ReportAgent, ReportHook, ReportLocalFacts, ReportScope, ReportServer } from '../report/types.js'
import { classifyEnvValue, classifyLaunch, fetchesAndRuns, type LaunchForm } from './launch-forms.js'
import { claudeResolver, readClaudeLayers, type ClaudeFacts } from './resolve-claude.js'
import type { ClaudeDepthFacts } from './depth-claude.js'
import type { ClaudeLayers } from './mode.js'
import { buildRowFacts } from './row-facts.js'
import { codexResolver, readCodexLayers, type CodexFacts } from './resolve-codex.js'
import { buildFactInputs } from './facts/build-inputs.js'
import { agentFacts } from './facts/index.js'
import { agentPackages } from './facts/packages.js'
import { approvalFacts } from './facts/approval.js'
import { fsReader } from './reader.js'
import { cachedReader } from './read-cache.js'
import { agentLabel, renderAgentSetupBlock, type AgentReach, type ProjectSetup, type ReachFacts } from './screen.js'
import type { LocalFacts, PlainFact } from '../fact-rows/engine.js'
import { hasConsent } from '../consent.js'
import { readHistory } from '../chat-logs/history.js'
import { historyFacts, usedVsGranted, type UsedVsGrantedJson } from '../chat-logs/facts.js'
import { logger } from '../../utils/logger.js'

export interface GatherOptions {
  projectDir: string
  homeDir: string
  platform?: NodeJS.Platform
  /** true when the person said yes to reading the home folder. Asked after the project part, before the home part. */
  consent: () => Promise<boolean>
  /** true when the person said yes to reading the session history (a separate question, asked only after the home yes). Absent = no. */
  historyConsent?: () => Promise<boolean>
  reader?: ReachReader
  presence?: PresenceDeps
}

export interface Gathered {
  reach: AgentReach
  facts: ReachFacts
  setup: SetupFacts
  project: ProjectSetup
  homeStatus: 'read' | 'no-consent'
  /** What the session history shows was used, set against what the settings grant (names and counts only), or why it was not read. */
  usedVsGranted: UsedVsGrantedJson
  /** The folder every project file was read from: the nearest parent holding a `.git` entry, else the folder the command ran in. */
  projectRoot: string
  /** true when the command ran in the home folder itself: there is no project, so no findings file is written. */
  noProject: boolean
  /** Doors between agents. null when the home folder was not read: a door cannot be judged from the project part alone. */
  doors: DoorsResultWithNotSeen | null
  /** What the project's own files add (names and hashes only). */
  adds: ProjectLockFacts
  /** What the report is built from: the local facts, the key-file presence rows, and the doors (empty when the home folder was not read). */
  report: ReportSource
  /**
   * The facts served rows are matched against. Takes the change report of the setup check (null when there is no approved
   * setup) and, when known, the check's state word ('quiet' = approved and nothing changed).
   */
  rowFacts: (changes: ChangeReport | null, setupState?: string) => LocalFacts
}

export interface ReportSource {
  localFacts: ReportLocalFacts
  keyFiles: { project: KeyFilePresence[]; home: KeyFilePresence[] | null }
  doors: DoorsResultWithNotSeen
}

const NOT_READ_PINS: readonly string[] = ['unknown', 'runs-fetched', 'opaque']

/**
 * The local facts the report rates: one entry per agent read, and the project's tool servers and hooks. Plain facts only: a server
 * has a name, a file and three yes/no answers; no value, no command text.
 */
function reportLocalFacts(
  entries: AgentReach['agents'], claude: Resolution<ClaudeFacts>, codex: Resolution<CodexFacts>, projectAddsRead: ProjectAdds, adds: ProjectLockFacts, home: HomeAdds,
): ReportLocalFacts {
  const agents: ReportAgent[] = entries.map((e) => {
    const axes = {} as ReportAgent['axes']
    const isClaude = e.id === 'claude-code'
    // Codex: a program that runs inside its sandbox without a question is confined, and what leaves the sandbox has its own cells.
    // Claude Code's flag only says the sandbox is on, and a command may leave it, so it is not passed on.
    for (const k of AXIS_KEYS) axes[k] = { judged: e.axes[k].judged, value: e.axes[k].value, ...(!isClaude && e.axes[k].sandboxed ? { sandboxed: true } : {}) }
    const facts = isClaude ? claude.facts : codex.facts
    return {
      id: e.id, name: agentLabel(e.id), mode: e.mode.value, managedLayer: e.managedLayer, axes,
      runAnything: isClaude ? claude.facts.rules.filter((r) => r.effective && r.class === 'any-program').map((r) => r.rule) : [],
      // A file left unread only because there is no consent is the home folder not being read, not a broken file.
      unreadable: facts.unreadableLayers.filter((l) => l.why !== NO_CONSENT_WHY).map((l) => l.file),
      homeNotRead: facts.unreadableLayers.some((l) => l.why === NO_CONSENT_WHY),
    }
  })
  const literal = new Set(
    Object.entries(adds.servers).flatMap(([agent, list]) => list.filter((s) => s.scope === 'project' && s.secrets.some((x) => x.form === 'literal')).map((s) => `${agent}|${s.name}`)),
  )
  const servers: ReportServer[] = [
    ...projectAddsRead.servers.map((s): ReportServer => ({
      name: s.name,
      file: s.file,
      scope: 'project',
      versionNotFixed: !s.remote && s.launch !== null && s.launch.pin === 'not-fixed',
      launchUnknown: !s.remote && (s.launch === null || NOT_READ_PINS.includes(s.launch.pin)),
      tokenTypedIn: literal.has(`${s.agent}|${s.name}`),
    })),
    // The same three answers for the servers of the home folder; the entry is classified and dropped.
    ...home.servers.map((s): ReportServer => {
      const l = launchOf(s.entry)
      return {
        name: s.name,
        file: s.file,
        scope: s.declared satisfies ReportScope,
        versionNotFixed: !l.remote && l.launch !== null && l.launch.pin === 'not-fixed',
        launchUnknown: !l.remote && (l.launch === null || NOT_READ_PINS.includes(l.launch.pin)),
        tokenTypedIn: secretsOf(s.entry).some((x) => x.form === 'literal'),
      }
    }),
  ]
  // The subagent folder has its own check; only the server and hook files count here.
  const unreadable = [...projectAddsRead.unreadable.filter((u) => u.file !== '.claude/agents').map((u) => u.file), ...home.unreadable]
  return {
    agents,
    servers: {
      read: unreadable.length === 0,
      unreadable,
      servers,
      hooks: [
        ...adds.hooks.filter((h) => h.scope === 'project').map((h): ReportHook => ({ name: h.id, scope: 'project', fetchPipe: h.fetchPipe })),
        ...numberedHooks(home.hooks).map(({ h, id }): ReportHook => ({ name: id, file: h.file, scope: h.declared, fetchPipe: fetchesAndRuns(h.command) })),
      ],
      approvedWithoutAsking: claude.facts.enableAllProjectMcpServers?.value === true,
      runsOutsideSandbox: claude.facts.sandbox.enabled === true,
    },
  }
}

/** The local facts with the "found" counts added (from what the facts already hold, plus folder listings). */
function withFound(f: ReportLocalFacts, src: Omit<FoundInput, 'servers' | 'hooks'>): ReportLocalFacts {
  return { ...f, found: collectFound({ ...src, servers: f.servers.servers, hooks: f.servers.hooks }) }
}

/** What the reader answers for a path outside the project while there is no consent. */
const NO_CONSENT_WHY = 'not read: no consent'

const inside = (root: string, p: string): boolean => p === root || p.startsWith(root.endsWith('/') ? root : `${root}/`)

/**
 * A project file or folder below a linked folder is never opened or listed: it reads as a link, not followed. One guard on the
 * reader covers every project read and listing (the link check runs on the folders between the project root and the path).
 */
function noLinkedParents(inner: ReachReader, projectDir: string): ReachReader {
  const root = projectDir.replace(/(.)\/+$/, '$1')
  const linked = (p: string): boolean => p.startsWith(`${root}/`) && linkedParentFolder(inner, root, p) !== null
  const why = 'a folder above it is a link, not followed'
  return {
    ...inner,
    readText: (p: string): TextRead => (linked(p) ? { state: 'symlink' } : inner.readText(p)),
    ...(inner.readLarge === undefined ? {} : { readLarge: (p: string): TextRead => (linked(p) ? { state: 'symlink' } : inner.readLarge!(p)) }),
    ...(inner.listDir === undefined ? {} : { listDir: (p: string): DirList => (linked(p) ? { state: 'unreadable', why } : inner.listDir!(p)) }),
  }
}

/**
 * Without a yes, only paths inside the project can be read. A project folder that holds the home folder (a workspace above it)
 * still does not open the home folder: everything under home waits for the yes.
 */
function projectOnly(inner: ReachReader, projectDir: string, homeDir: string): ReachReader {
  const why = NO_CONSENT_WHY
  const home = homeDir.replace(/(.)\/+$/, '$1')
  const holdsHome = home !== projectDir && inside(projectDir, home)
  const open = (p: string): boolean => inside(projectDir, p) && !(holdsHome && inside(home, p))
  return {
    readText: (p: string): TextRead => (open(p) ? inner.readText(p) : { state: 'unreadable', why }),
    readLink: (p: string) => (open(p) ? inner.readLink(p) : null),
    // Outside the project nothing is looked at: "other" and "unreadable" are never read as "missing" or "none".
    pathKind: (p: string): PathKind => (open(p) ? inner.pathKind(p) : 'other'),
    ...(inner.readLarge === undefined ? {} : { readLarge: (p: string): TextRead => (open(p) ? inner.readLarge!(p) : { state: 'unreadable', why }) }),
    ...(inner.listDir === undefined ? {} : { listDir: (p: string): DirList => (open(p) ? inner.listDir!(p) : { state: 'unreadable', why }) }),
  }
}

const refs = (rows: readonly KeyFilePresence[], projectDir: string, homeDir: string): { found: KeyFileRef[]; names: string[]; notChecked: number } => {
  const found: KeyFileRef[] = []
  const names: string[] = []
  let notChecked = 0
  for (const r of rows) {
    if (r.exists === null) notChecked += 1
    else if (r.exists) {
      names.push(r.name)
      // Only a project file or a home file carries a place; a system file counts as the home scope.
      const rel = r.name.startsWith('~/') ? r.name.slice(2) : r.name
      const path = r.scope === 'project' ? `${projectDir}/${rel}` : r.scope === 'home' ? `${homeDir}/${rel}` : r.name
      found.push({ path, where: r.scope === 'project' ? 'project' : 'home' })
    }
  }
  return { found, names, notChecked }
}

/** What the project's own files add, in the shape the lock keeps (names, versions and hashes; never a value or a command text). */
export interface ProjectLockFacts {
  servers: Record<string, ServerFacts[]>
  /** Claude Code hooks: the project's own and the person's user settings, told apart by `scope`. */
  hooks: HookFacts[]
  /** Codex hooks: the person's `~/.codex` files and the project's `.codex` files. */
  codexHooks: HookFacts[]
  /** Project instruction files an agent loads, by agent id: path and content hash (the text itself is dropped). */
  instructionFiles: Record<string, InstructionFileFacts[]>
  /** Claude Code plugins the project settings switch on: the plain `name@marketplace` keys only. The plugin files are not read. */
  plugins: PluginFacts[]
}

/** The real path of the project root: two ways of naming one folder give one lock entry. A path that cannot be resolved is kept as written, and said. */
function realProjectPath(projectDir: string): string {
  try {
    return realpathSync(projectDir)
  } catch (err) {
    logger.warn(`agents: could not resolve the real path of the project folder, using it as written: ${(err as Error).message}`)
    return resolvePath(projectDir)
  }
}

const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex')

function pinnedOf(l: LaunchForm | null): Pinned {
  if (l === null) return 'n/a'
  switch (l.pin) {
    case 'fixed': return l.commit !== undefined ? 'sha' : /^sha256:/i.test(l.spec ?? '') ? 'digest' : 'exact'
    case 'local-file': return 'n/a'
    // Not fixed, a re-pointable tag, fetch-and-run, or a form that is not read for sure: never shown as fixed.
    default: return 'floating'
  }
}

function launchKindOf(l: LaunchForm | null): string {
  if (l === null) return 'opaque'
  switch (l.form) {
    case 'local-path': return 'local-script'
    case 'git-source': return 'git'
    case 'container-image': return 'docker'
    case 'inner-shell': return 'opaque'
    default: return l.launcher
  }
}

/** Typed-in versus referenced values of env and header tables. Names only: a value is classified and dropped. */
function secretsOf(entry: Record<string, unknown>): SecretFact[] {
  const out: SecretFact[] = []
  for (const table of ['env', 'headers', 'http_headers', 'env_http_headers']) {
    const t = entry[table]
    if (!isObject(t)) continue
    for (const [name, value] of Object.entries(t)) {
      if (typeof value !== 'string') continue
      const c = classifyEnvValue(name, value)
      if (c === 'typed-in') out.push({ name, form: 'literal' })
      else if (c === 'referenced') out.push({ name, form: 'reference' })
    }
  }
  return out
}

function serverFactsOf(name: string, entry: Record<string, unknown>, scope: ServerFacts['scope'] = 'project'): ServerFacts {
  const secrets = secretsOf(entry)
  if (typeof entry['url'] === 'string') {
    // Only the host name is kept, and only as a lock fact; the address itself goes into the hash, never into the lock.
    let host: string | null = null
    try {
      host = new URL(entry['url']).host || null
    } catch {
      host = null // not an address: the hash below still changes when the text changes
    }
    return { name, scope, launchKind: 'http-remote', pkg: null, versionText: null, pinned: 'n/a', shapeSha256: sha256(`remote\n${entry['url']}`), remoteHost: host, secrets, autoApprove: false }
  }
  const command = typeof entry['command'] === 'string' ? entry['command'] : ''
  const args = Array.isArray(entry['args']) ? entry['args'].filter((a): a is string => typeof a === 'string') : []
  const launch = classifyLaunch(command, args)
  // The shape leaves the version out, so moving a version changes the version fact and not the shape.
  const shape = [command, ...args].map((a) => (launch?.spec !== undefined && launch.spec !== '' ? a.replace(`@${launch.spec}`, '') : a)).join('\n')
  return {
    name, scope, launchKind: launchKindOf(launch), pkg: launch?.name ?? null, versionText: launch?.spec ?? null,
    pinned: pinnedOf(launch), shapeSha256: sha256(`local\n${shape}`), remoteHost: null, secrets, autoApprove: false,
  }
}

/** Names each hook `<event>#<n>`, counted per agent, place and event, so two files of one place never give one name twice. */
function numberedHooks(list: readonly DeclaredHook[]): { h: DeclaredHook; id: string }[] {
  const seen = new Map<string, number>()
  return list.map((h) => {
    const key = `${h.agent}|${h.declared}|${h.event}`
    const n = (seen.get(key) ?? 0) + 1
    seen.set(key, n)
    return { h, id: `${h.event}#${n}` }
  })
}

/**
 * Tool servers (.mcp.json for Claude Code, the project file for Codex) and hooks (both Claude settings files) in the shape the lock
 * keeps. A file that cannot be read adds nothing here: the setup block already says "not judged" for it, and the lock never learns a
 * guess.
 */
export function projectLockFacts(reader: ReachReader, projectDir: string, home: HomeAdds | null = null): ProjectLockFacts {
  const servers: Record<string, ServerFacts[]> = { 'claude-code': [], codex: [] }
  const hooks: HookFacts[] = []
  // Servers from the person's own home folder: the lock has two scopes, so a project-specific one (local) is kept as a user one.
  for (const s of home?.servers ?? []) servers[s.agent]!.push(serverFactsOf(s.name, s.entry, 'user'))
  const mcp = readParsed(reader, `${projectDir}/.mcp.json`, 'json')
  if (mcp.state === 'ok' && isObject(mcp.value['mcpServers'])) {
    for (const [name, e] of Object.entries(mcp.value['mcpServers'])) if (isObject(e)) servers['claude-code']!.push(serverFactsOf(name, e))
  }
  const codex = readParsed(reader, `${projectDir}/.codex/config.toml`, 'toml')
  if (codex.state === 'ok' && isObject(codex.value['mcp_servers'])) {
    for (const [name, e] of Object.entries(codex.value['mcp_servers'])) if (isObject(e)) servers['codex']!.push(serverFactsOf(name, e))
  }
  const seen = new Map<string, number>()
  for (const file of ['.claude/settings.json', '.claude/settings.local.json']) {
    const s = readParsed(reader, `${projectDir}/${file}`, 'json')
    if (s.state !== 'ok' || !isObject(s.value['hooks'])) continue
    for (const [event, groups] of Object.entries(s.value['hooks'])) {
      if (!Array.isArray(groups)) continue
      for (const g of groups) {
        const list = isObject(g) && Array.isArray(g['hooks']) ? g['hooks'] : []
        for (const h of list) {
          if (!isObject(h) || typeof h['command'] !== 'string' || h['command'].trim() === '') continue
          const n = (seen.get(event) ?? 0) + 1
          seen.set(event, n)
          hooks.push({ id: `${event}#${n}`, scope: 'project', event, commandSha256: sha256(h['command']), fetchPipe: fetchesAndRuns(h['command']) })
        }
      }
    }
  }
  const instructionFiles: Record<string, InstructionFileFacts[]> = { 'claude-code': [], codex: [] }
  for (const [agent, file] of [['claude-code', 'CLAUDE.md'], ['claude-code', '.claude/CLAUDE.md'], ['codex', 'AGENTS.md']] as const) {
    const t = reader.readText(`${projectDir}/${file}`)
    if (t.state === 'ok') instructionFiles[agent]!.push({ path: file, sha256: sha256(t.text) })
  }
  // Hooks from the home folder and the Codex project files: named by event and position, counted per agent and place.
  const codexHooks: HookFacts[] = []
  for (const { h, id } of numberedHooks(home?.hooks ?? [])) {
    ;(h.agent === 'claude-code' ? hooks : codexHooks).push({ id, scope: h.declared, event: h.event, commandSha256: sha256(h.command), fetchPipe: fetchesAndRuns(h.command) })
  }
  // The plugin files are not read, so a plugin has a name and a place and nothing else: a new one shows as new, a changed one does not show.
  const plugins: PluginFacts[] = projectPlugins(reader, projectDir).names.map((name) => ({ name, scope: 'project', version: null, contentSha256: null, hookSha256s: [] }))
  return { servers, hooks, codexHooks, instructionFiles, plugins }
}

/** The settings the resolver read that widen or narrow what Claude Code can do. null = not set or not a plain true/false. */
function claudeSettings(c: ClaudeFacts & Partial<ClaudeDepthFacts>): Record<string, SettingValue> {
  const out: Record<string, SettingValue> = {
    'sandbox.enabled': c.sandbox.enabled,
    'sandbox.allowUnsandboxedCommands': c.sandbox.allowUnsandboxedCommands,
    'sandbox.failIfUnavailable': c.sandbox.failIfUnavailable,
    enableAllProjectMcpServers: c.enableAllProjectMcpServers === null ? null : c.enableAllProjectMcpServers.value,
  }
  // A sub-agent file that sets its own start mode. The lock has no kind for a sub-agent, so each one is a setting named by its
  // file: a new one, or a changed mode, shows as a change since approval (never ranked as wider: the table has no such name).
  for (const d of c.depth ?? []) {
    if (d.id !== 'sub-agents') continue
    for (const s of d.sources) if (s.setting === 'permissionMode' && s.file !== null && s.value !== undefined) out[`sub-agent ${s.file} permissionMode`] = s.value
  }
  return out
}

/**
 * The skill and command files that pre-approve tools, from the depth facts the resolver already read (file, layer and tool
 * names). A skill with no `allowed-tools` is not among them, and a tool name stands for every rule of that tool: the lock
 * keeps names, so a skill that gains a tool shows as wider, and a new skill file shows as new.
 */
function skillFactsOf(c: ClaudeFacts & Partial<ClaudeDepthFacts>): SkillFacts[] {
  const out = new Map<string, SkillFacts>()
  for (const d of c.depth ?? []) {
    if (d.id !== 'skill-tools') continue
    for (const s of d.sources) {
      if (s.setting !== 'allowed-tools' || s.file === null || s.value === undefined) continue
      const parts = s.file.split('/')
      const name = parts[parts.length - 1] === 'SKILL.md' && parts.length > 1 ? parts[parts.length - 2]! : s.file.replace(/^(~|\.)\/\.claude\//, '').replace(/\.md$/, '')
      const scope = s.layer === 'user' || s.layer === 'managed' ? 'user' : 'project'
      out.set(`${scope}|${s.file}`, { name, scope, scriptSha256: null, allowedTools: s.value.split(', ').filter((t) => t !== '').map((rule) => ({ rule, runsAnything: false })) })
    }
  }
  return [...out.values()]
}

function setupFacts(claude: ClaudeFacts | null, entries: AgentReach['agents'], projectDir: string, adds: ProjectLockFacts): SetupFacts {
  const agents: AgentFacts[] = entries.map((e) => {
    const cells = {} as Record<(typeof AXIS_KEYS)[number], CellFacts>
    for (const k of AXIS_KEYS) cells[k] = { value: e.axes[k].value, judged: e.axes[k].judged, sandboxed: e.axes[k].sandboxed }
    const isClaude = e.id === 'claude-code' && claude !== null
    return {
      id: e.id,
      version: e.version.value,
      mode: e.mode.value,
      cells,
      allowRules: isClaude ? claude.rules.map((r) => ({ rule: r.rule, runsAnything: r.class === 'any-program', scope: r.layer === 'user' || r.layer === 'managed' ? 'user' : 'project' })) : [],
      denyRules: isClaude ? claude.denyRules.map((d) => d.rule) : [],
      denyLayers: isClaude ? claude.denyRules.map((d) => d.layer) : [],
      settings: isClaude ? claudeSettings(claude) : {},
      servers: adds.servers[e.id] ?? [],
      hooks: e.id === 'claude-code' ? adds.hooks : e.id === 'codex' ? adds.codexHooks : [],
      plugins: e.id === 'claude-code' ? adds.plugins : [],
      skills: isClaude ? skillFactsOf(claude) : [],
      instructionFiles: adds.instructionFiles[e.id] ?? [],
    }
  })
  return { agents, project: realProjectPath(projectDir) }
}

/** What the facts producer reads: the resolutions, the settings layers, key file presence and the project's own additions. */
interface RowFactsSource {
  claude: Resolution<ClaudeFacts> | null
  claudeLayers: ClaudeLayers | null
  codex: Resolution<CodexFacts> | null
  presence: KeyFilePresenceResult
  complete: boolean
  /** The agent facts of this run (contract keys) and the packages they name. */
  agentFacts: readonly PlainFact[]
  agentPackages: ReadonlyArray<{ name: string; version: string | null }>
}

/**
 * The facts the served rows are matched against: only what this run read from the machine. The plain facts come from
 * `buildRowFacts`; the packages come from the project's tool servers. Presence and versions, never contents.
 */
function rowFactsOf(entries: AgentReach['agents'], adds: ProjectLockFacts, src: RowFactsSource, changes: ChangeReport | null, setupState?: string): LocalFacts {
  const servers = Object.values(adds.servers).flat()
  const facts = buildRowFacts({
    claude: src.claude,
    claudeLayers: src.claudeLayers,
    codex: src.codex,
    keyFiles: { project: src.presence.project, home: src.presence.home },
    adds: { servers, hooks: [...adds.hooks, ...adds.codexHooks], complete: src.complete },
    changes,
  })
  const packages = servers.filter((s) => s.pkg !== null).map((s) => ({ name: s.pkg as string, version: s.versionText }))
  const seen = new Set(facts.map((f) => `${f.kind}\u0000${f.key}\u0000${f.value}`))
  const more = [...src.agentFacts, ...approvalFacts(changes, setupState)].filter((f) => !seen.has(`${f.kind}\u0000${f.key}\u0000${f.value}`))
  const known = new Set(packages.map((p) => `${p.name}\u0000${p.version ?? ''}`))
  const morePkgs = src.agentPackages.filter((p) => !known.has(`${p.name}\u0000${p.version ?? ''}`))
  return { agents: entries, facts: [...facts, ...more], packages: [...packages, ...morePkgs] }
}

/** A plugin key is `name@marketplace`; only keys of that plain shape are ever printed. */
const PLUGIN_KEY = /^[A-Za-z0-9._-]{1,60}@[A-Za-z0-9._-]{1,60}$/

/**
 * Plugins the project settings switch on: `enabledPlugins` entries set to true in .claude/settings.json and
 * .claude/settings.local.json. Only the names are taken; the plugin files are not read. A file that cannot be read, is not
 * JSON, or holds `enabledPlugins` in a shape that is not an object of true/false entries is `not-read`, never "none".
 */
export function projectPlugins(reader: ReachReader, projectDir: string): ProjectSetup['plugins'] {
  const names = new Set<string>()
  let count = 0
  let notRead = false
  for (const file of ['.claude/settings.json', '.claude/settings.local.json']) {
    const r = reader.readText(`${projectDir}/${file}`)
    if (r.state === 'missing') continue
    if (r.state !== 'ok') { notRead = true; continue }
    let parsed: unknown
    try {
      parsed = JSON.parse(r.text)
    } catch {
      notRead = true
      continue
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) { notRead = true; continue }
    const ep = (parsed as { enabledPlugins?: unknown }).enabledPlugins
    if (ep === undefined) continue
    if (ep === null || typeof ep !== 'object' || Array.isArray(ep)) { notRead = true; continue }
    for (const [key, value] of Object.entries(ep)) {
      if (value === true) {
        count += 1
        if (PLUGIN_KEY.test(key) && names.size < 20) names.add(key)
      } else if (value !== false) notRead = true
    }
  }
  return { state: count > 0 ? 'enabled' : notRead ? 'not-read' : 'none', count, names: [...names] }
}

type Parsed = ReturnType<typeof readParsed>

/**
 * What the project's own files add for an agent: tool servers (.mcp.json, the Codex project file) and hooks (both Claude settings
 * files, the Codex project file). A file that cannot be read or whose form is not understood is listed in `notJudged`; it never
 * counts as zero.
 */
export function projectAdds(reader: ReachReader, projectDir: string): { servers: number; hooks: number; notJudged: string[] } {
  let servers = 0
  let hooks = 0
  const notJudged: string[] = []
  const count = (file: string, parsed: Parsed, key: 'mcpServers' | 'mcp_servers' | 'hooks'): number => {
    if (parsed.state === 'missing') return 0
    if (parsed.state === 'bad') {
      if (!notJudged.includes(file)) notJudged.push(file)
      return 0
    }
    const v = parsed.value[key]
    if (v === undefined) return 0
    if (isObject(v)) return Object.keys(v).length
    if (!notJudged.includes(file)) notJudged.push(file)
    return 0
  }
  servers += count('.mcp.json', readParsed(reader, `${projectDir}/.mcp.json`, 'json'), 'mcpServers')
  for (const f of ['.claude/settings.json', '.claude/settings.local.json']) hooks += count(f, readParsed(reader, `${projectDir}/${f}`, 'json'), 'hooks')
  const codex = readParsed(reader, `${projectDir}/.codex/config.toml`, 'toml')
  servers += count('.codex/config.toml', codex, 'mcp_servers')
  hooks += count('.codex/config.toml', codex, 'hooks')
  return { servers, hooks, notJudged }
}

function projectSetup(claude: ClaudeFacts | null, reader: ReachReader, projectDir: string, homeStatus: 'read' | 'no-consent'): ProjectSetup {
  const mine = (claude?.rules ?? []).filter((r) => r.layer === 'project' || r.layer === 'project-local')
  const any = mine.filter((r) => r.class === 'any-program')
  const adds = projectAdds(reader, projectDir)
  // The launch of each tool server is read from the project's own files: a server with no fixed version is counted here, and the
  // Claude Code sandbox is read from its settings. Both are screen-only detail (the JSON carries them in `doors.projectAdds`).
  const addedServers = readProjectAdds(reader, projectDir).servers
  const unfixed = addedServers.filter((s) => s.launch !== null && s.launch.pin === 'not-fixed')
  // Same rule as the doors' `launchUnknown`: a launch that fetches and runs code, or that cannot be read, is neither fixed nor unfixed.
  const notRead = addedServers.filter((s) => !s.remote && (s.launch === null || ['unknown', 'runs-fetched', 'opaque'].includes(s.launch.pin)))
  return {
    scope: 'project',
    machine: homeStatus === 'read' ? 'read' : 'not-read:no-consent',
    allowRules: { total: mine.length, runAnything: any.length },
    projectAdds: { servers: adds.servers, hooks: adds.hooks },
    notJudged: adds.notJudged,
    plugins: projectPlugins(reader, projectDir),
    personStep: 'shipguard agents',
    detail: {
      ...(mine[0] ? { allowFile: mine[0].file } : {}),
      ...(any[0] ? { runAnythingExample: any[0].rule } : {}),
      ...(any.some((r) => r.droppedInAuto === true) ? { ignoredInAuto: true } : {}),
      ...(addedServers[0] ? { serverFile: addedServers[0].file } : {}),
      ...(unfixed.length > 0 ? { unfixed: { count: unfixed.length, example: unfixed[0]!.name } } : {}),
      ...(notRead.length > 0 ? { launchNotRead: { count: notRead.length, example: notRead[0]!.name } } : {}),
      ...(claude?.sandbox.enabled === true ? { runsOutsideSandbox: true } : {}),
    },
  }
}

/**
 * The project root: the nearest folder (the current one or a parent) that holds a `.git` entry, else the current folder. Only the
 * existence of `.git` is looked at (no file is opened). The walk stops before the home folder, so a dotfiles repository there never
 * makes the whole home folder "the project".
 */
export function projectRootOf(reader: ReachReader, startDir: string, homeDir: string): string {
  const home = homeDir.replace(/\/+$/, '')
  for (let dir = startDir.replace(/(.)\/+$/, '$1'); ;) {
    if (dir === home) return startDir
    const k = reader.pathKind(`${dir}/.git`)
    if (k === 'dir' || k === 'file') return dir
    const up = dir.slice(0, dir.lastIndexOf('/'))
    if (up === '' || up === dir) return startDir
    dir = up
  }
}

/**
 * The stand-in project folder when there is no project. It lies below a device file, so no folder or link can ever be planted
 * there (by anyone but root) and nothing under the home folder is involved: every read below it just fails as "missing".
 */
const NO_PROJECT_DIR = '/dev/null/no-project'

export async function gatherReach(given: GatherOptions): Promise<Gathered> {
  // One run is one snapshot: every path is asked of the disk once, whoever asks (the checks, the lock facts, the paid-row facts).
  const base = cachedReader(given.reader ?? fsReader)
  const projectRoot = projectRootOf(base, given.projectDir, given.homeDir)
  // Run from the home folder itself there is no project: every file under home is a home file, read only with consent. The
  // project readers get a path that holds nothing, so no home value is ever taken as a project value. A workspace folder that
  // holds the home folder is a project (its own files are read); the files under home inside it still wait for the yes.
  const homeTrimmed = given.homeDir.replace(/(.)\/+$/, '$1')
  const noProject = projectRoot.replace(/(.)\/+$/, '$1') === homeTrimmed
  const opts: GatherOptions = { ...given, projectDir: noProject ? NO_PROJECT_DIR : projectRoot }
  const platform = opts.platform ?? process.platform
  const presence = await collectKeyFilePresence({
    projectDir: opts.projectDir,
    homeDir: opts.homeDir,
    consent: opts.consent,
    deps: { ...(opts.presence ?? {}), platform: opts.presence?.platform ?? platform },
  })
  const homeStatus = presence.homeStatus
  const reader = noLinkedParents(homeStatus === 'read' ? base : projectOnly(base, opts.projectDir, opts.homeDir), opts.projectDir)
  const rows = [...presence.project, ...(presence.home ?? [])]
  const k = refs(rows, opts.projectDir, opts.homeDir)
  const ctx: ResolveContext = { home: opts.homeDir, projectRoot: opts.projectDir, platform, keyFiles: k.found }

  const claude = claudeResolver.resolve(reader, ctx)
  const codex = codexResolver.resolve(reader, ctx)
  // An agent with no settings file or install link anywhere we may look is not installed: it gets no column.
  const seen = (paths: string[]): boolean => paths.some((p) => base.pathKind(p) !== 'missing')
  const homeOk = homeStatus === 'read'
  const hasClaude = seen([`${opts.projectDir}/.claude/settings.json`, `${opts.projectDir}/.claude/settings.local.json`, ...(homeOk ? [`${opts.homeDir}/.claude/settings.json`, `${opts.homeDir}/.claude.json`] : [])]) || (homeOk && base.readLink(`${opts.homeDir}/.local/bin/claude`) !== null)
  const hasCodex = seen([`${opts.projectDir}/.codex/config.toml`, ...(homeOk ? [`${opts.homeDir}/.codex/config.toml`] : [])]) || (homeOk && ['.local/bin/codex', '.npm-global/bin/codex', '.bun/bin/codex'].some((l) => base.readLink(`${opts.homeDir}/${l}`) !== null))
  const entries = [...(hasClaude ? [claude.entry] : []), ...(hasCodex ? [codex.entry] : [])]
  const reach: AgentReach = { schemaVersion: 1, scope: homeStatus === 'read' ? 'machine' : 'project', agents: entries }
  const linked = notFollowedFolders(rows)
  const facts: ReachFacts = {
    keyFiles: {
      names: k.names,
      looked: homeStatus === 'read' ? 'project and home' : 'project',
      ...(k.notChecked > 0 ? { notChecked: k.notChecked } : {}),
      ...(linked.length > 0 ? { notFollowed: linked } : {}),
    },
  }
  // The person's own servers and hooks: read only with the yes (the reader answers "unreadable" for the home folder otherwise, and
  // nothing is opened). The Codex project hooks files come in too, unless the project is marked untrusted (then Codex loads none).
  const home: HomeAdds = homeOk ? readHomeAdds(reader, opts.homeDir, [...new Set([projectRoot, given.projectDir])]) : noHomeAdds()
  if ((codex.facts as CodexFacts).trust.state !== 'untrusted') {
    const cp = readCodexProjectHooks(reader, opts.projectDir)
    home.hooks.push(...cp.hooks)
    home.unreadable.push(...cp.unreadable)
  }
  const adds = projectLockFacts(reader, opts.projectDir, home)
  // The agent facts (servers, hooks, skills, startup files, plugins, keys): read once, through the same one-snapshot reader, with
  // the part of `~/.claude.json` the home additions kept (that file is read once per run).
  const claudeLayers = readClaudeLayers(reader, ctx).layers
  const versionOf = (id: string): string | null => entries.find((e) => e.id === id)?.version.value ?? null
  const factInputs = buildFactInputs({
    reader, ctx, homeRead: homeOk, claudeLayers,
    codexLayers: hasCodex ? readCodexLayers(reader, ctx).layers : null,
    versions: { 'claude-code': versionOf('claude-code'), codex: versionOf('codex') },
    claudeJson: home.claudeJson ?? { state: 'missing' },
  })
  // Session history: only after the home yes and its own yes, Claude Code only; names and counts, then dropped.
  let usedGranted: UsedVsGrantedJson = { read: false, reason: !homeOk ? 'home-folder-not-read' : !hasClaude ? 'no-claude-code' : 'not-allowed' }
  if (homeOk && hasClaude && opts.historyConsent !== undefined && (await opts.historyConsent())) {
    usedGranted = usedVsGranted(factInputs, await readHistory(`${opts.homeDir}/.claude/projects`))
  }
  const plainFacts = [...(hasClaude || hasCodex ? agentFacts(factInputs) : []), ...(usedGranted.read ? historyFacts(usedGranted) : [])]
  const agentPkgs = hasClaude || hasCodex ? agentPackages(factInputs) : []
  let doors: DoorsResultWithNotSeen | null = null
  const projectAddsRead: ProjectAdds = readProjectAdds(reader, opts.projectDir)
  if (homeOk) {
    doors = findDoorsWithNotSeen({ claude: hasClaude ? (claude as Resolution<ClaudeFacts>) : null, codex: hasCodex ? (codex as Resolution<CodexFacts>) : null, adds: projectAddsRead, platform })
  }
  return {
    reach,
    facts,
    setup: setupFacts(claude.facts as ClaudeFacts, entries, projectRoot, adds),
    project: projectSetup(claude.facts as ClaudeFacts, reader, opts.projectDir, homeStatus),
    homeStatus,
    usedVsGranted: usedGranted,
    projectRoot,
    noProject,
    doors,
    adds,
    report: {
      localFacts: {
        ...withFound(reportLocalFacts(entries, claude as Resolution<ClaudeFacts>, codex as Resolution<CodexFacts>, projectAddsRead, adds, home), {
          reader, projectRoot: opts.projectDir, homeDir: opts.homeDir, homeRead: homeOk, keyFiles: { project: presence.project, home: presence.home },
        }),
        facts: plainFacts,
      },
      keyFiles: { project: presence.project, home: presence.home },
      doors: doors ?? { doors: [], projectAdds: [], unsettled: [], notSeen: [] },
    },
    rowFacts: (changes, setupState) =>
      rowFactsOf(entries, adds, {
        claude: claude as Resolution<ClaudeFacts>,
        claudeLayers,
        codex: codex as Resolution<CodexFacts>,
        presence,
        // Complete only when no project file was left unread (an unreadable or not understood file is "not judged").
        complete: projectAdds(reader, opts.projectDir).notJudged.length === 0 && home.unreadable.length === 0,
        agentFacts: plainFacts,
        agentPackages: agentPkgs,
      }, changes, setupState),
  }
}

/**
 * The lines the scan prints above its result: the project agent block, or nothing when this project adds nothing for an
 * agent to use. No question is asked during a scan: the home folder is read only when a stored yes exists.
 * Any failure returns no lines and is logged; a scan never fails because of this block.
 */
export async function scanAgentBlock(projectDir: string, homeDir: string, deps: { stored?: () => boolean; reader?: ReachReader } = {}): Promise<string[]> {
  try {
    const stored = deps.stored ?? (() => hasConsent('agent-reach-read'))
    const g = await gatherReach({ projectDir, homeDir, consent: async () => stored(), ...(deps.reader ? { reader: deps.reader } : {}) })
    const p = g.project
    if (p.allowRules.total === 0 && p.projectAdds.servers === 0 && p.projectAdds.hooks === 0 && p.plugins.state === 'none' && p.notJudged.length === 0) return []
    return renderAgentSetupBlock(p)
  } catch (err) {
    logger.warn(`agent setup block skipped: ${(err as Error).message}`)
    return []
  }
}
