/**
 * Test helpers for agent facts: turn a table line's sample into planted files, and planted files into FactInputs, through
 * the same readers the scan uses (in memory; nothing touches the disk).
 */
import { readClaudeLayers } from '../../../../src/modules/agent-card/resolve-claude.js'
import { readCodexLayers } from '../../../../src/modules/agent-card/resolve-codex.js'
import { buildFactInputs } from '../../../../src/modules/agent-card/facts/build-inputs.js'
import type { FactInputs } from '../../../../src/modules/agent-card/facts/inputs.js'
import type { TableLine } from '../../../../src/modules/agent-card/facts/table.js'
import type { Sample } from './table-samples.js'
import { ctx, HOME, J, MANAGED_LINUX, memoryReader, PROJECT } from '../fixtures.js'

export type Files = Record<string, string | { symlink: true } | { unreadable: string }>

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)

function tomlValue(v: unknown): string {
  if (typeof v === 'string') return JSON.stringify(v)
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  if (Array.isArray(v)) return `[${v.map(tomlValue).join(', ')}]`
  if (isObj(v)) return `{ ${Object.entries(v).map(([k, x]) => `${JSON.stringify(k)} = ${tomlValue(x)}`).join(', ')} }`
  throw new Error('unsupported TOML value')
}

/** A small TOML writer for test samples: scalars, arrays, inline tables and nested tables. */
export function toToml(o: Record<string, unknown>, prefix: string[] = []): string {
  const plain: string[] = []
  const tables: string[] = []
  for (const [k, v] of Object.entries(o)) {
    if (isObj(v)) tables.push(toToml(v, [...prefix, k]))
    else plain.push(`${JSON.stringify(k)} = ${tomlValue(v)}`)
  }
  const head = prefix.length > 0 && (plain.length > 0 || tables.length === 0) ? `[${prefix.map((p) => JSON.stringify(p)).join('.')}]\n` : ''
  return `${head}${plain.join('\n')}${plain.length > 0 ? '\n' : ''}${tables.join('\n')}`
}

const SETTINGS_PATH: Record<string, string> = {
  user: `${HOME}/.claude/settings.json`,
  project: `${PROJECT}/.claude/settings.json`,
  'project-local': `${PROJECT}/.claude/settings.local.json`,
  managed: MANAGED_LINUX,
}

/** Absolute path of a `path` source line. */
export function linePath(line: TableLine): string {
  const p = typeof line.path === 'string' ? line.path : line.path.join('/')
  return p.startsWith('~/') ? `${HOME}/${p.slice(2)}` : `${PROJECT}/${p}`
}

/** Planted files (and file modes) for one sample of one line. */
export function sampleFiles(line: TableLine, s: Sample): { files: Files; modes: Record<string, number> } {
  const files: Files = {}
  const modes: Record<string, number> = {}
  if ('settings' in s) files[SETTINGS_PATH[s.layer ?? 'project']!] = J(s.settings)
  else if ('toml' in s) files[s.layer === 'user' ? `${HOME}/.codex/config.toml` : `${PROJECT}/.codex/config.toml`] = toToml(s.toml)
  else if ('servers' in s) {
    if (s.agent === 'codex') files[`${PROJECT}/.codex/config.toml`] = toToml({ mcp_servers: s.servers })
    else files[`${PROJECT}/.mcp.json`] = J({ mcpServers: s.servers })
  } else if ('hooks' in s) {
    if (s.agent === 'codex') files[`${PROJECT}/.codex/hooks.json`] = J({ hooks: s.hooks })
    else files[`${PROJECT}/.claude/settings.json`] = J({ hooks: s.hooks })
  } else if ('markdown' in s) {
    const kind = s.mdKind ?? line.mdKind ?? 'skill'
    const at = kind === 'skill' ? '.claude/skills/sample/SKILL.md' : kind === 'agent' ? '.claude/agents/sample.md' : '.claude/commands/sample.md'
    files[`${PROJECT}/${at}`] = s.markdown
  } else if ('claudeJson' in s) files[`${HOME}/.claude.json`] = J(s.claudeJson)
  else if (s.file !== 'missing') {
    const abs = linePath(line)
    files[abs] = 'x'
    modes[abs] = s.file
  }
  return { files, modes }
}

export interface InputOptions {
  homeRead?: boolean
  modes?: Record<string, number>
  versions?: { 'claude-code': string | null; codex: string | null }
  /** The PATH text. Default: empty (the machine's own PATH never leaks into a test). */
  pathEnv?: string | null
}

/** FactInputs over planted files, read the way the scan reads them. */
export function inputsFrom(files: Files, o: InputOptions = {}): FactInputs {
  const homeRead = o.homeRead ?? true
  const base = memoryReader(files)
  // Without a yes, every home path answers "unreadable", planted or not, the way the real reader does.
  const home = (p: string): boolean => p === HOME || p.startsWith(`${HOME}/`)
  const reader: typeof base = homeRead ? base : {
    readText: (p) => (home(p) ? { state: 'unreadable', why: 'not allowed' } : base.readText(p)),
    readLink: (p) => (home(p) ? null : base.readLink(p)),
    pathKind: (p) => (home(p) ? 'other' : base.pathKind(p)),
    listDir: (p) => (home(p) ? { state: 'unreadable', why: 'not allowed' } : base.listDir(p)),
  }
  const c = ctx()
  return buildFactInputs({
    reader,
    ctx: c,
    homeRead,
    claudeLayers: readClaudeLayers(reader, c).layers,
    codexLayers: readCodexLayers(reader, c).layers,
    ...(o.versions !== undefined && { versions: o.versions }),
    pathEnv: o.pathEnv ?? null,
    lstatMode: (p) => o.modes?.[p] ?? null,
  })
}

/** FactInputs for one sample of one line. */
export function sampleInputs(line: TableLine, s: Sample, o: InputOptions = {}): FactInputs {
  const { files, modes } = sampleFiles(line, s)
  return inputsFrom(files, { ...o, modes: { ...modes, ...o.modes } })
}

/** Deep merge of planted homes: JSON objects merge, other text is joined by a newline. */
export function mergeFiles(...sets: Files[]): Files {
  const out: Files = {}
  for (const set of sets) {
    for (const [k, v] of Object.entries(set)) {
      const prev = out[k]
      if (prev === undefined || typeof prev !== 'string' || typeof v !== 'string') { out[k] = v; continue }
      out[k] = mergeText(prev, v)
    }
  }
  return out
}

function deepMerge(a: unknown, b: unknown): unknown {
  if (Array.isArray(a) && Array.isArray(b)) return [...a, ...b]
  if (!isObj(a) || !isObj(b)) return b
  const out: Record<string, unknown> = { ...a }
  for (const [k, v] of Object.entries(b)) out[k] = k in out ? deepMerge(out[k], v) : v
  return out
}

function mergeText(a: string, b: string): string {
  try {
    const x: unknown = JSON.parse(a)
    const y: unknown = JSON.parse(b)
    if (isObj(x) && isObj(y)) return JSON.stringify(deepMerge(x, y))
  } catch { /* not JSON */ }
  return `${a}\n${b}`
}
