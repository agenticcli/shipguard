/**
 * agent-card/facts/build-inputs.ts: reads, once, every file the agent fact producers look at, through the consent-bounded
 * reader (no link followed; without a yes every home path answers "unreadable", so home sources come back incomplete).
 * Nothing here judges anything: entries are parsed and kept in memory for the producers, then dropped.
 */
import { lstatSync } from 'node:fs'
import { posix } from 'node:path'
import { readInsideProject, type ReachReader, type ResolveContext } from '../axes.js'
import { claudeJsonSlice, type ClaudeJsonSlice } from './claude-json.js'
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
  /** Test hook: the `PATH` text. Absent: `process.env.PATH`. */
  pathEnv?: string | null
  /** What the run already kept of `~/.claude.json` (it is read once per run). Absent: read here. */
  claudeJson?: ClaudeJsonSlice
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

/** `~/.claude.json` read here (a caller that did not read it already): the large read, then cut down and dropped. */
function sliceOf(reader: ReachReader, ctx: ResolveContext): ClaudeJsonSlice {
  const path = `${ctx.home}/.claude.json`
  const r = reader.readLarge !== undefined ? reader.readLarge(path) : reader.readText(path)
  if (r.state === 'missing') return { state: 'missing' }
  if (r.state !== 'ok') return { state: 'bad' }
  try {
    const v: unknown = JSON.parse(r.text)
    return isObject(v) ? claudeJsonSlice(v, ctx.projectRoot, ctx.home) : { state: 'bad' }
  } catch {
    return { state: 'bad' }
  }
}

function serversOf(table: unknown, agent: AgentId, scope: Scope, file: string, into: RawServer[]): boolean {
  if (table === undefined) return true
  if (!isObject(table)) return false
  for (const [name, entry] of Object.entries(table)) if (isObject(entry)) into.push({ agent, scope, file, name, entry })
  return true
}

/** Hook groups of an event -> groups map. Long form `{ matcher, hooks: [...] }` and the short form (a group that is itself a hook). */
function hooksOf(table: unknown, agent: AgentId, scope: RawHook['scope'], file: string, into: RawHook[], abs?: string): boolean {
  if (table === undefined) return true
  if (!isObject(table)) return false
  let ok = true
  for (const [event, groups] of Object.entries(table)) {
    if (!Array.isArray(groups)) continue // a trust record or another non-list entry is not a hook list
    groups.forEach((g, group) => {
      if (!isObject(g)) { ok = false; return }
      const matcher = typeof g['matcher'] === 'string' ? g['matcher'] : null
      const list = Array.isArray(g['hooks']) ? g['hooks'] : [g]
      list.forEach((h, handler) => {
        // A matcher that is not text is a hook Codex would refuse: it gets no place, so no hash is worked out for it.
        const slot = abs !== undefined && (g['matcher'] === undefined || typeof g['matcher'] === 'string') && Array.isArray(g['hooks']) ? { slot: { abs, group, handler } } : {}
        if (isObject(h)) into.push({ agent, scope, file, event, matcher, hook: h, ...slot })
      })
    })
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
      const t = readInsideProject(reader, ctx.projectRoot, abs)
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
  // `~/.claude.json` can be large (history of every project): the run reads it once (the caller passes the slice it kept);
  // read here only when no slice is given, and keep only the small parts named in inputs.ts.
  const slice = o.claudeJson ?? sliceOf(reader, ctx)
  let claudeJson: Record<string, unknown> | null = null
  const claudeJsonBad = slice.state === 'bad'
  if (slice.state === 'bad') serversOk = false
  else if (slice.state === 'ok') {
    claudeJson = slice.plain
    servers.push(...slice.servers)
    if (!slice.serversOk) serversOk = false
  }

  // Claude Code hooks: every settings file.
  for (const l of o.claudeLayers) {
    if (l.state === 'unreadable') { hooksOk = false; continue }
    if (l.state === 'ok' && !hooksOf(l.settings['hooks'], 'claude-code', CLAUDE_SCOPE[l.layer], l.file, hooks)) hooksOk = false
  }

  // Codex: `[mcp_servers]` and `[hooks]` of every config layer, plus `hooks.json` next to the user and project config.
  // No Codex layers = Codex is not installed: it adds no entry and the lists stay complete (a Codex file that could not be read still makes them incomplete).
  if (o.codexLayers !== null) {
    for (const l of codexLayerList(o.codexLayers)) {
      if (l.state === 'unreadable') { serversOk = false; hooksOk = false; continue }
      if (l.state !== 'ok') continue
      const scope = CODEX_SCOPE[l.layer] ?? 'user'
      if (!serversOf(l.toml['mcp_servers'], 'codex', scope, l.file, servers)) serversOk = false
      // Only the user's and the project's own files can hold a hook a person trusted; system and managed hooks need no trust.
      const abs = l.layer === 'user' ? `${ctx.home}/.codex/config.toml` : l.layer === 'project' ? posix.resolve(ctx.projectRoot, l.file) : undefined
      if (!hooksOf(l.toml['hooks'], 'codex', scope === 'system' || scope === 'local' ? 'user' : scope, l.file, hooks, abs)) hooksOk = false
    }
  }
  for (const [scope, abs, file] of [['user', `${ctx.home}/.codex/hooks.json`, '~/.codex/hooks.json'], ['project', `${ctx.projectRoot}/.codex/hooks.json`, '.codex/hooks.json']] as const) {
    const hj = readJson(reader, abs)
    if (hj.state === 'bad' || (hj.state === 'ok' && !hooksOf(hj.value['hooks'], 'codex', scope, file, hooks, abs))) hooksOk = false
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
    claudeBroadTrust: slice.state === 'ok' && slice.broadTrust,
    servers: { items: servers, complete: serversOk },
    hooks: { items: hooks, complete: hooksOk },
    markdown: readMarkdown(reader, ctx),
    pathEnv: o.pathEnv !== undefined ? o.pathEnv : process.env['PATH'] ?? null,
    versions: o.versions ?? { 'claude-code': null, codex: null },
  }
}

/** The value at a path inside an object, or undefined. */
export function at(obj: unknown, path: readonly string[]): unknown {
  let cur: unknown = obj
  for (const k of path) cur = asObject(cur)[k]
  return cur
}
