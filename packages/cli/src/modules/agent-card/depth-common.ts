/**
 * agent-card/depth-common.ts: shared helpers of the "depth" facts (saved command rules, approving hooks, skill tool
 * lists, sub-agent files, unattended runs).
 *
 * Detection only: a depth fact prints one plain line and/or turns the affected cells into "not judged". It never adds a
 * blocking rule. Pure: files come through the injectable reader, nothing is started, nothing goes over the network.
 */
import type { Axes, AxisKey, Cell, CellValue, DirList, ReachReader, Source } from './axes.js'
import { AXIS_KEYS, notJudgedCell } from './axes.js'
import { visibleEscapes } from '../../core/safe-text.js'

export type DepthId = 'saved-rules' | 'permission-hooks' | 'skill-tools' | 'sub-agents' | 'unattended' | 'plugins'

/** One plain fact line and the sources behind it. */
export interface DepthFact {
  id: DepthId
  text: string
  sources: Source[]
}

export interface DepthFacts {
  /** Plain fact lines, also copied into `notes`. */
  depth: DepthFact[]
}

export const esc = visibleEscapes

const OPENNESS: Record<CellValue, number> = { none: 0, asks: 1, 'a model decides': 2, silent: 3 }
export const openness = (v: CellValue): number => OPENNESS[v]

export function dedupeSources(list: Source[]): Source[] {
  const seen = new Set<string>()
  const out: Source[] = []
  for (const s of list) {
    const k = JSON.stringify([s.layer, s.file, s.setting, s.value ?? null, s.ignored === true])
    if (seen.has(k)) continue
    seen.add(k)
    out.push(s)
  }
  return out
}

// ---------------------------------------------------------------------------------------------
// Turning cells into "not judged"
// ---------------------------------------------------------------------------------------------

/** One reason a set of cells can no longer be answered from the files. */
export interface Effect {
  keys: readonly AxisKey[]
  sources: Source[]
  /** true when the cell can look safer than the truth because of this effect. */
  applies: (cell: Cell) => boolean
}

/** A "none" that a deny rule backs stays: a hook or a tool list cannot lift a deny rule. */
export const denyBacked = (cell: Cell, denies: readonly { rule: string }[]): boolean =>
  cell.value === 'none' && cell.sources.some((s) => denies.some((d) => d.rule.trim() === s.setting.trim()))

/** Every answer short of "silent" (and a "none" no deny rule backs) can look safer than the truth. */
export const lookedSafer = (denies: readonly { rule: string }[]) => (cell: Cell): boolean =>
  cell.judged && cell.value !== 'silent' && !denyBacked(cell, denies)

export function applyEffects(axes: Axes, effects: readonly Effect[]): Axes {
  const out = { ...axes }
  for (const k of AXIS_KEYS) {
    const cell = axes[k]
    const hit = effects.filter((e) => e.keys.includes(k))
    if (hit.length === 0) continue
    const extra = hit.flatMap((e) => e.sources)
    if (cell.judged && hit.some((e) => e.applies(cell))) {
      out[k] = notJudgedCell(dedupeSources([...cell.sources, ...extra]), cell.sandboxed)
    } else if (!cell.judged) {
      out[k] = { ...cell, sources: dedupeSources([...cell.sources, ...extra]) }
    }
  }
  return out
}

// ---------------------------------------------------------------------------------------------
// Folders
// ---------------------------------------------------------------------------------------------

export interface FileWalk {
  /** Absolute paths of matching files, sorted. */
  files: string[]
  /** Folders that exist but could not be listed. */
  blocked: string[]
  /** false when the reader cannot list folders: nothing was read. */
  listed: boolean
  /** true when the file cap was hit. */
  truncated: boolean
}

const MAX_FILES = 200
const MAX_DEPTH = 4
const MAX_DIRS = 500

/** Matching files under a folder (a link is never followed; a link to a folder counts as blocked). */
export function walkFiles(reader: ReachReader, root: string, match: (name: string) => boolean): FileWalk {
  const out: FileWalk = { files: [], blocked: [], listed: reader.listDir !== undefined, truncated: false }
  if (reader.listDir === undefined) return out
  let visited = 0
  const visit = (dir: string, depth: number): void => {
    if (++visited > MAX_DIRS) { out.truncated = true; return }
    const l: DirList = reader.listDir!(dir)
    if (l.state === 'missing') return
    if (l.state === 'unreadable') { out.blocked.push(dir); return }
    for (const e of l.entries) {
      const p = `${dir}/${e.name}`
      if (e.kind === 'dir') {
        if (e.name === 'node_modules' || e.name === '.git') continue
        if (depth < MAX_DEPTH) visit(p, depth + 1)
        else out.blocked.push(p)
      } else if (e.kind === 'link') {
        out.blocked.push(p)
      } else if (e.kind === 'file' && match(e.name)) {
        if (out.files.length >= MAX_FILES) { out.truncated = true; return }
        out.files.push(p)
      }
    }
  }
  visit(root, 0)
  out.files.sort()
  return out
}

// ---------------------------------------------------------------------------------------------
// Markdown front matter (skill and sub-agent files)
// ---------------------------------------------------------------------------------------------

export type FmValue = string | string[]

export interface Frontmatter {
  fields: Record<string, FmValue>
  /** The raw indented lines under each top-level key. */
  blocks: Record<string, string>
}

const unquote = (s: string): string => {
  const t = s.trim()
  return t.length >= 2 && ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) ? t.slice(1, -1) : t
}

/** Split on commas (or spaces when `spaces`) outside quotes and brackets. */
function splitTop(s: string, spaces: boolean): string[] {
  const out: string[] = []
  let cur = ''
  let depth = 0
  let q = ''
  for (const c of s) {
    if (q) { cur += c; if (c === q) q = ''; continue }
    if (c === '"' || c === "'") { q = c; cur += c; continue }
    if (c === '(' || c === '[') depth++
    if (c === ')' || c === ']') depth = Math.max(0, depth - 1)
    if (depth === 0 && (c === ',' || (spaces && /\s/.test(c)))) {
      if (cur.trim() !== '') out.push(cur.trim())
      cur = ''
    } else cur += c
  }
  if (cur.trim() !== '') out.push(cur.trim())
  return out
}

/**
 * The front matter of a skill or sub-agent file. Claude Code reads it only when the first line is `---`; a file with no
 * front matter, or one that does not close, has no fields (the whole file is content). A small reader: top-level
 * `key: value`, flow lists `[a, b]` and `- item` lists. Anything deeper is kept raw in `blocks`.
 */
export function parseFrontmatter(text: string): Frontmatter {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/)
  const empty: Frontmatter = { fields: {}, blocks: {} }
  if (lines[0]?.trim() !== '---') return empty
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === '---')
  if (end < 0) return empty
  const fields: Record<string, FmValue> = {}
  const blocks: Record<string, string> = {}
  let key: string | null = null
  for (const line of lines.slice(1, end)) {
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue
    const m = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line)
    if (m && !/^\s/.test(line)) {
      key = m[1]!
      const v = m[2]!.trim()
      blocks[key] = ''
      if (v.startsWith('[') && v.endsWith(']')) fields[key] = splitTop(v.slice(1, -1), false).map(unquote)
      else if (v === '' || v === '|' || v === '>' || v === '|-' || v === '>-') fields[key] = ''
      else fields[key] = unquote(v)
    } else if (key !== null) {
      blocks[key] += `${line}\n`
      const item = /^\s*-\s+(.*)$/.exec(line)
      const cur = fields[key]
      if (item && (cur === '' || Array.isArray(cur))) fields[key] = [...(Array.isArray(cur) ? cur : []), unquote(item[1]!)]
      else if (!item && cur === '') fields[key] = line.trim()
    }
  }
  return { fields, blocks }
}

/** A tool list as written: a comma or space separated string, or a list. Entries such as `Bash(git *)` stay whole. */
export function toolTokens(v: FmValue | undefined): string[] {
  if (v === undefined) return []
  if (Array.isArray(v)) return v.map((x) => x.trim()).filter((x) => x !== '')
  return splitTop(v, true)
}

/** The tool name of a token, never its argument (an argument can hold a secret). */
export const toolName = (token: string): string => esc(token.replace(/\(.*$/s, '').trim()).slice(0, 80)

export const HOOK_EVENTS = ['PermissionRequest', 'PreToolUse'] as const
