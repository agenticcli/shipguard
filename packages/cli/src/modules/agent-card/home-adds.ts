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
import { claudeJsonSlice, type ClaudeJsonSlice } from './facts/claude-json.js'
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

/** One command hook: where it was declared and the command text (classified by the caller, never printed). */
export interface DeclaredHook {
  agent: AgentId
  declared: 'project' | 'user'
  file: string
  event: string
  command: string
}

export interface HomeAdds {
  servers: HomeServer[]
  /** Command hooks of the home folder (both agents) and of the Codex project files. */
  hooks: DeclaredHook[]
  /** Files that could not be read or understood. */
  unreadable: string[]
  /** The small part of `~/.claude.json` the agent facts use (this is the run's one read of that file). Absent without a yes. */
  claudeJson?: ClaudeJsonSlice
}

export const noHomeAdds = (): HomeAdds => ({ servers: [], hooks: [], unreadable: [] })

/**
 * The command hooks inside a `hooks` table of an event -> groups map. A group holds `hooks: [{ command }]` or, in the short form, a
 * `command` of its own. A shape that is not understood is `false`: the file is then listed as not read, never read as "no hooks".
 */
function hooksOf(table: unknown, agent: AgentId, declared: 'project' | 'user', file: string, into: DeclaredHook[]): boolean {
  if (table === undefined) return true
  if (!isObject(table)) return false
  let ok = true
  for (const [event, groups] of Object.entries(table)) {
    // A non-list entry (for example a trust record) is not a hook list: it is not counted and not an error.
    if (!Array.isArray(groups)) continue
    for (const g of groups) {
      if (!isObject(g)) { ok = false; continue }
      const list = Array.isArray(g['hooks']) ? g['hooks'] : [g]
      for (const h of list) {
        if (!isObject(h) || typeof h['command'] !== 'string' || h['command'].trim() === '') continue
        into.push({ agent, declared, file, event, command: h['command'] })
      }
    }
  }
  return ok
}

/** Codex hooks the project folder holds: `.codex/hooks.json` and inline hooks in `.codex/config.toml`. Call only when the project is not untrusted. */
export function readCodexProjectHooks(reader: ReachReader, projectDir: string): { hooks: DeclaredHook[]; unreadable: string[] } {
  const hooks: DeclaredHook[] = []
  const unreadable: string[] = []
  const hj = readParsed(reader, `${projectDir}/.codex/hooks.json`, 'json')
  if (hj.state === 'bad' || (hj.state === 'ok' && !hooksOf(hj.value['hooks'], 'codex', 'project', '.codex/hooks.json', hooks))) unreadable.push('.codex/hooks.json')
  const cfg = readParsed(reader, `${projectDir}/.codex/config.toml`, 'toml')
  if (cfg.state === 'bad') unreadable.push('.codex/config.toml')
  else if (cfg.state === 'ok' && !hooksOf(cfg.value['hooks'], 'codex', 'project', '.codex/config.toml', hooks)) unreadable.push('.codex/config.toml')
  return { hooks, unreadable }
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
  const out = noHomeAdds()

  const settingsFile = '~/.claude/settings.json'
  const cs = readParsed(reader, `${homeDir}/.claude/settings.json`, 'json')
  if (cs.state === 'bad' || (cs.state === 'ok' && !hooksOf(cs.value['hooks'], 'claude-code', 'user', settingsFile, out.hooks))) out.unreadable.push(settingsFile)

  const claudeFile = '~/.claude.json'
  const cj = readParsed(reader, `${homeDir}/.claude.json`, 'json', true)
  out.claudeJson = cj.state === 'ok' ? claudeJsonSlice(cj.value, projectPaths[0] ?? homeDir, homeDir) : { state: cj.state }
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
    if (!hooksOf(cx.value['hooks'], 'codex', 'user', codexFile, out.hooks)) out.unreadable.push(codexFile)
  }
  const codexHooksFile = '~/.codex/hooks.json'
  const ch = readParsed(reader, `${homeDir}/.codex/hooks.json`, 'json')
  if (ch.state === 'bad' || (ch.state === 'ok' && !hooksOf(ch.value['hooks'], 'codex', 'user', codexHooksFile, out.hooks))) out.unreadable.push(codexHooksFile)
  out.unreadable = [...new Set(out.unreadable)]
  return out
}
