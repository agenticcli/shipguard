/**
 * agent-card/facts/table-run.ts: turns the fact table (table.ts) into plain facts.
 *
 * Three answers, never a guess: a value is emitted only when it was read; "false" and ":none" only when every file the
 * line names was read in full; anything not read gives no fact, so a row about it is "not checked", never "clear".
 * Every emitted value passes `plainValue`: names and short words only, never a setting's text.
 */
import type { PlainFact } from '../../fact-rows/index.js'
import { plainValue } from '../row-facts.js'
import { RANK, asObject } from '../mode.js'
import type { CodexLayer } from '../resolve-codex.js'
import type { FactInputs } from './inputs.js'
import { nameValue } from './name-value.js'
import type { ItemContext, ItemTest, TableLine } from './table.js'

interface Doc { layer: string; state: 'ok' | 'missing' | 'unreadable'; root: Record<string, unknown> }

const at = (obj: unknown, path: readonly string[]): unknown => {
  let cur: unknown = obj
  for (const k of path) cur = asObject(cur)[k]
  return cur
}

/**
 * Whether the agent behind a settings source is there: at least one of its files was read. When none exists, a default or
 * an empty list says nothing about this machine (the agent may not be installed), so the line gives no answer. A line that
 * looks only at the project's own files needs no agent: a project that adds nothing has followed the practice.
 */
const present = (d: readonly Doc[]): boolean =>
  d.some((doc) => doc.state === 'ok') || (d.length > 0 && d.every((doc) => doc.layer.startsWith('project')))

const pathOf = (line: TableLine): readonly string[] => (typeof line.path === 'string' ? [line.path] : line.path)

/** Settings files of a source, highest precedence first. */
function docs(line: TableLine, i: FactInputs): Doc[] | null {
  const keep = (layer: string): boolean => line.layers === undefined || line.layers.includes(layer)
  if (line.source === 'claude') {
    return [...i.claudeLayers].sort((a, b) => RANK[a.layer] - RANK[b.layer]).filter((l) => keep(l.layer)).map((l) => ({ layer: l.layer, state: l.state, root: l.settings }))
  }
  if (line.source === 'codex') {
    if (i.codexLayers === null) return [{ layer: 'user', state: 'unreadable', root: {} }]
    const c = i.codexLayers
    const list: CodexLayer[] = [c.managed, ...c.project, c.user, c.system]
    return list.filter((l) => keep(l.layer)).map((l) => ({ layer: l.layer, state: l.state, root: l.toml as Record<string, unknown> }))
  }
  if (line.source === 'claudeJson') {
    if (!i.claudeJsonRead) return [{ layer: 'user', state: 'unreadable', root: {} }]
    return [{ layer: 'user', state: i.claudeJson === null ? 'missing' : 'ok', root: i.claudeJson ?? {} }]
  }
  return null
}

/** The value at the line's path (or the first alternative path present) in one document. */
function valueIn(line: TableLine, root: unknown): unknown {
  for (const p of [pathOf(line), ...(line.altPaths ?? [])]) {
    const v = at(root, p)
    if (v !== undefined) return v
  }
  return undefined
}

function plainOf(line: TableLine, v: unknown): string | null {
  if (line.map !== undefined) return plainValue(line.map(v))
  if (typeof v === 'boolean') return v ? 'true' : 'false'
  if (typeof v === 'number') return Number.isInteger(v) && v >= 0 ? String(v) : null
  return plainValue(v)
}

interface Entry { v: unknown; ctx: ItemContext }

/** The entries a line looks at, and whether every one of them was read. */
function entries(line: TableLine, i: FactInputs): { list: Entry[]; complete: boolean } {
  const path = pathOf(line)
  const d = docs(line, i)
  if (d !== null) {
    const list: Entry[] = []
    let complete = true
    for (const doc of d) {
      if (doc.state === 'unreadable') { complete = false; continue }
      if (doc.state !== 'ok') continue
      const v = valueIn(line, doc.root)
      if (v === undefined) continue
      if (Array.isArray(v)) for (const x of v) list.push({ v: x, ctx: { scope: doc.layer } })
      else if (v !== null && typeof v === 'object') for (const [k, x] of Object.entries(v)) list.push({ v: x, ctx: { key: k, scope: doc.layer, item: asObject(x) } })
      else complete = false // a single value where a list belongs: not understood
    }
    return { list, complete: complete && present(d) }
  }
  if (line.source === 'servers') {
    const items = i.servers.items.filter((s) => line.agent === undefined || s.agent === line.agent)
    return { list: items.map((s) => ({ v: at(s.entry, path), ctx: { key: s.name, item: s.entry, scope: s.scope, agent: s.agent } })), complete: i.servers.complete }
  }
  if (line.source === 'hooks') {
    const items = i.hooks.items.filter((h) => line.agent === undefined || h.agent === line.agent)
    return {
      list: items.map((h) => {
        const item = { ...h.hook, event: h.event, matcher: h.matcher }
        return { v: at(item, path), ctx: { key: h.event, item, scope: h.scope, agent: h.agent } }
      }),
      complete: i.hooks.complete,
    }
  }
  if (line.source === 'markdown') {
    const items = i.markdown.items.filter((m) => (line.mdKind === undefined || m.kind === line.mdKind) && (line.agent === undefined || m.agent === line.agent))
    return {
      list: items.map((m) => {
        const item: Record<string, unknown> = { ...m.fm.fields, kind: m.kind }
        return { v: at(item, path), ctx: { key: m.file, item, scope: m.scope, agent: m.agent, body: m.body } }
      }),
      complete: i.markdown.complete,
    }
  }
  return { list: [], complete: false }
}

function runValue(line: TableLine, i: FactInputs): string[] {
  const d = docs(line, i)
  if (d === null) return []
  for (const doc of d) {
    if (doc.state === 'unreadable') return []
    if (doc.state !== 'ok') continue
    const v = valueIn(line, doc.root)
    if (v === undefined) continue
    const p = plainOf(line, v)
    return p === null ? [] : [p]
  }
  // A default holds only for an agent that is there: with no settings file of the source at all, there is no answer.
  return line.unset !== undefined && present(d) ? [line.unset] : []
}

function runKeys(line: TableLine, i: FactInputs): string[] {
  const d = docs(line, i)
  const out = new Set<string>()
  let complete = true
  const add = (v: unknown): void => {
    if (v === undefined) return
    if (v === null || typeof v !== 'object' || Array.isArray(v)) { complete = false; return }
    for (const k of Object.keys(v)) {
      const name = line.map !== undefined ? line.map(k) : k
      if (name === null) continue // the line's map leaves this key out
      const p = nameValue(name)
      if (p !== null) out.add(p)
      else complete = false
    }
  }
  if (d !== null) {
    for (const doc of d) {
      if (doc.state === 'unreadable') { complete = false; continue }
      if (doc.state === 'ok') add(valueIn(line, doc.root))
    }
    if (!present(d)) complete = false
  } else {
    const e = entries(line, i)
    if (!e.complete) complete = false
    for (const x of e.list) add(x.v)
  }
  if (out.size === 0) return complete ? [':none'] : []
  return [...out].sort()
}

function runAnyItem(line: TableLine, i: FactInputs): 'true' | 'false' | null {
  const test = line.test
  if (typeof test !== 'function') return null
  const e = entries(line, i)
  let complete = e.complete
  for (const x of e.list) {
    const r = (test as ItemTest)(x.v, x.ctx)
    if (r === true) return 'true'
    if (r === null) complete = false
  }
  return complete ? 'false' : null
}

function runStat(line: TableLine, i: FactInputs): 'true' | 'false' | null {
  if (typeof line.path !== 'string') return null
  const abs = line.path.startsWith('~/') ? `${i.home}/${line.path.slice(2)}` : `${i.projectRoot}/${line.path}`
  if (line.path.startsWith('~/') && !i.homeRead) return null
  const kind = i.reader.pathKind(abs)
  if (kind === 'missing') return 'false'
  if (kind !== 'file' && kind !== 'dir') return null // a link is never followed; "other" = not looked at
  if (line.test === 'exists') return 'true'
  if (line.test === 'mode-open') {
    const mode = i.lstatMode(abs)
    return mode === null ? null : (mode & 0o077) !== 0 ? 'true' : 'false'
  }
  return null
}

/** The facts of every table line. Yes/no lines that share a key merge: any "true" wins, "false" only when all are "false". */
export function runTable(lines: readonly TableLine[], i: FactInputs): PlainFact[] {
  const out: PlainFact[] = []
  const seen = new Set<string>()
  const push = (kind: string, key: string, value: string): void => {
    const id = `${kind}\u0000${key}\u0000${value}`
    if (seen.has(id)) return
    seen.add(id)
    out.push({ kind, key, value })
  }
  const yesNo = new Map<string, { kind: string; key: string; answers: ('true' | 'false' | null)[] }>()
  for (const line of lines) {
    const kind = line.kind ?? 'fact'
    if (line.op === 'value') for (const v of runValue(line, i)) push(kind, line.fact, v)
    else if (line.op === 'keys') for (const v of runKeys(line, i)) push(kind, line.fact, v)
    else {
      const a = line.op === 'anyItem' ? runAnyItem(line, i) : runStat(line, i)
      const id = `${kind}\u0000${line.fact}`
      const g = yesNo.get(id) ?? { kind, key: line.fact, answers: [] }
      g.answers.push(a)
      yesNo.set(id, g)
    }
  }
  for (const g of yesNo.values()) {
    if (g.answers.includes('true')) push(g.kind, g.key, 'true')
    else if (g.answers.every((a) => a === 'false')) push(g.kind, g.key, 'false')
  }
  return out
}
