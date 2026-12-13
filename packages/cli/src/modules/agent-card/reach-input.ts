/**
 * agent-card/reach-input.ts: the one place that turns what the resolvers, the key-file check and the setup lock read
 * into the plain data the screen prints (screen.ts). Everything the commands need from other parts comes through here, so
 * a later change to those parts touches this file only.
 *
 * Reads settings files and checks key-file presence (lstat only). Starts nothing and sends nothing. Without the person's yes
 * the home folder and machine paths are not read: the reader answers "unreadable" for them, so those cells print "not judged".
 */
import type { SetupFacts, AgentFacts, CellFacts } from '../change-guard/types.js'
import { AXIS_KEYS, type KeyFileRef, type ReachReader, type ResolveContext, type TextRead } from './axes.js'
import { collectKeyFilePresence, type KeyFilePresence, type PresenceDeps } from './cred-presence.js'
import { claudeResolver, type ClaudeFacts } from './resolve-claude.js'
import { codexResolver } from './resolve-codex.js'
import { fsReader } from './reader.js'
import { renderAgentSetupBlock, type AgentReach, type ProjectSetup, type ReachFacts } from './screen.js'
import { hasConsent } from '../consent.js'
import { logger } from '../../utils/logger.js'

export interface GatherOptions {
  projectDir: string
  homeDir: string
  platform?: NodeJS.Platform
  /** true when the person said yes to reading the home folder. Asked after the project part, before the home part. */
  consent: () => Promise<boolean>
  reader?: ReachReader
  presence?: PresenceDeps
}

export interface Gathered {
  reach: AgentReach
  facts: ReachFacts
  setup: SetupFacts
  project: ProjectSetup
  homeStatus: 'read' | 'no-consent'
}

const inside = (root: string, p: string): boolean => p === root || p.startsWith(root.endsWith('/') ? root : `${root}/`)

/** Without a yes, only paths inside the project can be read. */
function projectOnly(inner: ReachReader, projectDir: string): ReachReader {
  const why = 'not read: no consent'
  return {
    readText: (p: string): TextRead => (inside(projectDir, p) ? inner.readText(p) : { state: 'unreadable', why }),
    readLink: (p: string) => (inside(projectDir, p) ? inner.readLink(p) : null),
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

function setupFacts(claude: ClaudeFacts | null, entries: AgentReach['agents']): SetupFacts {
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
      settings: {},
      servers: [],
      hooks: [],
      plugins: [],
      skills: [],
      instructionFiles: [],
    }
  })
  return { agents }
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

function projectSetup(claude: ClaudeFacts | null, reader: ReachReader, projectDir: string, homeStatus: 'read' | 'no-consent'): ProjectSetup {
  const mine = (claude?.rules ?? []).filter((r) => r.layer === 'project' || r.layer === 'project-local')
  const any = mine.filter((r) => r.class === 'any-program')
  let servers = 0
  const mcp = reader.readText(`${projectDir}/.mcp.json`)
  if (mcp.state === 'ok') {
    try {
      const parsed = JSON.parse(mcp.text) as { mcpServers?: unknown }
      const m = parsed.mcpServers
      if (m !== null && typeof m === 'object' && !Array.isArray(m)) servers = Object.keys(m).length
    } catch {
      servers = 0
    }
  }
  let hooks = 0
  const settings = reader.readText(`${projectDir}/.claude/settings.json`)
  if (settings.state === 'ok') {
    try {
      const h = (JSON.parse(settings.text) as { hooks?: unknown }).hooks
      if (h !== null && typeof h === 'object' && !Array.isArray(h)) hooks = Object.keys(h).length
    } catch {
      hooks = 0
    }
  }
  return {
    scope: 'project',
    machine: homeStatus === 'read' ? 'read' : 'not-read:no-consent',
    allowRules: { total: mine.length, runAnything: any.length },
    projectAdds: { servers, hooks },
    plugins: projectPlugins(reader, projectDir),
    personStep: 'shipguard agents',
    detail: {
      ...(mine[0] ? { allowFile: mine[0].file } : {}),
      ...(any[0] ? { runAnythingExample: any[0].rule } : {}),
      ...(any.some((r) => r.droppedInAuto === true) ? { ignoredInAuto: true } : {}),
    },
  }
}

export async function gatherReach(opts: GatherOptions): Promise<Gathered> {
  const platform = opts.platform ?? process.platform
  const presence = await collectKeyFilePresence({
    projectDir: opts.projectDir,
    homeDir: opts.homeDir,
    consent: opts.consent,
    ...(opts.presence ? { deps: opts.presence } : {}),
  })
  const homeStatus = presence.homeStatus
  const base = opts.reader ?? fsReader
  const reader = homeStatus === 'read' ? base : projectOnly(base, opts.projectDir)
  const rows = [...presence.project, ...(presence.home ?? [])]
  const k = refs(rows, opts.projectDir, opts.homeDir)
  const ctx: ResolveContext = { home: opts.homeDir, projectRoot: opts.projectDir, platform, keyFiles: k.found }

  const claude = claudeResolver.resolve(reader, ctx)
  const codex = codexResolver.resolve(reader, ctx)
  // An agent with no settings file or install link anywhere we may look is not installed: it gets no column.
  const seen = (paths: string[]): boolean => paths.some((p) => base.readText(p).state !== 'missing')
  const homeOk = homeStatus === 'read'
  const hasClaude = seen([`${opts.projectDir}/.claude/settings.json`, `${opts.projectDir}/.claude/settings.local.json`, ...(homeOk ? [`${opts.homeDir}/.claude/settings.json`, `${opts.homeDir}/.claude.json`] : [])]) || (homeOk && base.readLink(`${opts.homeDir}/.local/bin/claude`) !== null)
  const hasCodex = seen([`${opts.projectDir}/.codex/config.toml`, ...(homeOk ? [`${opts.homeDir}/.codex/config.toml`] : [])]) || (homeOk && ['.local/bin/codex', '.npm-global/bin/codex', '.bun/bin/codex'].some((l) => base.readLink(`${opts.homeDir}/${l}`) !== null))
  const entries = [...(hasClaude ? [claude.entry] : []), ...(hasCodex ? [codex.entry] : [])]
  const reach: AgentReach = { schemaVersion: 1, scope: homeStatus === 'read' ? 'machine' : 'project', agents: entries }
  const facts: ReachFacts = { keyFiles: { names: k.names, looked: homeStatus === 'read' ? 'project and home' : 'project', ...(k.notChecked > 0 ? { notChecked: k.notChecked } : {}) } }
  return {
    reach,
    facts,
    setup: setupFacts(claude.facts as ClaudeFacts, entries),
    project: projectSetup(claude.facts as ClaudeFacts, reader, opts.projectDir, homeStatus),
    homeStatus,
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
    if (p.allowRules.total === 0 && p.projectAdds.servers === 0 && p.projectAdds.hooks === 0 && p.plugins.state === 'none') return []
    return renderAgentSetupBlock(p)
  } catch (err) {
    logger.warn(`agent setup block skipped: ${(err as Error).message}`)
    return []
  }
}
