/** Hand-coded fact producers: plugins and keys within reach (facts the table cannot express). */
import type { PlainFact } from '../../../fact-rows/index.js'
import { asObject, RANK } from '../../mode.js'
import { plainValue } from '../../row-facts.js'
import type { CodexLayer } from '../../resolve-codex.js'
import type { FactInputs, FactProducer } from '../inputs.js'
import type { TableLine } from '../table.js'
import { runTable } from '../table-run.js'
import { OFFICIAL_MARKETPLACES, pluginRecords } from './plugins-keys-records.js'

const fact = (key: string, value: string | null, kind = 'fact'): PlainFact[] => (value === null ? [] : [{ kind, key, value }])
const yesNo = (b: boolean): string => (b ? 'true' : 'false')

const codexList = (i: FactInputs): CodexLayer[] | null => {
  if (i.codexLayers === null) return null
  const c = i.codexLayers
  return [c.managed, ...c.project, c.user, c.system]
}

// ---- Codex: what a started program inherits ---------------------------------------------------------------------------------

/** `all`, `core`, `none`, or `filtered` (everything inherited, but a filter or the secret-name filter is on). */
function codexEnvInherit(i: FactInputs): PlainFact[] {
  const layers = codexList(i)
  // No Codex settings file at all: Codex may not be there, so no default is claimed.
  if (layers === null || layers.some((l) => l.state === 'unreadable') || !layers.some((l) => l.state === 'ok')) return []
  const first = (k: string): unknown => {
    for (const l of layers) {
      if (l.state !== 'ok') continue
      const v = asObject(l.toml['shell_environment_policy'])[k]
      if (v !== undefined) return v
    }
    return undefined
  }
  const inherit = first('inherit')
  const word = inherit === undefined ? 'all' : typeof inherit === 'string' ? inherit.toLowerCase() : null
  if (word === null) return []
  if (word !== 'all') return fact('key.codex-env-inherit', plainValue(word))
  const nonEmpty = (v: unknown): boolean => (Array.isArray(v) ? v.length > 0 : v !== null && typeof v === 'object' ? Object.keys(v).length > 0 : false)
  const filtered = first('ignore_default_excludes') === false || nonEmpty(first('filters')) || nonEmpty(first('include_only'))
  return fact('key.codex-env-inherit', filtered ? 'filtered' : 'all')
}

/**
 * How many environment variable names the widest Codex tool server is handed, as fixed steps: one fact per step reached
 * (`0` when no server is handed any). A served row picks the step it cares about, so no limit is judged here. A wildcard counts
 * as the top step. Nothing when the server list was not read in full or no Codex server is there.
 */
export const ENV_VAR_STEPS = [1, 5, 10, 20, 50] as const

function serverEnvVarSteps(i: FactInputs): PlainFact[] {
  if (!i.servers.complete) return []
  const codex = i.servers.items.filter((s) => s.agent === 'codex')
  if (codex.length === 0) return []
  let most = 0
  for (const s of codex) {
    const v = s.entry['env_vars']
    if (v === undefined) continue
    if (!Array.isArray(v)) return []
    most = Math.max(most, v.includes('*') ? Number.POSITIVE_INFINITY : v.length)
  }
  const reached = ENV_VAR_STEPS.filter((n) => most >= n)
  return reached.length === 0 ? fact('key.server-env-vars-at-least', '0') : reached.flatMap((n) => fact('key.server-env-vars-at-least', String(n)))
}

// ---- Claude Code: where the deny rules for key files live -------------------------------------------------------------------

const SECRET_PATH = /\.env\b|\.ssh|\.aws|\.kube|\.npmrc|\.netrc|\.git-credentials|\.docker|secret|credential|id_(?:rsa|dsa|ecdsa|ed25519)|\.pem\b|\.key\b/i

function denyReadScope(i: FactInputs): PlainFact[] {
  if (i.claudeLayers.length === 0) return []
  const hasRule = (s: Record<string, unknown>): boolean => {
    const deny = asObject(s['permissions'])['deny']
    return Array.isArray(deny) && deny.some((r) => typeof r === 'string' && /^Read\(/.test(r) && SECRET_PATH.test(r))
  }
  const layers = [...i.claudeLayers].sort((a, b) => RANK[a.layer] - RANK[b.layer])
  const wide = layers.some((l) => l.state === 'ok' && (l.layer === 'user' || l.layer === 'managed') && hasRule(l.settings))
  if (wide) return fact('key.deny-read-scope', 'user-or-managed')
  if (layers.some((l) => l.state === 'unreadable')) return []
  const project = layers.some((l) => l.state === 'ok' && (l.layer === 'project' || l.layer === 'project-local') && hasRule(l.settings))
  return fact('key.deny-read-scope', project ? 'project-only' : 'none')
}

// ---- Saved sessions: who can read them --------------------------------------------------------------------------------------

const SESSION_FILES = 6
const SESSION_DIRS = 12

/** A small bounded sample of files below a folder: their paths, and whether the walk was clean (no link, no unreadable folder). */
function sampleFiles(i: FactInputs, root: string): { files: string[]; clean: boolean } | null {
  const list = i.reader.listDir
  if (list === undefined) return null
  const files: string[] = []
  let clean = true
  let dirs = 0
  const visit = (dir: string, depth: number): void => {
    if (files.length >= SESSION_FILES || dirs >= SESSION_DIRS) return
    dirs++
    const l = list.call(i.reader, dir)
    if (l.state === 'missing') return
    if (l.state === 'unreadable') { clean = false; return }
    for (const e of l.entries) {
      if (files.length >= SESSION_FILES) return
      if (e.kind === 'file') files.push(`${dir}/${e.name}`)
      else if (e.kind === 'dir' && depth < 4) visit(`${dir}/${e.name}`, depth + 1)
      else if (e.kind === 'link') clean = false
    }
  }
  visit(root, 0)
  return { files, clean }
}

function sessionStoreModeOpen(i: FactInputs): PlainFact[] {
  if (!i.homeRead) return []
  let open = false
  let clean = true
  for (const root of [`${i.home}/.claude/projects`, `${i.home}/.codex/sessions`]) {
    const s = sampleFiles(i, root)
    if (s === null) return []
    if (!s.clean) clean = false
    for (const f of s.files) {
      const m = i.lstatMode(f)
      if (m === null) clean = false
      else if ((m & 0o044) !== 0) open = true
    }
  }
  if (open) return fact('key.session-store-mode-open', 'true')
  return clean ? fact('key.session-store-mode-open', 'false') : []
}

// ---- Plugins ----------------------------------------------------------------------------------------------------------------

/** An installed plugin of a third-party marketplace with no 40-character commit id on record. */
function thirdPartyUnpinned(i: FactInputs): PlainFact[] {
  const r = pluginRecords(i)
  if (!r.installedComplete || !r.marketplacesComplete) return []
  const local = new Set(r.marketplaces.filter((m) => m.source === 'directory' || m.source === 'file').map((m) => m.name))
  const bad = r.installed.some((p) => !OFFICIAL_MARKETPLACES.has(p.marketplace) && !local.has(p.marketplace) && p.sha === null)
  return fact('plugin.third-party-unpinned', yesNo(bad))
}

/** A third-party marketplace set to update itself, in the plugin records, Claude Code settings or Codex config. */
function marketplaceAutoUpdate(i: FactInputs): PlainFact[] {
  const r = pluginRecords(i)
  const codex = codexList(i)
  let complete = r.marketplacesComplete && codex !== null && i.claudeLayers.every((l) => l.state !== 'unreadable') && codex.every((l) => l.state !== 'unreadable')
  let on = r.marketplaces.some((m) => m.autoUpdate === true && !OFFICIAL_MARKETPLACES.has(m.name))
  for (const l of i.claudeLayers) {
    if (l.state !== 'ok') continue
    for (const [name, m] of Object.entries(asObject(l.settings['extraKnownMarketplaces']))) {
      if (!OFFICIAL_MARKETPLACES.has(name) && asObject(m)['autoUpdate'] === true) on = true
    }
  }
  for (const l of codex ?? []) {
    if (l.state !== 'ok') continue
    for (const [name, m] of Object.entries(asObject(l.toml['marketplaces']))) {
      if (!OFFICIAL_MARKETPLACES.has(name) && asObject(m)['auto_update'] === true) on = true
    }
  }
  if (on) return fact('plugin.marketplace-auto-update-on', 'true')
  if (!i.homeRead) complete = false
  return complete ? fact('plugin.marketplace-auto-update-on', 'false') : []
}

const MAX_PLUGINS = 40

/** What the installed plugins bring, by the folders they hold: hooks, monitors, mods, bin, servers, commands (`:none` when none). */
function pluginParts(i: FactInputs): PlainFact[] {
  const r = pluginRecords(i)
  if (!r.installedComplete || i.reader.listDir === undefined) return []
  const folders = [...new Set(r.installed.map((p) => p.folder))]
  if (folders.includes(null) || folders.length > MAX_PLUGINS) return []
  const parts = new Set<string>()
  for (const f of folders as string[]) {
    const l = i.reader.listDir(f)
    if (l.state === 'missing') continue
    if (l.state === 'unreadable') return []
    for (const e of l.entries) {
      if (e.name === 'hooks' || e.name === 'hooks.json') parts.add('hooks')
      else if (e.name === 'monitors') parts.add('monitors')
      else if (e.name === 'mods') parts.add('mods')
      else if (e.name === 'bin') parts.add('bin')
      else if (e.name === '.mcp.json') parts.add('servers')
      else if (e.name === 'commands') parts.add('commands')
    }
  }
  return parts.size === 0 ? fact('plugin.part', ':none') : [...parts].sort().flatMap((p) => fact('plugin.part', p))
}

// ---- Codex stores (vendor settings re-emitted under their own names) --------------------------------------------------------

const STORE_LINES: readonly TableLine[] = [
  {
    fact: 'mcp_oauth_credentials_store', kind: 'setting', source: 'codex', path: ['mcp_oauth_credentials_store'], op: 'value', unset: 'auto', expect: 'file',
  },
  {
    fact: 'cli_auth_credentials_store', kind: 'setting', source: 'codex', path: ['cli_auth_credentials_store'], op: 'value', unset: 'file', expect: 'file',
  },
]

export const PLUGINS_KEYS_PRODUCERS: readonly FactProducer[] = [
  codexEnvInherit,
  serverEnvVarSteps,
  denyReadScope,
  sessionStoreModeOpen,
  thirdPartyUnpinned,
  marketplaceAutoUpdate,
  pluginParts,
  (i) => runTable(STORE_LINES, i),
]
