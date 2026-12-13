/**
 * agent-card/facts/build-inputs.ts: reads, once, every file the agent fact producers look at, through the consent-bounded
 * reader (no link followed; without a yes every home path answers "unreadable", so home sources come back incomplete).
 * Nothing here judges anything: entries are parsed and kept in memory for the producers, then dropped.
 */
import { lstatSync } from 'node:fs'
import { resolve as resolvePath } from 'node:path'
import type { ReachReader, ResolveContext } from '../axes.js'
import { asObject, type ClaudeLayer, type ClaudeLayers } from '../mode.js'
import type { CodexLayer, CodexLayers } from '../resolve-codex.js'
import { parseFrontmatter, walkFiles } from '../depth-common.js'
import type { AgentId, FactInputs, RawHook, RawMarkdown, RawServer, ReadList, Scope } from './inputs.js'

export interface BuildInputsOptions {
  reader: ReachReader
  ctx: ResolveContext
  homeRead: boolean
  claudeLayers: ClaudeLayers
  codexLayers: CodexLayers | null
  versions?: { 'claude-code': string | null; codex: string | null }
  /** Test hook: file mode bits without touching the disk. */
  lstatMode?: (absPath: string) => number | null
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)

/** Mode bits from lstat (never follows a link). null on any error, on Windows, or without a yes for a home path. */
function realLstatMode(homeRead: boolean, projectRoot: string, platform: NodeJS.Platform): (p: string) => number | null {
  return (p) => {
    if (platform === 'win32') return null
    const inside = p === projectRoot || p.startsWith(`${projectRoot}/`)
    if (!homeRead && !inside) return null
    try {
      const st = lstatSync(p)
      return st.isSymbolicLink() ? null : st.mode & 0o777
    } catch {
      return null
    }
  }
}

type Parsed = { state: 'missing' } | { state: 'bad' } | { state: 'ok'; value: Record<string, unknown> }

function readJson(reader: ReachReader, path: string): Parsed {
  const r = reader.readText(path)
  if (r.state === 'missing') return { state: 'missing' }
  if (r.state !== 'ok') return { state: 'bad' }
  try {
    const v: unknown = JSON.parse(r.text)
    return isObject(v) ? { state: 'ok', value: v } : { state: 'bad' }
  } catch {
    return { state: 'bad' }
  }
}

const isPlain = (v: unknown): boolean => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'

/** Only plain values and lists of plain values; nested objects are dropped. */
function keepPlain(o: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(o)) if (isPlain(v) || (Array.isArray(v) && v.every(isPlain))) out[k] = v
  return out
}

const trimSlash =(p: string): string => (p.length > 1 && p.endsWith('/') ? p.slice(0, -1) : p)

function serversOf(table: unknown, agent: AgentId, scope: Scope, file: string, into: RawServer[]): boolean {
  if (table === undefined) return true
  if (!isObject(table)) return false
  for (const [name, entry] of Object.entries(table)) if (isObject(entry)) into.push({ agent, scope, file, name, entry })
  return true
}

/** Hook groups of an event -> groups map. Long form `{ matcher, hooks: [...] }` and the short form (a group that is itself a hook). */
function hooksOf(table: unknown, agent: AgentId, scope: RawHook['scope'], file: string, into: RawHook[]): boolean {
  if (table === undefined) return true
  if (!isObject(table)) return false
  let ok = true
  for (const [event, groups] of Object.entries(table)) {
    if (!Array.isArray(groups)) continue // a trust record or another non-list entry is not a hook list
    for (const g of groups) {
      if (!isObject(g)) { ok = false; continue }
      const matcher = typeof g['matcher'] === 'string' ? g['matcher'] : null
      const list = Array.isArray(g['hooks']) ? g['hooks'] : [g]
      for (const h of list) if (isObject(h)) into.push({ agent, scope, file, event, matcher, hook: h })
    }
  }
  return ok
}

const CLAUDE_SCOPE: Record<ClaudeLayer['layer'], RawHook['scope']> = { managed: 'managed', 'project-local': 'local', project: 'project', user: 'user' }
const CODEX_SCOPE: Record<string, Scope> = { managed: 'managed', system: 'system', user: 'user', project: 'project' }

function codexLayerList(l: CodexLayers): CodexLayer[] {
  return [l.managed, l.system, l.user, ...l.project]
}

function splitBody(text: string): string {
  const lines = text.split(/\r?\n/)
  if (lines[0]?.trim() !== '---') return text
  const end = lines.findIndex((s, i) => i > 0 && s.trim() === '---')
  return end < 0 ? '' : lines.slice(end + 1).join('\n')
}

function readMarkdown(reader: ReachReader, ctx: ResolveContext): ReadList<RawMarkdown> {
  const out: ReadList<RawMarkdown> = { items: [], complete: reader.listDir !== undefined }
  const roots: { kind: RawMarkdown['kind']; scope: 'project' | 'user'; abs: string; shown: string; match: (n: string) => boolean }[] = []
  for (const [scope, abs, shown] of [['user', ctx.home, '~'], ['project', ctx.projectRoot, '.']] as const) {
    roots.push({ kind: 'skill', scope, abs: `${abs}/.claude/skills`, shown: `${shown}/.claude/skills`, match: (n) => n === 'SKILL.md' })
    roots.push({ kind: 'agent', scope, abs: `${abs}/.claude/agents`, shown: `${shown}/.claude/agents`, match: (n) => n.endsWith('.md') })
    roots.push({ kind: 'command', scope, abs: `${abs}/.claude/commands`, shown: `${shown}/.claude/commands`, match: (n) => n.endsWith('.md') })
  }
  if (reader.listDir === undefined) return out
  for (const r of roots) {
    const walk = walkFiles(reader, r.abs, r.match)
    if (walk.blocked.length > 0 || walk.truncated) out.complete = false
    for (const abs of walk.files) {
      const t = reader.readText(abs)
      if (t.state === 'missing') continue
      if (t.state !== 'ok') { out.complete = false; continue }
      const fm = parseFrontmatter(t.text)
      if (fm.broken) out.complete = false
      out.items.push({ kind: r.kind, agent: 'claude-code', scope: r.scope, file: `${r.shown}${abs.slice(r.abs.length)}`, abs, fm, body: splitBody(t.text) })
    }
  }
  return out
}

export function buildFactInputs(o: BuildInputsOptions): FactInputs {
  const { reader, ctx } = o
  const servers: RawServer[] = []
  const hooks: RawHook[] = []
  let serversOk = o.homeRead
  let hooksOk = o.homeRead

  // Claude Code: project `.mcp.json`; `~/.claude.json` top level (user) and this project's entry (local).
  const mcp = readJson(reader, `${ctx.projectRoot}/.mcp.json`)
  if (mcp.state === 'bad' || (mcp.state === 'ok' && !serversOf(mcp.value['mcpServers'], 'claude-code', 'project', '.mcp.json', servers))) serversOk = false
  // `~/.claude.json` can be large (history of every project): read once, keep only the small parts named in inputs.ts.
  let cj: Parsed = readJson(reader, `${ctx.home}/.claude.json`)
  let claudeJson: Record<string, unknown> | null = null
  const claudeJsonBad = cj.state === 'bad'
  if (cj.state === 'bad') serversOk = false
  else if (cj.state === 'ok') {
    const top = cj.value
    claudeJson = keepPlain(top)
    if (!serversOf(top['mcpServers'], 'claude-code', 'user', '~/.claude.json', servers)) serversOk = false
    const projects = top['projects']
    if (isObject(projects)) {
      const mine = trimSlash(resolvePath(ctx.projectRoot))
      for (const [key, value] of Object.entries(projects)) {
        if (trimSlash(resolvePath(key)) !== mine || !isObject(value)) continue
        if (!serversOf(value['mcpServers'], 'claude-code', 'local', '~/.claude.json', servers)) serversOk = false
        const { mcpServers: _servers, ...rest } = value
        claudeJson['project'] = keepPlain(rest)
      }
    } else if (projects !== undefined) serversOk = false
  }
  cj = { state: 'missing' } // drop the parsed tree

  // Claude Code hooks: every settings file.
  for (const l of o.claudeLayers) {
    if (l.state === 'unreadable') { hooksOk = false; continue }
    if (l.state === 'ok' && !hooksOf(l.settings['hooks'], 'claude-code', CLAUDE_SCOPE[l.layer], l.file, hooks)) hooksOk = false
  }

  // Codex: `[mcp_servers]` and `[hooks]` of every config layer, plus `hooks.json` next to the user and project config.
  if (o.codexLayers === null) { serversOk = false; hooksOk = false }
  else {
    for (const l of codexLayerList(o.codexLayers)) {
      if (l.state === 'unreadable') { serversOk = false; hooksOk = false; continue }
      if (l.state !== 'ok') continue
      const scope = CODEX_SCOPE[l.layer] ?? 'user'
      if (!serversOf(l.toml['mcp_servers'], 'codex', scope, l.file, servers)) serversOk = false
      if (!hooksOf(l.toml['hooks'], 'codex', scope === 'system' || scope === 'local' ? 'user' : scope, l.file, hooks)) hooksOk = false
    }
  }
  for (const [scope, abs, file] of [['user', `${ctx.home}/.codex/hooks.json`, '~/.codex/hooks.json'], ['project', `${ctx.projectRoot}/.codex/hooks.json`, '.codex/hooks.json']] as const) {
    const hj = readJson(reader, abs)
    if (hj.state === 'bad' || (hj.state === 'ok' && !hooksOf(hj.value['hooks'], 'codex', scope, file, hooks))) hooksOk = false
  }

  return {
    projectRoot: ctx.projectRoot,
    home: ctx.home,
    platform: ctx.platform,
    homeRead: o.homeRead,
    reader,
    lstatMode: o.lstatMode ?? realLstatMode(o.homeRead, ctx.projectRoot, ctx.platform),
    claudeLayers: o.claudeLayers,
    codexLayers: o.codexLayers,
    claudeJson,
    claudeJsonRead: !claudeJsonBad && o.homeRead,
    servers: { items: servers, complete: serversOk },
    hooks: { items: hooks, complete: hooksOk },
    markdown: readMarkdown(reader, ctx),
    versions: o.versions ?? { 'claude-code': null, codex: null },
  }
}

/** The value at a path inside an object, or undefined. */
export function at(obj: unknown, path: readonly string[]): unknown {
  let cur: unknown = obj
  for (const k of path) cur = asObject(cur)[k]
  return cur
}
