/**
 * Facts from small project files and settings that the fact table cannot express: dev container flags, agent folders
 * inside dependency folders, Codex sub-agent files, broad folder trust, and the mix of "skip the prompts" modes of the
 * two agents. Names, yes/no and short words only; text and values stay in memory.
 */
import type { PlainFact } from '../../../fact-rows/index.js'
import { parseTomlLite } from '../../../agent-inventory/toml-lite.js'
import { readInsideProject } from '../../axes.js'
import { RANK, asObject } from '../../mode.js'
import type { FactInputs, FactProducer } from '../inputs.js'
import { nameValue } from '../name-value.js'

const yes = (b: boolean): string => (b ? 'true' : 'false')
const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)

// ---- dev container --------------------------------------------------------------------------------------------------

/** JSON with comments and trailing commas (what dev container files are) as plain JSON text. */
export function stripJsonComments(text: string): string {
  let out = ''
  let inStr = false
  for (let n = 0; n < text.length; n++) {
    const c = text[n]!
    if (inStr) {
      out += c
      if (c === '\\') { out += text[n + 1] ?? ''; n++ } else if (c === '"') inStr = false
    } else if (c === '"') { inStr = true; out += c }
    else if (c === '/' && text[n + 1] === '/') { while (n < text.length && text[n] !== '\n') n++; out += '\n' }
    else if (c === '/' && text[n + 1] === '*') { const e = text.indexOf('*/', n + 2); n = e < 0 ? text.length : e + 1 }
    else out += c
  }
  return out.replace(/,(\s*[}\]])/g, '$1')
}

const SECRET_DIRS = /(\.ssh|\.aws|\.gnupg|\.kube|\.netrc|\.npmrc|\.git-credentials|\.config\/gcloud|\.docker\/config)/

/** The risky flags one dev container file sets, as plain words. */
export function devcontainerFlags(o: Record<string, unknown>): string[] {
  const flags: string[] = []
  const runArgs = Array.isArray(o['runArgs']) ? o['runArgs'].filter((x): x is string => typeof x === 'string') : []
  const args = runArgs.join(' ')
  const mounts = [JSON.stringify(o['mounts'] ?? ''), typeof o['workspaceMount'] === 'string' ? o['workspaceMount'] : ''].join(' ')
  if (o['privileged'] === true || /--privileged\b/.test(args)) flags.push('privileged')
  if (/docker\.sock/.test(mounts) || /docker\.sock/.test(args)) flags.push('docker-sock-mount')
  if (o['remoteUser'] === 'root' || o['containerUser'] === 'root') flags.push('root-user')
  if ((Array.isArray(o['capAdd']) && o['capAdd'].length > 0) || /--cap-add\b/.test(args)) flags.push('cap-add')
  if (/--(?:net|network)(?:=|\s+)host\b/.test(args)) flags.push('host-network')
  if (SECRET_DIRS.test(mounts)) flags.push('credential-mount')
  return flags
}

function devcontainer(i: FactInputs): PlainFact[] {
  const flags = new Set<string>()
  let complete = true
  for (const f of ['.devcontainer/devcontainer.json', '.devcontainer.json']) {
    const t = readInsideProject(i.reader, i.projectRoot, `${i.projectRoot}/${f}`)
    if (t.state === 'missing') continue
    if (t.state !== 'ok') { complete = false; continue }
    try {
      const v: unknown = JSON.parse(stripJsonComments(t.text))
      if (!isObject(v)) { complete = false; continue }
      for (const x of devcontainerFlags(v)) flags.add(x)
    } catch {
      complete = false
    }
  }
  const key = 'sandbox.devcontainer.flag'
  if (flags.size > 0) return [...flags].sort().map((value) => ({ kind: 'fact', key, value }))
  return complete ? [{ kind: 'fact', key, value: ':none' }] : []
}

// ---- agent folders inside dependency folders --------------------------------------------------------------------------

const AGENT_NAMES = new Set(['.claude', '.codex', 'AGENTS.md', 'CLAUDE.md'])
export const DEP_ROOTS =['node_modules', 'vendor', 'third_party']
const MAX_DIRS = 200
const MAX_DEPTH = 3

function nestedAgent(i: FactInputs): PlainFact[] {
  const key = 'trust.nested-agent-folder'
  const list = i.reader.listDir
  if (list === undefined) return []
  let complete = true
  let seen = 0
  const visit = (dir: string, depth: number): boolean => {
    if (++seen > MAX_DIRS) { complete = false; return false }
    const l = list.call(i.reader, dir)
    if (l.state === 'missing') return false
    if (l.state === 'unreadable') { complete = false; return false }
    if (l.cut) complete = false
    for (const e of l.entries) if (AGENT_NAMES.has(e.name)) return true
    for (const e of l.entries) {
      if (e.name === '.bin' || e.name === '.git') continue
      if (e.kind === 'link') { complete = false; continue }
      if (e.kind === 'dir' && depth < MAX_DEPTH && visit(`${dir}/${e.name}`, depth + 1)) return true
    }
    return false
  }
  for (const r of DEP_ROOTS) {
    const abs = `${i.projectRoot}/${r}`
    const k = i.reader.pathKind(abs)
    if (k === 'missing') continue
    if (k !== 'dir') { complete = false; continue }
    if (visit(abs, 1)) return [{ kind: 'fact', key, value: 'true' }]
  }
  return complete ? [{ kind: 'fact', key, value: 'false' }] : []
}

// ---- Codex sub-agent files ------------------------------------------------------------------------------------------

function codexAgents(i: FactInputs): PlainFact[] {
  const key = 'sub.codex-agent-file.key'
  const dir = `${i.projectRoot}/.codex/agents`
  const l = i.reader.listDir === undefined ? ({ state: 'unreadable', why: 'no listing' } as const) : i.reader.listDir(dir)
  if (l.state === 'unreadable') return []
  if (l.state === 'missing') return [{ kind: 'fact', key, value: ':none' }]
  let complete = !l.cut
  const names = new Set<string>()
  for (const e of l.entries) {
    if (!e.name.endsWith('.toml')) continue
    if (e.kind !== 'file') { complete = false; continue }
    const t = readInsideProject(i.reader, i.projectRoot, `${dir}/${e.name}`)
    if (t.state === 'missing') continue
    const toml = t.state === 'ok' ? parseTomlLite(t.text) : null
    if (toml === null) { complete = false; continue }
    for (const k of Object.keys(toml)) {
      const p = nameValue(k)
      if (p !== null) names.add(p)
      else complete = false
    }
  }
  if (names.size > 0) return [...names].sort().map((value) => ({ kind: 'fact', key, value }))
  return complete ? [{ kind: 'fact', key, value: ':none' }] : []
}

// ---- modes that skip the prompts ------------------------------------------------------------------------------------------

/** Claude Code: true when the highest file that sets a start mode sets the one that skips every prompt; null when a file could not be read. */
function claudeSkips(i: FactInputs): boolean | null {
  for (const l of [...i.claudeLayers].sort((a, b) => RANK[a.layer] - RANK[b.layer])) {
    if (l.state === 'unreadable') return null
    if (l.state !== 'ok') continue
    const m = asObject(l.settings['permissions'])['defaultMode']
    if (typeof m === 'string') return m === 'bypassPermissions'
  }
  return false
}

/** Codex: true when the sandbox is off (`danger-full-access`); null when a file could not be read or a project file sets it (applies only when trusted). */
function codexSkips(i: FactInputs): boolean | null {
  const c = i.codexLayers
  if (c === null) return null
  if (c.project.some((l) => l.state === 'unreadable' || (l.state === 'ok' && 'sandbox_mode' in l.toml))) return null
  for (const l of [c.managed, c.user, c.system]) {
    if (l.state === 'unreadable') return null
    if (l.state !== 'ok') continue
    const m = l.toml['sandbox_mode']
    if (typeof m === 'string') return m === 'danger-full-access'
  }
  return false
}

function modeMix(i: FactInputs): PlainFact[] {
  const a = claudeSkips(i)
  const b = codexSkips(i)
  if (a === null || b === null) return []
  return [{ kind: 'fact', key: 'sub.agent-mode-mix', value: a && b ? 'all-skip' : a || b ? 'mixed-skip' : 'no-skip' }]
}

// ---- broad folder trust -----------------------------------------------------------------------------------------------------

const BROAD_CODEX = (home: string): Set<string> => new Set(['/', '/tmp', home.replace(/\/+$/, '')])

/**
 * Trust given to the whole disk, the home folder or the temp folder. Codex: `projects.<path>.trust_level` of the user
 * file. Claude Code: the entries of `~/.claude.json` for those folders (kept as one yes/no by the input builder), or this
 * project's own entry when the project itself is one of them.
 */
function broadTrust(i: FactInputs): PlainFact[] {
  const key = 'trust.broad-trust-grant'
  const broad = BROAD_CODEX(i.home)
  const root = i.projectRoot.replace(/\/+$/, '') || '/'
  const own = asObject(i.claudeJson?.['project'])
  if (i.claudeBroadTrust === true || (broad.has(root) && own['hasTrustDialogAccepted'] === true)) return [{ kind: 'fact', key, value: 'true' }]
  const user = i.codexLayers?.user
  if (user?.state === 'ok') {
    for (const [p, v] of Object.entries(asObject(user.toml['projects']))) {
      if (broad.has(p.replace(/\/+$/, '') || '/') && asObject(v)['trust_level'] === 'trusted') return [{ kind: 'fact', key, value: 'true' }]
    }
  }
  return user !== undefined && user.state !== 'unreadable' && i.claudeJsonRead ? [{ kind: 'fact', key, value: yes(false) }] : []
}

export const startupMisc: FactProducer = (i) => [...devcontainer(i), ...nestedAgent(i), ...codexAgents(i), ...modeMix(i), ...broadTrust(i)]
