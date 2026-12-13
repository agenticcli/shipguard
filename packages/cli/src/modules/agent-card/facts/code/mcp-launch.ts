/**
 * agent-card/facts/code/mcp-launch.ts: tool server facts the table cannot express (command lines, folders mounted into a
 * container, names declared twice, a count). Yes/no and whole numbers only: no command, argument or address leaves here.
 */
import type { PlainFact } from '../../../fact-rows/index.js'
import { fetchesAndRuns } from '../../launch-forms.js'
import type { FactInputs, RawServer } from '../inputs.js'

const FETCH = 'mcp.launch.download-run'
const PRIVILEGED = 'mcp.docker.privileged'
const SOCKET = 'mcp.docker.socket-mount'
const HOME_MOUNT = 'mcp.docker.home-mount'
const BROAD = 'mcp.launch.arg-path-broad'

/** A server's launch words: the command and its string arguments, or null when they are not plain text (cannot be judged). */
function words(s: RawServer): { command: string; args: string[] } | null {
  const c = s.entry['command']
  const a = s.entry['args']
  if (c === undefined) return null
  if (typeof c !== 'string') return null
  if (a !== undefined && (!Array.isArray(a) || !a.every((x) => typeof x === 'string'))) return null
  return { command: c, args: (a as string[] | undefined) ?? [] }
}

/** A server that launches a program (has a `command`) but whose words are not text: not understood. */
const launchBroken = (s: RawServer): boolean => s.entry['command'] !== undefined && words(s) === null

const quote = (w: string): string => (/[\s"'|;&<>$`()]/.test(w) && !w.includes("'") ? `'${w}'` : w)

const baseName = (p: string): string => (p.split(/[\\/]/).pop() ?? '').toLowerCase().replace(/\.(exe|cmd|bat)$/, '')

/** yes/no from "seen" and "every server was read": true on a hit, false only when nothing was missed. */
const yesNo = (key: string, hit: boolean, complete: boolean): PlainFact[] =>
  hit ? [{ kind: 'fact', key, value: 'true' }] : complete ? [{ kind: 'fact', key, value: 'false' }] : []

function downloadRun(i: FactInputs): PlainFact[] {
  let hit = false
  let ok = i.servers.complete
  for (const s of i.servers.items) {
    const w = words(s)
    if (w === null) { if (launchBroken(s)) ok = false; continue }
    const line = [w.command, ...w.args].map(quote).join(' ')
    if (fetchesAndRuns(line) || fetchesAndRuns(w.command) || w.args.some((a) => fetchesAndRuns(a))) hit = true
  }
  return yesNo(FETCH, hit, ok)
}

const VOLUME_FLAG = new Set(['-v', '--volume'])

/** The volume specs of a container launch's arguments, as `{ spec, mount }` (mount = the `--mount key=value,...` form). */
function volumeSpecs(args: readonly string[]): { spec: string; mount: boolean }[] {
  const out: { spec: string; mount: boolean }[] = []
  for (let n = 0; n < args.length; n++) {
    const a = args[n] ?? ''
    if (VOLUME_FLAG.has(a) || a === '--mount') {
      const next = args[n + 1]
      if (next !== undefined) out.push({ spec: next, mount: a === '--mount' })
      n++
    } else if (/^--(volume|mount)=/.test(a)) out.push({ spec: a.slice(a.indexOf('=') + 1), mount: a.startsWith('--mount') })
    else if (/^-v./.test(a) && !a.startsWith('--')) out.push({ spec: a.slice(2).replace(/^=/, ''), mount: false })
  }
  return out
}

const trimSlashes = (p: string): string => (p.length > 1 ? p.replace(/[\\/]+$/, '') || '/' : p)

/** Is this path exactly the home folder (spelled `~`, `$HOME`, `${HOME}` or the real path)? */
function isHomePath(p: string, home: string): boolean {
  const t = trimSlashes(p.trim().replace(/\\/g, '/'))
  return t === '~' || t === '$HOME' || t === '${HOME}' || t === trimSlashes(home.replace(/\\/g, '/'))
}

function mountSource(v: { spec: string; mount: boolean }): string {
  if (!v.mount) return v.spec.split(':')[0] ?? ''
  for (const part of v.spec.split(',')) {
    const m = /^(?:src|source)=(.*)$/.exec(part.trim())
    if (m !== null) return m[1] ?? ''
  }
  return ''
}

function docker(i: FactInputs): PlainFact[] {
  const seen = { priv: false, sock: false, home: false }
  let ok = i.servers.complete
  for (const s of i.servers.items) {
    const w = words(s)
    if (w === null) { if (launchBroken(s)) ok = false; continue }
    const prog = baseName(w.command)
    if (prog !== 'docker' && prog !== 'podman') continue
    if (w.args.some((a) => /^--privileged(=(true|1|yes))?$/i.test(a))) seen.priv = true
    for (const v of volumeSpecs(w.args)) {
      if (/(docker|podman)\.sock/i.test(v.spec)) seen.sock = true
      if (isHomePath(mountSource(v), i.home)) seen.home = true
    }
  }
  return [...yesNo(PRIVILEGED, seen.priv, ok), ...yesNo(SOCKET, seen.sock, ok), ...yesNo(HOME_MOUNT, seen.home, ok)]
}

/** Is this launch argument exactly the home folder or the filesystem root? */
function isBroad(a: string, home: string): boolean {
  const t = a.trim().replace(/\\/g, '/')
  if (t !== '' && /^\/+$/.test(t)) return true
  return isHomePath(t, home)
}

function broadPath(i: FactInputs): PlainFact[] {
  let hit = false
  let ok = i.servers.complete
  for (const s of i.servers.items) {
    const a = s.entry['args']
    if (a === undefined) continue
    if (!Array.isArray(a)) { ok = false; continue }
    for (const x of a) if (typeof x === 'string' && isBroad(x, i.home)) hit = true
  }
  return yesNo(BROAD, hit, ok)
}

function serverCount(i: FactInputs): PlainFact[] {
  return i.servers.complete ? [{ kind: 'fact', key: 'mcp.server.count', value: String(i.servers.items.length) }] : []
}

/** A project-scope server is declared (`.mcp.json` or a project Codex config). false when those files were read and declare none. */
function projectServers(i: FactInputs): PlainFact[] {
  const key = 'mcp.project-servers-present'
  if (i.servers.items.some((s) => s.scope === 'project')) return [{ kind: 'fact', key, value: 'true' }]
  const codexRead = i.codexLayers !== null && i.codexLayers.project.every((l) => l.state !== 'unreadable')
  const claudeRead = i.servers.complete || i.reader.pathKind(`${i.projectRoot}/.mcp.json`) === 'missing'
  return codexRead && claudeRead ? [{ kind: 'fact', key, value: 'false' }] : []
}

/** One server name declared in more than one scope or agent. */
function shadowed(i: FactInputs): PlainFact[] {
  const where = new Map<string, Set<string>>()
  for (const s of i.servers.items) {
    const set = where.get(s.name) ?? new Set<string>()
    set.add(`${s.agent}|${s.scope}`)
    where.set(s.name, set)
  }
  const hit = [...where.values()].some((set) => set.size > 1)
  return yesNo('mcp.name.shadowed', hit, i.servers.complete)
}

export const mcpLaunchFacts = (i: FactInputs): PlainFact[] => [
  ...downloadRun(i), ...docker(i), ...broadPath(i), ...serverCount(i), ...projectServers(i), ...shadowed(i),
]
