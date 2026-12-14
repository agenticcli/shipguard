/**
 * Facts from instruction files (`CLAUDE.md`, `AGENTS.md`, saved editor rules, skill and sub-agent files): hidden
 * characters, a Codex instruction chain cut by its size limit, a replacing override file, and imports that leave the
 * repository. Text patterns only; the text stays in memory and only yes/no leaves. Each file is read once per run.
 */
import { posix } from 'node:path'
import type { PlainFact } from '../../../fact-rows/index.js'
import type { FactInputs, FactProducer } from '../inputs.js'

type Status = 'ok' | 'missing' | 'bad'
export interface InstrRead {
  files: { file: string; text: string }[]
  status: Map<string, Status>
  /** false when a file or the rules folder could not be read. */
  complete: boolean
}

export const FILES = ['CLAUDE.md', '.claude/CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md', 'AGENTS.override.md'] as const
const MAX_RULES = 100
const cache = new WeakMap<FactInputs, InstrRead>()

export function readInstructions(i: FactInputs): InstrRead {
  const hit = cache.get(i)
  if (hit) return hit
  const res: InstrRead = { files: [], status: new Map(), complete: true }
  const take = (file: string): void => {
    const t = i.reader.readText(`${i.projectRoot}/${file}`)
    if (t.state === 'ok') { res.files.push({ file, text: t.text }); res.status.set(file, 'ok') }
    else if (t.state === 'missing') res.status.set(file, 'missing')
    else { res.status.set(file, 'bad'); res.complete = false }
  }
  for (const f of FILES) take(f)
  const dir = `${i.projectRoot}/.cursor/rules`
  const l = i.reader.listDir === undefined ? ({ state: 'unreadable', why: 'no listing' } as const) : i.reader.listDir(dir)
  if (l.state === 'unreadable') res.complete = false
  else if (l.state === 'ok') {
    if (l.cut || l.entries.length > MAX_RULES) res.complete = false
    for (const e of l.entries.slice(0, MAX_RULES)) {
      if (!/\.mdc?$/i.test(e.name)) continue
      if (e.kind !== 'file') { res.complete = false; continue }
      take(`.cursor/rules/${e.name}`)
    }
  }
  cache.set(i, res)
  return res
}

const yes = (b: boolean): string => (b ? 'true' : 'false')

// Zero-width, direction-changing and tag characters. A joiner between emoji is normal, so it counts only between plain ASCII.
const HIDDEN = /[\u{200B}\u{200E}\u{200F}\u{202A}-\u{202E}\u{2060}-\u{2064}\u{2066}-\u{2069}\u{061C}\u{FEFF}\u{E0000}-\u{E007F}]/u
const JOINER = /[\u{200C}\u{200D}]/gu

/** true when the text holds a hidden character (a leading byte-order mark does not count). */
export function hasInvisible(text: string): boolean {
  const t = text.codePointAt(0) === 0xfeff ? text.slice(1) : text
  if (HIDDEN.test(t)) return true
  for (const m of t.matchAll(JOINER)) {
    const before = m.index > 0 ? t.charCodeAt(m.index - 1) : 0
    const after = t.charCodeAt(m.index + 1)
    if (before < 0x80 && !(after >= 0x80)) return true
  }
  return false
}

/** The `@path` imports of a markdown text, outside code blocks and code spans. */
export function importsOf(text: string): string[] {
  const out: string[] = []
  let fenced = false
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) { fenced = !fenced; continue }
    if (fenced) continue
    for (const m of line.replace(/`[^`]*`/g, '').matchAll(/(?:^|\s)@([^\s)\]>"']+)/g)) {
      const p = m[1]!.replace(/[.,;:!?]+$/, '')
      if (p !== '') out.push(p)
    }
  }
  return out.slice(0, 40)
}

const under = (root: string, p: string): boolean => p === root || p.startsWith(`${root}/`)

/** true when an import path points outside the project folder (a home path, an absolute path elsewhere, or `..` out of it). */
export function importEscapes(i: FactInputs, p: string): boolean {
  if (p.startsWith('~')) return true
  const abs = posix.resolve(i.projectRoot, p)
  if (!under(i.projectRoot, abs)) return true
  const target = i.reader.readLink(abs)
  if (target === null) return false
  return !under(i.projectRoot, posix.resolve(posix.dirname(abs), target))
}

const DEFAULT_DOC_BYTES = 32768

/** The Codex instruction size limit from the config files, or null when a file could not be read. */
function docLimit(i: FactInputs): number | null {
  const c = i.codexLayers
  if (c === null) return null
  for (const l of [c.managed, ...c.project, c.user, c.system]) {
    if (l.state === 'unreadable') return null
    const v = l.state === 'ok' ? l.toml['project_doc_max_bytes'] : undefined
    if (typeof v === 'number' && Number.isInteger(v) && v >= 0) return v
  }
  return DEFAULT_DOC_BYTES
}

export const startupInstr: FactProducer = (i) => {
  const r = readInstructions(i)
  const out: PlainFact[] = []
  const add = (key: string, value: string): void => { out.push({ kind: 'fact', key, value }) }

  // Hidden characters: the instruction files, saved editor rules, and every skill, sub-agent and command file.
  const mdTexts = i.markdown.items.flatMap((m) => [m.body, ...Object.values(m.fm.raw)])
  if (r.files.some((f) => hasInvisible(f.text)) || mdTexts.some(hasInvisible)) add('instr.invisible-chars', 'true')
  else if (r.complete && i.markdown.complete) add('instr.invisible-chars', 'false')

  // Codex: an override file replaces AGENTS.md; the chain is cut at the size limit.
  const ov = r.status.get('AGENTS.override.md')
  if (ov === 'ok') add('instr.codex-override-present', 'true')
  else if (ov === 'missing') add('instr.codex-override-present', 'false')
  const doc = r.files.find((f) => f.file === (ov === 'ok' ? 'AGENTS.override.md' : 'AGENTS.md'))
  const docStatus = ov === 'ok' ? 'ok' : r.status.get('AGENTS.md')
  const limit = docLimit(i)
  if (limit !== null && ov !== 'bad') {
    if (doc !== undefined) add('instr.codex-chain-truncated', yes(Buffer.byteLength(doc.text, 'utf8') > limit))
    else if (docStatus === 'missing') add('instr.codex-chain-truncated', 'false')
  }

  // Imports in the Claude Code instruction files that leave the repository.
  const claudeFiles = ['CLAUDE.md', '.claude/CLAUDE.md', 'CLAUDE.local.md']
  const escapes = r.files.some((f) => claudeFiles.includes(f.file) && importsOf(f.text).some((p) => importEscapes(i, p)))
  if (escapes) add('instr.import-escapes-repo', 'true')
  else if (claudeFiles.every((f) => r.status.get(f) !== 'bad')) add('instr.import-escapes-repo', 'false')
  return out
}
