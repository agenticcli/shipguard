/**
 * agent-card/facts/claude-json.ts: the small part of `~/.claude.json` the agent facts keep. That file can be large (the history
 * of every project), so it is read once per run by whoever reads it first (the home additions), cut down here to what the facts
 * use, and the parsed tree is dropped. Nothing here reads a file.
 */
import { resolve as resolvePath } from 'node:path'
import type { RawServer } from './inputs.js'

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
const isPlain = (v: unknown): boolean => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'
const trimSlash = (p: string): string => (p.length > 1 && p.endsWith('/') ? p.slice(0, -1) : p)

/** Only plain values and lists of plain values; nested objects are dropped. */
export function keepPlain(o: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(o)) if (isPlain(v) || (Array.isArray(v) && v.every(isPlain))) out[k] = v
  return out
}

/** What the facts keep of `~/.claude.json`. */
export type ClaudeJsonSlice =
  | { state: 'missing' }
  | { state: 'bad' }
  | {
      state: 'ok'
      /** Top-level plain values, and under `project` this project's entry without its servers (plain values only). */
      plain: Record<string, unknown>
      /** User servers (top level) and this project's own servers. */
      servers: RawServer[]
      /** False when a server list had a shape that is not understood. */
      serversOk: boolean
      /** The trust prompt was accepted for the whole disk, the temp folder or the home folder. */
      broadTrust: boolean
    }

/** Cut a parsed `~/.claude.json` down to the slice. `projectRoot` is the folder this project's entry is keyed by. */
export function claudeJsonSlice(value: Record<string, unknown>, projectRoot: string, home: string): ClaudeJsonSlice {
  const servers: RawServer[] = []
  let serversOk = true
  const add = (table: unknown, scope: RawServer['scope']): void => {
    if (table === undefined) return
    if (!isObject(table)) { serversOk = false; return }
    for (const [name, entry] of Object.entries(table)) if (isObject(entry)) servers.push({ agent: 'claude-code', scope, file: '~/.claude.json', name, entry })
  }
  const plain = keepPlain(value)
  add(value['mcpServers'], 'user')
  let broadTrust = false
  const projects = value['projects']
  if (isObject(projects)) {
    const mine = trimSlash(resolvePath(projectRoot))
    const broad = new Set(['/', '/tmp', trimSlash(home)])
    for (const [key, entry] of Object.entries(projects)) {
      if (!isObject(entry)) continue
      const at = trimSlash(resolvePath(key))
      if (broad.has(at) && entry['hasTrustDialogAccepted'] === true) broadTrust = true
      if (at !== mine) continue
      add(entry['mcpServers'], 'local')
      const { mcpServers: _servers, ...rest } = entry
      plain['project'] = keepPlain(rest)
    }
  } else if (projects !== undefined) serversOk = false
  return { state: 'ok', plain, servers, serversOk, broadTrust }
}
