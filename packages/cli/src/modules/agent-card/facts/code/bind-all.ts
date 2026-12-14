/**
 * A local tool server whose launch line opens its port on every network interface (`--host 0.0.0.0`, a published
 * container port with no address). Yes/no only: no command, argument or address leaves this file.
 */
import type { PlainFact } from '../../../fact-rows/index.js'
import type { FactInputs, FactProducer, RawServer } from '../inputs.js'

const KEY = 'mcp.launch.bind-all-interfaces'
const ALL = /^(?:0\.0\.0\.0|::|\[::\]|\*|0:0:0:0:0:0:0:0)$/
const HOST_FLAGS = new Set(['--host', '--hostname', '-H', '--bind', '-b', '--listen', '--address', '--bind-address', '--listen-address', '--ip'])
const ENV_NAMES = /^(?:HOST|HOSTNAME|BIND|BIND_ADDR|BIND_ADDRESS|LISTEN|LISTEN_ADDR|LISTEN_ADDRESS|MCP_HOST|SERVER_HOST)$/i

/** `0.0.0.0:8080`, `[::]:8080` or a bare all-interfaces address. */
const allAddress = (v: string): boolean => ALL.test(v) || /^(?:0\.0\.0\.0|\[::\]|\*):\d+$/.test(v)

/** A container `-p` spec with no address (`8080:8080`, `:8080:8080`) or with an all-interfaces one. */
function publishesToAll(spec: string): boolean {
  const s = spec.replace(/\/(?:tcp|udp)$/i, '')
  if (/^\d+(?:-\d+)?$/.test(s)) return true
  if (/^\d+(?:-\d+)?:\d+(?:-\d+)?$/.test(s) || /^:\d+(?::\d+)?$/.test(s)) return true
  const m = /^(\[[^\]]*\]|[^:]+):\d+(?:-\d+)?:\d+(?:-\d+)?$/.exec(s)
  return m !== null && allAddress(m[1]!)
}

/** True when the words (command first) open the port to every interface. */
export function bindsAllInterfaces(words: readonly string[]): boolean {
  const container = /(?:^|[\\/])(?:docker|podman)$/.test(words[0] ?? '')
  for (let n = 0; n < words.length; n++) {
    const w = words[n]!
    const eq = w.indexOf('=')
    if (w.startsWith('-') && eq > 0 && HOST_FLAGS.has(w.slice(0, eq)) && allAddress(w.slice(eq + 1))) return true
    if (HOST_FLAGS.has(w) && allAddress(words[n + 1] ?? '')) return true
    if (!w.startsWith('-') && /^(?:0\.0\.0\.0|\[::\]):\d+$/.test(w)) return true
    if (container) {
      if ((w === '-p' || w === '--publish') && publishesToAll(words[n + 1] ?? '')) return true
      if (w.startsWith('--publish=') && publishesToAll(w.slice(10))) return true
    }
  }
  return false
}

function envBinds(entry: Record<string, unknown>): boolean {
  const env = entry['env']
  if (env === null || typeof env !== 'object' || Array.isArray(env)) return false
  return Object.entries(env as Record<string, unknown>).some(([k, v]) => ENV_NAMES.test(k) && typeof v === 'string' && ALL.test(v.trim()))
}

function read(i: FactInputs): PlainFact[] {
  let hit = false
  let ok = i.servers.complete
  for (const s of i.servers.items as RawServer[]) {
    const c = s.entry['command']
    const a = s.entry['args']
    if (c === undefined) continue
    if (typeof c !== 'string' || (a !== undefined && (!Array.isArray(a) || !a.every((x) => typeof x === 'string')))) { ok = false; continue }
    if (bindsAllInterfaces([c, ...((a as string[] | undefined) ?? [])]) || envBinds(s.entry)) hit = true
  }
  return hit ? [{ kind: 'fact', key: KEY, value: 'true' }] : ok ? [{ kind: 'fact', key: KEY, value: 'false' }] : []
}

export const BIND_ALL_PRODUCERS: readonly FactProducer[] = [read]
