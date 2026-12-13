/**
 * agent-card/home-adds.ts: the tool servers (and, below, the hooks) an agent loads from the person's own home folder, next to the
 * ones the project adds. Read only when the person said yes to reading the home folder: the reader this is given answers "unreadable"
 * for every home path otherwise, so nothing here is ever opened without that yes.
 *
 * Claude Code: `~/.claude.json` holds user-scope servers (top-level `mcpServers`) and local-scope servers
 * (`projects[<project path>].mcpServers`). That file also keeps chat history, so it goes through the large-file read.
 * Codex: `[mcp_servers.<name>]` in `~/.codex/config.toml`.
 *
 * Plain facts only: a server's own entry is handed on to the same launch checks the project's servers get; no value is kept.
 * A file that cannot be read or understood is listed, never counted as "no servers".
 */
import { resolve as resolvePath } from 'node:path'
import { parseTomlLite } from '../agent-inventory/toml-lite.js'
import type { ReachReader } from './axes.js'
import type { AgentId } from './control-files.js'

/** Where a tool server was declared: the project's own file, the person's user settings, or the person's setting for this one project. */
export type Declared = 'project' | 'user' | 'local'

export interface HomeServer {
  agent: AgentId
  name: string
  declared: 'user' | 'local'
  /** The file as the screen shows it. */
  file: string
  entry: Record<string, unknown>
}

export interface HomeAdds {
  servers: HomeServer[]
  /** Home files that could not be read or understood. */
  unreadable: string[]
}

export const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)

export type Parsed = { state: 'missing' } | { state: 'bad' } | { state: 'ok'; value: Record<string, unknown> }

/** A file read as JSON or TOML. A file that cannot be read, is a link, does not parse or is not a table is `bad`, never empty. */
export function readParsed(reader: ReachReader, path: string, kind: 'json' | 'toml', large = false): Parsed {
  const r = large && reader.readLarge !== undefined ? reader.readLarge(path) : reader.readText(path)
  if (r.state === 'missing') return { state: 'missing' }
  if (r.state !== 'ok') return { state: 'bad' }
  let value: unknown
  if (kind === 'json') {
    try {
      value = JSON.parse(r.text)
    } catch {
      return { state: 'bad' }
    }
  } else value = parseTomlLite(r.text)
  return isObject(value) ? { state: 'ok', value } : { state: 'bad' }
}

const trimSlash = (p: string): string => (p.length > 1 && p.endsWith('/') ? p.slice(0, -1) : p)

/** The user-level servers of both agents. `projectPaths` are the folders Claude Code may key a project's own servers by. */
export function readHomeAdds(reader: ReachReader, homeDir: string, projectPaths: readonly string[]): HomeAdds {
  const out: HomeAdds = { servers: [], unreadable: [] }

  const claudeFile = '~/.claude.json'
  const cj = readParsed(reader, `${homeDir}/.claude.json`, 'json', true)
  if (cj.state === 'bad') out.unreadable.push(claudeFile)
  else if (cj.state === 'ok') {
    const top = cj.value['mcpServers']
    if (top !== undefined && !isObject(top)) out.unreadable.push(claudeFile)
    else if (isObject(top)) {
      for (const [name, entry] of Object.entries(top)) if (isObject(entry)) out.servers.push({ agent: 'claude-code', name, declared: 'user', file: claudeFile, entry })
    }
    const projects = cj.value['projects']
    if (projects !== undefined && !isObject(projects)) out.unreadable.push(claudeFile)
    else if (isObject(projects)) {
      const mine = new Set(projectPaths.map((p) => trimSlash(resolvePath(p))))
      for (const [key, value] of Object.entries(projects)) {
        if (!mine.has(trimSlash(resolvePath(key))) || !isObject(value)) continue
        const local = value['mcpServers']
        if (local !== undefined && !isObject(local)) out.unreadable.push(claudeFile)
        else if (isObject(local)) {
          for (const [name, entry] of Object.entries(local)) if (isObject(entry)) out.servers.push({ agent: 'claude-code', name, declared: 'local', file: claudeFile, entry })
        }
      }
    }
  }

  const codexFile = '~/.codex/config.toml'
  const cx = readParsed(reader, `${homeDir}/.codex/config.toml`, 'toml')
  if (cx.state === 'bad') out.unreadable.push(codexFile)
  else if (cx.state === 'ok') {
    const servers = cx.value['mcp_servers']
    if (servers !== undefined && !isObject(servers)) out.unreadable.push(codexFile)
    else if (isObject(servers)) {
      for (const [name, entry] of Object.entries(servers)) if (isObject(entry)) out.servers.push({ agent: 'codex', name, declared: 'user', file: codexFile, entry })
    }
  }
  out.unreadable = [...new Set(out.unreadable)]
  return out
}
