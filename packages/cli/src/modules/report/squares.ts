/**
 * report/squares.ts: the agent setup report as one screen of squares, for a wide terminal. Pure: the same input gives the
 * same lines, nothing is read or printed here.
 *
 * Each best practice is one square. Per area they run: not followed (high, medium, low), uncovered, followed, not checked.
 * A line is built from segments (class, text), never from a string with markup in it, so a name taken from the machine
 * cannot add colour or anything else. Every dynamic string goes through the safe-text step first and is cut to fit with a
 * visible "..." mark. No line is ever wider than the terminal: a line that does not fit is cut, never wrapped.
 *
 * Under 80 columns the plain block is used instead (see renderReport).
 */
import { Chalk } from 'chalk'
import type { FoundRow } from '../agent-card/found.js'
import { accountLines, type AccountView } from './account.js'
import { confidenceText } from './confidence.js'
import { COLUMNS, LAYERED_DEFENSE_STATEMENT, RATING_MAX, STATUS_WORDS } from './constants.js'
import { DIMENSIONS } from './dimensions.js'
import { movementText, renderReport, wrapText } from './render.js'
import { safeName } from './text.js'
import type { DimensionId, Report, ReportDimension, ReportFinding, Tier } from './types.js'

export interface SquaresOptions {
  columns: number
  rows: number
  color: boolean
  unicode: boolean
  tier: Tier
  /** What the run found, by kind and place (the report's local facts carry it). Absent or empty = no Found line. */
  found?: readonly FoundRow[]
  /** Plain lines under the account block (the changes since approval, the not-read line). Cleaned, wrapped to the width and counted in the row budget. */
  notes?: string[]
  /** How many best practices Pro holds in each Pro area, from the signed plan data. Absent = no dim squares and no numbers. */
  proTotals?: Partial<Record<DimensionId, number>>
  /** Header right side: agents, project and the time. Each part is optional. */
  header?: { agents?: string[]; project?: string; when?: string }
  account?: AccountView
  /** Path of the findings file, named on the last line. */
  /** The findings file path shown on the last line. null = the file was not written, so no line is shown. */
  findingsFile?: string | null
}

/** The widths where the screen changes shape. */
export const WIDE_COLUMNS = 100
export const MEDIUM_COLUMNS = 80
const WIDE_ROWS = 30
const MEDIUM_ROWS = 30
/** The top findings are always named, at least this many (all of them when there are fewer), whatever else runs out of rows. */
const MIN_FINDINGS = 3

/** Short display names by area id. An area not listed here shows the name the report carries. */
export const AREA_NAMES: Readonly<Record<string, string>> = {
  network: 'Network and writes',
}

/** The short names used in the line about what Pro adds. */
const POINTER_NAMES: Readonly<Record<string, string>> = {
  permissions: 'permissions', mcp: 'MCP security', hooks: 'hooks', keys: 'keys', env: 'environment variables', sandbox: 'sandbox', network: 'network', subagents: 'sub-agents', plugins: 'plugins', flaws: 'known flaws', changes: 'changes since approval',
}

const areaName = (id: string, fallback: string): string => AREA_NAMES[id] ?? fallback
const pointerName = (id: string, fallback: string): string => POINTER_NAMES[id] ?? fallback.toLowerCase()

// ---------------------------------------------------------------------------------------------
// Text width and lines
// ---------------------------------------------------------------------------------------------

/** How many terminal columns one code point takes. */
function cellWidth(cp: number): number {
  if (cp < 32 || (cp >= 0x7f && cp < 0xa0)) return 0
  if ((cp >= 0x300 && cp <= 0x36f) || (cp >= 0x200b && cp <= 0x200f) || (cp >= 0x20d0 && cp <= 0x20ff) || (cp >= 0xfe00 && cp <= 0xfe0f)) return 0
  if (
    (cp >= 0x1100 && cp <= 0x115f) || (cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) || (cp >= 0xff00 && cp <= 0xff60) || (cp >= 0xffe0 && cp <= 0xffe6) || (cp >= 0x1f300 && cp <= 0x1f64f) ||
    (cp >= 0x1f900 && cp <= 0x1f9ff) || (cp >= 0x20000 && cp <= 0x3fffd)
  ) return 2
  return 1
}

export function textWidth(s: string): number {
  let w = 0
  for (const ch of s) w += cellWidth(ch.codePointAt(0)!)
  return w
}

/** Cut to `max` columns; when something is cut the last three columns are "...". */
export function cut(s: string, max: number): string {
  if (max <= 0) return ''
  if (textWidth(s) <= max) return s
  if (max <= 3) return '.'.repeat(max)
  let w = 0
  let out = ''
  for (const ch of s) {
    const cw = cellWidth(ch.codePointAt(0)!)
    if (w + cw > max - 3) break
    out += ch
    w += cw
  }
  return `${out}...`
}

type Cls = '' | 'br' | 'dim' | 'ac' | 'hi' | 'md' | 'lo' | 'ok'
type Seg = readonly [Cls, string]
type Line = Seg[]

const seg = (cls: Cls, text: string): Seg => [cls, text]
const width = (l: Line): number => l.reduce((n, s) => n + textWidth(s[1]), 0)
const sp = (n: number): Seg => ['', ' '.repeat(Math.max(0, n))]

/** Text from a name on this machine or from the server: hidden characters shown as escapes, one line, cut to `max` columns. */
const clean = (value: string, max: number): string => cut(safeName(value, 200), max)

/** The first characters of `s` that fit in `n` columns. */
function take(s: string, n: number): string {
  let w = 0
  let out = ''
  for (const ch of s) {
    const cw = cellWidth(ch.codePointAt(0)!)
    if (w + cw > n) break
    out += ch
    w += cw
  }
  return out
}

/** A line cut to `max` columns, with a visible "..." at the cut. */
function cutLine(l: Line, max: number): Line {
  if (width(l) <= max) return l
  if (max <= 3) return [['', '.'.repeat(Math.max(0, max))]]
  const limit = max - 3
  const out: Line = []
  let used = 0
  for (const [cls, text] of l) {
    const w = textWidth(text)
    if (used + w <= limit) { out.push([cls, text]); used += w; continue }
    const part = take(text, limit - used)
    if (part !== '') out.push([cls, part])
    break
  }
  out.push(['dim', '...'])
  return out
}

/** The first line that fits `max`; when none does, the last one, cut. */
function pick(variants: Line[], max: number): Line {
  return variants.find((v) => width(v) <= max) ?? cutLine(variants[variants.length - 1]!, max)
}

// ---------------------------------------------------------------------------------------------
// Painting
// ---------------------------------------------------------------------------------------------

type Paint = (cls: Cls, text: string) => string

function painter(color: boolean): Paint {
  // A fixed level: the same input gives the same bytes on every machine.
  const c = new Chalk({ level: color ? 1 : 0 })
  const by: Record<Cls, (t: string) => string> = {
    '': (t) => t, br: (t) => c.bold(t), dim: (t) => c.gray(t), ac: (t) => c.cyan(t), hi: (t) => c.redBright(t),
    md: (t) => c.yellow(t), lo: (t) => c.blueBright(t), ok: (t) => c.green(t),
  }
  // A control character cannot get through: the only escape bytes in the output are the ones painted here.
  return (cls, text) => by[cls](text.replace(/[\u0000-\u001f\u007f-\u009f]/g, '?'))
}

const toString = (l: Line, paint: Paint): string => l.map(([cls, text]) => paint(cls, text)).join('')

// ---------------------------------------------------------------------------------------------
// Squares
// ---------------------------------------------------------------------------------------------

interface Marks { followed: string; high: string; medium: string; low: string; uncovered: string; notChecked: string; proOnly: string }

const MARKS_UNICODE: Marks = { followed: '■', high: '×', medium: '×', low: '×', uncovered: '?', notChecked: '·', proOnly: '·' }
const MARKS_ASCII: Marks = { followed: '#', high: 'H', medium: 'M', low: 'L', uncovered: '?', notChecked: '-', proOnly: '.' }

type SquareKind = 'high' | 'medium' | 'low' | 'uncovered' | 'followed' | 'notChecked' | 'proOnly'
const KIND_CLASS: Record<SquareKind, Cls> = { high: 'hi', medium: 'md', low: 'lo', uncovered: 'ac', followed: 'ok', notChecked: 'dim', proOnly: 'dim' }

/** The squares of an area, most serious first. Their number is the number of best practices in the area. */
export function squaresOf(d: ReportDimension, findings: ReportFinding[]): SquareKind[] {
  const mine = findings.filter((f) => f.dimension === d.id && f.status === 'not-followed')
  const high = Math.min(mine.filter((f) => f.severity === 'high').length, d.notFollowed)
  const medium = Math.min(mine.filter((f) => f.severity === 'medium').length, d.notFollowed - high)
  const low = d.notFollowed - high - medium
  const out: SquareKind[] = []
  const add = (k: SquareKind, n: number): void => { for (let i = 0; i < n; i++) out.push(k) }
  add('high', high); add('medium', medium); add('low', low); add('uncovered', d.uncovered); add('followed', d.followed); add('notChecked', d.notRun)
  return out
}

/** Columns that `n` squares take, in groups of five with a space between groups. */
const squaresWidth = (n: number): number => (n === 0 ? 0 : n + Math.floor((n - 1) / 5))

function squareSegs(kinds: SquareKind[], marks: Marks, max: number): Line {
  let shown = kinds.length
  while (shown > 0 && squaresWidth(shown) + (shown < kinds.length ? 1 + String(kinds.length - shown).length + 1 : 0) > max) shown--
  const out: Line = []
  for (let i = 0; i < shown; i++) {
    if (i > 0 && i % 5 === 0) out.push(sp(1))
    out.push(seg(KIND_CLASS[kinds[i]!], marks[kinds[i]!]))
  }
  if (shown < kinds.length) out.push(seg('dim', ` +${kinds.length - shown}`))
  return out
}

// ---------------------------------------------------------------------------------------------
// Pieces of the screen
// ---------------------------------------------------------------------------------------------

const ratingClass = (r: number): Cls => (r <= 4 ? 'hi' : r <= 7 ? 'md' : 'ok')

function ratingCell(r: number | null, pro: boolean): Seg {
  if (pro) return seg('ac', 'Pro'.padStart(5))
  if (r === null) return seg('dim', '-/10'.padStart(5))
  return seg(ratingClass(r), `${r}/${RATING_MAX}`.padStart(5))
}

/** `proOnly`: a Pro area a Free report does not carry (shown dim; on a short window these rows share one line). */
interface AreaRow { name: string; rating: Seg; kinds: SquareKind[]; counts: (level: number) => Line; proOnly: boolean }

function areaRows(report: Report, o: SquaresOptions): AreaRow[] {
  const rows: AreaRow[] = []
  // The report's own areas, in its order, then any Pro area the report does not carry (a Free report).
  const missing = DIMENSIONS.filter((def) => !report.dimensions.some((x) => x.id === def.id))
  const entries: Array<{ id: DimensionId; d: ReportDimension | undefined; fallback: string }> = [
    ...report.dimensions.map((d) => ({ id: d.id, d: d as ReportDimension | undefined, fallback: d.name })),
    ...missing.map((def) => ({ id: def.id, d: undefined, fallback: def.name })),
  ]
  for (const { id, d, fallback } of entries) {
    const def = { id }
    const name = areaName(id, fallback)
    if (d === undefined) {
      // A Pro area on a Free report: dim squares only when the caller passed the number.
      const n = o.proTotals?.[def.id]
      const known = typeof n === 'number' && Number.isInteger(n) && n > 0
      rows.push({
        name, rating: ratingCell(null, true), kinds: known ? Array<SquareKind>(n).fill('proOnly') : [],
        counts: () => [seg('dim', known ? `${n} best practices` : 'Pro only')], proOnly: true,
      })
      continue
    }
    const kinds = squaresOf(d, report.findings)
    rows.push({
      name, rating: ratingCell(d.rating, false), kinds, proOnly: false,
      counts: (level) => {
        if (d.rating === null) return [seg('dim', `not rated: ${clean(d.notRatedReason ?? 'nothing could be checked', 40)}`)]
        const line: Line = [seg(d.notFollowed > 0 ? 'hi' : 'dim', `${d.notFollowed} ${STATUS_WORDS.notFollowed}`)]
        if (level === 0) {
          if (d.uncovered > 0) line.push(seg('dim', ` · ${d.uncovered} ${STATUS_WORDS.uncovered}`))
          if (d.notRun > 0) line.push(seg('dim', ` · ${d.notRun} ${STATUS_WORDS.notChecked}`))
        }
        return line
      },
    })
  }
  return rows
}

/** The words for one severity count, for example "8 high · 14 medium · 6 low". */
function severityParts(f: ReportFinding[]): { high: number; medium: number; low: number } {
  const shown = f.filter((x) => x.status === 'not-followed')
  return { high: shown.filter((x) => x.severity === 'high').length, medium: shown.filter((x) => x.severity === 'medium').length, low: shown.filter((x) => x.severity === 'low').length }
}

const SEV_WORD: Record<ReportFinding['severity'], { word: string; cls: Cls }> = { high: { word: 'HIGH', cls: 'hi' }, medium: { word: 'MED ', cls: 'md' }, low: { word: 'LOW ', cls: 'lo' } }
const SEV_ORDER: Record<ReportFinding['severity'], number> = { high: 0, medium: 1, low: 2 }

/** "high 79%", "medium (not yet measured)", and "(not counted)" after a low served row. */
const findingConfidence = (f: ReportFinding): string => `${confidenceText(f.confidenceLevel, f.confidence)}${f.status === 'uncovered' ? ' (not counted)' : ''}`

function findingLine(f: ReportFinding, cols: number, cellWidth: number): Line {
  const head: Line = [sp(1), seg(SEV_WORD[f.severity].cls, SEV_WORD[f.severity].word), sp(1), seg('dim', findingConfidence(f).padEnd(cellWidth)), sp(2)]
  const room = cols - width(head)
  const title = clean(f.title, room)
  const fix = f.fix !== null ? clean(f.fix, 200) : null
  const left = room - textWidth(title) - 2
  const withFix = fix !== null && left >= 14 ? [sp(2), seg('dim', `fix: ${cut(fix, left - 5)}`)] : []
  return [...head, seg('br', title), ...withFix]
}

/** "If the 8 high are fixed:  not followed 28 -> 20 · Permissions 5 -> 7". Items fill the first line, then the next. */
function ifHighLines(report: Report, o: SquaresOptions, max: number, lines: number): Line[] {
  const high = report.dimensions.reduce((n, d) => n + d.high, 0)
  if (high === 0) return []
  const arrow = o.unicode ? '→' : '->'
  const nf = report.dimensions.reduce((n, d) => n + d.notFollowed, 0)
  const prefix = `If the ${high} high ${high === 1 ? 'is' : 'are'} fixed:  `
  const items: Line[] = [[seg('', `${STATUS_WORDS.notFollowed} `), seg('hi', String(nf)), seg('dim', ` ${arrow} `), seg('ok', String(nf - high))]]
  for (const d of report.dimensions) {
    if (d.rating === null || d.ifHighFixed === null || d.ifHighFixed === d.rating) continue
    items.push([seg('', `${clean(areaName(d.id, d.name), 24)} `), seg(ratingClass(d.rating), String(d.rating)), seg('dim', ` ${arrow} `), seg(ratingClass(d.ifHighFixed), String(d.ifHighFixed))])
  }
  const dot = o.unicode ? '·' : '-'
  const mid: Line = [seg('dim', ` ${dot} `)]
  const out: Line[] = []
  let cur: Line = [sp(1), seg('dim', prefix)]
  let onLine = 0
  let placed = 0
  while (placed < items.length) {
    const add = onLine === 0 ? items[placed]! : [...mid, ...items[placed]!]
    if (width(cur) + width(add) <= max) { cur = [...cur, ...add]; onLine++; placed++; continue }
    // The next item does not fit: start the next line if one is allowed and it would help, else stop and count the rest.
    if (out.length + 1 >= lines || onLine === 0) break
    out.push(cur)
    cur = [sp(1 + textWidth(prefix))]
    onLine = 0
  }
  out.push(cur)
  const left = items.length - placed
  if (left > 0) {
    const tail: Line = [seg('dim', ` ${dot} +${left} more`)]
    const last = out[out.length - 1]!
    out[out.length - 1] = width(last) + width(tail) <= max ? [...last, ...tail] : last
  }
  return out.map((l) => cutLine(l, max))
}

// ---------------------------------------------------------------------------------------------
// The screen
// ---------------------------------------------------------------------------------------------

/**
 * The report as lines for a wide terminal, or the plain block when the terminal is under 80 columns wide.
 * The lines carry colour codes only when `color` is set, and Unicode marks only when `unicode` and `color` are both set.
 */
export function renderSquares(report: Report, o: SquaresOptions): string[] {
  if (o.columns < MEDIUM_COLUMNS) return renderReport(report, { columns: COLUMNS, ...(o.account ? { account: o.account } : {}) })

  const cols = o.columns
  const wide = cols >= WIDE_COLUMNS
  const budget = Math.max(1, Math.min(o.rows, wide ? WIDE_ROWS : MEDIUM_ROWS))
  const glyphs = o.color && o.unicode
  const marks = glyphs ? MARKS_UNICODE : MARKS_ASCII
  const dot = o.unicode ? '·' : '-'
  const paint = painter(o.color)
  const pro = o.tier === 'pro'

  // Header: the left part always, the right part when it fits.
  const left: Line = [sp(1), seg('br', 'ShipGuard'), seg('dim', ` ${dot} agent setup report ${dot} `), seg(pro ? 'ok' : 'ac', pro ? 'Pro' : 'Free')]
  const rightParts = [
    ...(o.header?.agents && o.header.agents.length > 0 ? [clean(o.header.agents.join(', '), 40)] : []),
    ...(o.header?.project ? [clean(o.header.project, 40)] : []),
    ...(o.header?.when ? [clean(o.header.when, 20)] : []),
  ]
  let headerLine = left
  for (let n = rightParts.length; n > 0; n--) {
    const right: Line = [seg('dim', `${rightParts.slice(rightParts.length - n).join(` ${dot} `)} `)]
    if (width(left) + 2 + width(right) <= cols) { headerLine = [...left, sp(cols - width(left) - width(right)), ...right]; break }
  }

  // Found: one line, a kind found nowhere is left out. Where width allows each kind names where it sits (project, home);
  // a place that was not read is never counted as none (the Not checked line names it).
  const foundWith = (split: boolean): string[] => (o.found ?? []).flatMap((r) => {
    const places: Array<readonly [number, string]> = []
    if (r.project !== null && r.project > 0) places.push([r.project, 'project'])
    if (r.user !== null && r.user > 0) places.push([r.user, r.kind === 'key files' ? 'home' : 'user'])
    if (r.local !== undefined && r.local > 0) places.push([r.local, 'this project only'])
    if (places.length === 0) return []
    const n = places.reduce((a, p) => a + p[0], 0)
    const text = `${n} ${n === 1 ? r.kind.replace(/s$/, '') : r.kind}`
    return [split && places.length > 1 ? `${text} (${places.map((p) => `${p[0]} ${p[1]}`).join(', ')})` : text]
  })
  const foundFull = foundWith(true)
  const foundShort = foundWith(false)
  const foundLine: Line | null = foundFull.length === 0 ? null
    : pick([
      [sp(1), seg('dim', 'Found  '), seg('', foundFull.join(` ${dot} `))],
      [sp(1), seg('dim', 'Found  '), seg('', foundShort.join(` ${dot} `))],
    ], cols)

  // Legend: the longest wording that fits.
  const m = marks
  const legendFull: Line = [
    sp(1), seg('ok', m.followed), seg('', ' followed   '), seg('hi', m.high), seg('md', m.medium), seg('lo', m.low), seg('', ` ${STATUS_WORDS.notFollowed} (high, medium, low)   `),
    seg('ac', m.uncovered), seg('', ' uncovered   '), seg('dim', m.notChecked), seg('', ' not checked, or Pro only'),
  ]
  const legendShort: Line = [
    sp(1), seg('ok', m.followed), seg('', ' followed  '), seg('hi', m.high), seg('md', m.medium), seg('lo', m.low), seg('', ' not followed  '),
    seg('ac', m.uncovered), seg('', ' uncovered  '), seg('dim', m.notChecked), seg('', ' not checked'),
  ]
  // With the ASCII marks "not checked" and "Pro only" are two different marks, so the legend names both.
  const legendAscii: Line = [
    sp(1), seg('ok', m.followed), seg('', ' followed   '), seg('hi', m.high), sp(1), seg('md', m.medium), sp(1), seg('lo', m.low), seg('', ` ${STATUS_WORDS.notFollowed} (high, medium, low)   `),
    seg('ac', m.uncovered), seg('', ' uncovered   '), seg('dim', m.notChecked), seg('', ' not checked   '), seg('dim', m.proOnly), seg('', ' Pro only'),
  ]
  const legendAsciiShort: Line = [
    sp(1), seg('ok', m.followed), seg('', ' followed  '), seg('hi', m.high), sp(1), seg('md', m.medium), sp(1), seg('lo', m.low), seg('', ' not followed  '),
    seg('ac', m.uncovered), seg('', ' uncovered  '), seg('dim', m.notChecked), seg('', ' not checked  '), seg('dim', m.proOnly), seg('', ' Pro only'),
  ]
  const legend = glyphs ? pick([legendFull, legendShort], cols) : pick([legendAscii, legendAsciiShort], cols)

  // Area rows: one global layout so the columns line up.
  const rows = areaRows(report, o)
  const NAME = 23
  const lead = 1 + NAME + 1 + 5 + 2
  const maxSquares = Math.max(0, ...rows.map((r) => squaresWidth(r.kinds.length)))
  let level = 0
  const countsW = (lv: number): number => Math.max(0, ...rows.map((r) => width(r.counts(lv))))
  while (level < 1 && cols - lead - 2 - countsW(level) < maxSquares) level++
  const sqW = Math.max(0, Math.min(maxSquares, cols - lead - 2 - countsW(level)))
  const areaLines: Line[] = rows.map((r) => {
    const sq = squareSegs(r.kinds, marks, sqW)
    const pad = sqW - width(sq)
    return cutLine([sp(1), seg('', clean(r.name, NAME).padEnd(NAME)), sp(1), r.rating, sp(2), ...sq, sp(pad + 2), ...r.counts(level)], cols)
  })
  // On a window too short for the minimum findings, the Pro-only rows share one line (the areas a Free report does not carry).
  const proNames = rows.filter((r) => r.proOnly).map((r) => clean(r.name, NAME))
  const proLine: Line = cutLine([sp(1), seg('dim', `Pro only: ${proNames.join(', ')}`)], cols)
  const areaBlock = (collapsed: boolean): Line[] => (collapsed && proNames.length > 1 ? [...areaLines.filter((_, i) => !rows[i]!.proOnly), proLine] : areaLines)

  // Totals and the lines under them.
  const sev = severityParts(report.findings)
  const checked = report.dimensions.reduce((n, d) => n + d.checked, 0)
  const total = report.dimensions.reduce((n, d) => n + d.total, 0)
  const followed = report.dimensions.reduce((n, d) => n + d.followed, 0)
  const notFollowed = report.dimensions.reduce((n, d) => n + d.notFollowed, 0)
  // A note is a check that says something without being followed or not (it is not counted in the totals); its words are listed under the totals and in the findings file.
  const noteCount = report.dimensions.reduce((n, d) => n + d.notes, 0)
  const notesPart: Seg[] = noteCount > 0 ? [seg('dim', ` ${dot} ${noteCount} ${noteCount === 1 ? 'note' : 'notes'}`)] : []
  const totalsFull: Line = [
    sp(1), seg('br', `${checked} of ${total}`), seg('', ' best practices checked: '), seg('ok', `${followed} followed`), seg('', ` ${dot} `), seg(notFollowed > 0 ? 'hi' : 'dim', `${notFollowed} ${STATUS_WORDS.notFollowed}`),
    ...(notFollowed > 0 ? [seg('dim', ` (${sev.high} high ${dot} ${sev.medium} medium ${dot} ${sev.low} low)`)] : []),
    ...notesPart,
  ]
  const totalsMid: Line = [sp(1), seg('br', `${checked} of ${total}`), seg('', ' checked: '), seg('ok', `${followed} followed`), seg('', ` ${dot} `), seg(notFollowed > 0 ? 'hi' : 'dim', `${notFollowed} not followed`), ...notesPart]
  const totalsShort: Line = [sp(1), seg('br', `${checked} of ${total}`), seg('', ' checked: '), seg('ok', `${followed} followed`), seg('', ` ${dot} `), seg(notFollowed > 0 ? 'hi' : 'dim', `${notFollowed} not followed`)]
  const totals = pick([totalsFull, totalsMid, totalsShort], cols)

  const reasons = [...new Set(report.dimensions.flatMap((d) => d.notChecked.map((n) => clean(n.file !== undefined ? `${n.reason} ${n.file}` : n.reason, 80))))]
  const notRun = report.dimensions.reduce((n, d) => n + d.notRun, 0)
  const uncovered = report.dimensions.reduce((n, d) => n + d.uncovered, 0)
  // Every reason is named (a place that was not read must be visible); the text wraps to a second row rather than hiding some.
  const notCheckedTexts: string[] = []
  if (notRun > 0 || reasons.length > 0) notCheckedTexts.push(`Not checked ${notRun}${reasons.length === 0 ? '' : `: ${reasons.join('; ')}`}`)
  // Served rows past the cap were not read at all: said every time, never silent.
  const overCap = report.rows?.overCap ?? 0
  if (overCap > 0) notCheckedTexts.push(`${overCap} served ${overCap === 1 ? 'row' : 'rows'} not read`)
  if (uncovered > 0) notCheckedTexts.push(`uncovered ${uncovered}: low confidence, listed but not counted`)
  const notCheckedAt = (withReasons: boolean): Line[] => {
    // Short form: the count stays, the reasons are left to the findings file.
    const texts = withReasons ? notCheckedTexts : notCheckedTexts.map((t, i) => (i === 0 && t.startsWith('Not checked') ? `Not checked ${notRun}` : t))
    return texts.length === 0 ? [] : wrapText(texts.join(` ${dot} `), cols - 1, 1, withReasons ? 3 : 1).map((t): Line => [seg('', t)])
  }

  // A note that fired is said by its words, not only counted. All of them share one row where they fit, to spare the screen rows.
  const noteWords = report.dimensions.flatMap((d) => d.checks.filter((c) => c.status === 'note').map((c) => safeName(c.practice, 200)))
  const firedNotes: Line[] = noteWords.length === 0 ? [] : wrapText(`${noteWords.length === 1 ? 'Note' : 'Notes'}: ${noteWords.join(` ${dot} `)}`, cols - 1, 1, 3).map((t): Line => [seg('dim', t)])

  const ifHigh = ifHighLines(report, o, cols, wide ? 2 : 1)

  // Account block: the sign-in or plan line, and for anyone not on Pro what Pro adds and how to try it. The area names go first when the line is too long.
  const proAreas = DIMENSIONS.filter((d) => d.tier === 'pro')
  const counts = report.upgrade ?? (o.account?.plan === 'pro' ? null : {})
  const accountAt = (names: boolean, short: boolean): string[] => accountLines(o.account!, counts, { dot, short, ...(names ? { areaNames: proAreas.map((d) => pointerName(d.id, d.name)) } : {}) })
  let accountTexts = o.account === undefined ? [] : accountAt(true, false)
  for (const [names, short] of [[true, true], [false, false]] as const) {
    if (accountTexts.length === 3 && textWidth(accountTexts[1]!) + 1 > cols) accountTexts = accountAt(names, short)
  }
  const accountLine = (t: string, i: number): Line => [sp(1), seg(i === 0 ? 'br' : i === accountTexts.length - 1 && accountTexts.length >= 2 ? 'ac' : '', t)]
  // The sign-in (or plan) line always stays; the second line (what Pro adds) and the third (how to try it) are given up in that order.
  const accountAt2 = (detail: boolean, tryPro: boolean): Line[] => accountTexts.flatMap((t, i): Line[] => {
    // A non-Pro block is the sign-in line, what Pro adds (only when the plan data gave a count), then how to try it.
    if (accountTexts.length >= 2 && ((accountTexts.length === 3 && i === 1 && !detail) || (i === accountTexts.length - 1 && !tryPro))) return []
    return [accountLine(t, i)]
  })

  const noteLines: Line[] = (o.notes ?? []).flatMap((n) => wrapText(safeName(n, 400), cols - 1, 1, 3).map((t): Line => [seg('', t)]))

  const model = pick([
    [sp(1), seg('dim', 'Reads setup files, runs no model: same setup, same report, whatever model or agent did the work.')],
    [sp(1), seg('dim', 'Reads setup files, runs no model: same setup, same report.')],
  ], cols)
  // The closing statement every report carries, always the whole sentence (the same words as the plain block and the findings
  // file): one row when it fits the width, else wrapped over as many rows as it needs.
  const closingLines: Line[] = textWidth(` ${LAYERED_DEFENSE_STATEMENT}`) <= cols - 1 ? [[sp(1), seg('dim', LAYERED_DEFENSE_STATEMENT)]]
    : wrapText(LAYERED_DEFENSE_STATEMENT, cols - 1, 1, 1).map((t): Line => [seg('dim', t)])
  const arrow = o.unicode ? '→' : '->'
  const file = o.findingsFile ?? '.shipguard/agents-report.json'
  // (the file name is cleaned and cut below)
  // True for Free and Pro: the fix text of a paid check is never stored in the file, it is printed by `agents --json`.
  const jsonLine: Line | null = o.findingsFile === null ? null : pick([
    [sp(1), seg('dim', 'Findings file  '), seg('ac', clean(file, 60)), seg('dim', `  ${arrow}  give it to your coding agent · fix details: shipguard agents --json`)],
    [sp(1), seg('dim', 'Findings file  '), seg('ac', clean(file, 60)), seg('dim', `  ${arrow}  fix details: shipguard agents --json`)],
    [sp(1), seg('dim', 'Findings  '), seg('ac', clean(file, 60)), seg('dim', `  ${arrow}  details: shipguard agents --json`)],
    [sp(1), seg('dim', 'Findings file  '), seg('ac', clean(file, 60))],
  ], cols)

  // Findings: the most serious first. They get the rows that are left.
  // Counted findings first (most serious first), then the served rows at low confidence, which are listed and not counted.
  const listed = [...report.findings].sort((a, b) => Number(a.status === 'uncovered') - Number(b.status === 'uncovered') || SEV_ORDER[a.severity] - SEV_ORDER[b.severity])
  const cellWidth = Math.max(0, ...listed.map((f) => textWidth(findingConfidence(f))))
  const blank: Line = []
  // One line when this run was compared with an earlier one (none on a first run).
  const moveText = movementText(report)
  const movement: Line | null = moveText === null ? null : [sp(1), seg('dim', moveText)]

  // Assemble with the optional lines in the order they are given up when the rows run out.
  const optional = { blanks: true, model: true, detail: true, ifHigh: true, reasons: true, found: true, tryPro: true, proRows: true }
  const build = (k: number): Line[] => {
    const gap = (): Line[] => (optional.blanks ? [blank] : [])
    const out: Line[] = [headerLine, ...(foundLine && optional.found ? [foundLine] : []), ...gap(), legend, ...areaBlock(!optional.proRows)]
    if (listed.length > 0) {
      out.push(...gap())
      const rest = listed.length - k
      const label = `${k} of ${listed.length}${rest > 0 ? ` ${dot} ${rest} more in the findings file` : ''}`
      out.push([sp(1), seg('br', 'Top findings'), seg('dim', `  ${label}`)])
      for (const f of listed.slice(0, k)) out.push(findingLine(f, cols, cellWidth))
    }
    out.push(...gap())
    out.push(...(optional.ifHigh ? ifHigh : []), totals)
    if (movement !== null) out.push(movement)
    out.push(...notCheckedAt(optional.reasons))
    out.push(...firedNotes)
    const accountBlock = accountAt2(optional.detail, optional.tryPro)
    if (accountBlock.length > 0) out.push(...gap(), ...accountBlock)
    out.push(...noteLines)
    if (optional.model) out.push(model)
    out.push(...closingLines)
    if (jsonLine) out.push(jsonLine)
    return out
  }
  let k = listed.length
  let lines = build(k)
  const over = (): boolean => lines.length > budget
  // Rows run out: the "no model" line goes first, then the findings shrink to the guaranteed minimum, then the Pro-only area
  // rows (they share one line), the second account line, the "if the high are fixed" row, the not-checked reasons (the count
  // stays), the blank rows, the found line and the "try Pro" line. The minimum of findings, the totals, the closing statement and the sign-in line stay. Only a window too
  // short for all of that cuts the findings below the minimum.
  const minK = Math.min(MIN_FINDINGS, listed.length)
  const give = (key: keyof typeof optional): void => { if (over() && optional[key]) { optional[key] = false; lines = build(k) } }
  give('model')
  while (over() && k > minK) { k--; lines = build(k) }
  for (const key of ['proRows', 'detail', 'ifHigh', 'reasons', 'blanks', 'found', 'tryPro'] as const) give(key)
  while (over() && k > 0) { k--; lines = build(k) }
  // Rows left over after the lines were given up come back: the lines that carry the most first (the blank rows last), then findings.
  if (!over()) {
    for (const key of ['ifHigh', 'detail', 'reasons', 'found', 'tryPro', 'proRows', 'model', 'blanks'] as const) {
      if (optional[key]) continue
      optional[key] = true
      const again = build(k)
      if (again.length <= budget) lines = again
      else optional[key] = false
    }
    while (k < listed.length && build(k + 1).length <= budget) { k++; lines = build(k) }
  }
  // Last resort on a very short window: the first lines are kept and the findings file line stays last.
  if (lines.length > budget) lines = [...lines.slice(0, Math.max(1, budget - 1)), lines[lines.length - 1]!]

  return lines.map((l) => toString(cutLine(l, cols), paint))
}
