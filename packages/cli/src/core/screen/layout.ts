/**
 * screen/layout.ts: draws the scan screen from a ScreenModel. Pure: the same model and options give the same lines.
 *
 * Every line is a list of (class, text) segments, never a string with markup in it, so a name taken from the machine
 * cannot add colour or anything else. A control character is replaced before it is painted. No line is wider than the
 * width: a line that does not fit is cut with a visible "...".
 *
 * Wide layout (100 columns) and narrow layout (72 columns). NO_COLOR: no escape bytes, the same text. A non-UTF-8 locale:
 * ASCII marks. The words never depend on colour.
 */
import type { Cls, FindingRow, FindingSeverity, LastLine, Level, Mark, PlanWords, RenderOpts, RowModel, ScreenModel, Seg, Sure } from './types.js'

export const WIDE_WIDTH = 100
export const NARROW_WIDTH = 72

/**
 * The width to draw for a terminal of `cols` columns. null (not a terminal) and anything under 100 use the narrow layout at 72
 * (a terminal under 72 wraps; nothing is cut for it). At exactly 100 columns the wide layout is drawn one column short, so a
 * terminal that wraps at the last column does not print a blank line after every row.
 */
export function resolveWidth(cols: number | null | undefined): number {
  if (cols == null || cols < WIDE_WIDTH) return NARROW_WIDTH
  return cols === WIDE_WIDTH ? WIDE_WIDTH - 1 : WIDE_WIDTH
}

// ---------------------------------------------------------------------------------------------
// Text width and cutting
// ---------------------------------------------------------------------------------------------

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

/** Cut a title at a word to `max` columns, ending in "...". A single long word is cut where it stands. */
export function cutWord(text: string, max: number): string {
  if (max <= 0) return ''
  if (textWidth(text) <= max) return text
  if (max <= 3) return '.'.repeat(max)
  const head = take(text, max - 3)
  const at = head.lastIndexOf(' ')
  return `${at > 0 ? head.slice(0, at) : head}...`
}

type Line = Seg[]
const seg = (cls: Cls, text: string): Seg => [cls, text]
const width = (l: Line): number => l.reduce((n, s) => n + textWidth(s[1]), 0)
const sp = (n: number): Seg => ['', ' '.repeat(Math.max(0, n))]

/** Pad a line with spaces up to `n` columns (a longer line is left as it is). */
function pad(l: Line, n: number): Line {
  const w = width(l)
  return w < n ? [...l, sp(n - w)] : l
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

// ---------------------------------------------------------------------------------------------
// Painting
// ---------------------------------------------------------------------------------------------

/** The SGR code of each class (the colours of the screen). */
const SGR: Record<Cls, string> = {
  '': '', br: '1', white: '1;97', ac: '36', acb: '1;36', dim: '90', grey: '38;5;239', ok: '32', md: '33', hi: '91', crit: '1;91', lo: '94',
}

function toString(l: Line, color: boolean): string {
  const out = l.map(([cls, text]) => {
    // A control character, a line separator or a text-direction override cannot get through: the only escape bytes in the output are the ones painted here.
    const t = text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202A-\u202E\u2066-\u2069]/g, '?')
    return color && SGR[cls] !== '' ? `\x1b[${SGR[cls]}m${t}\x1b[0m` : t
  }).join('')
  return out.replace(/\s+$/, '')
}

// ---------------------------------------------------------------------------------------------
// Glyphs
// ---------------------------------------------------------------------------------------------

interface Glyphs {
  ok: string; dot: string; dotOff: string; unmeasured: string; sep: string; tl: string; tr: string; bl: string; br: string; h: string; v: string
}

const UNICODE: Glyphs = { ok: '■', dot: '●', dotOff: '○', unmeasured: '*', sep: '·', tl: '╭', tr: '╮', bl: '╰', br: '╯', h: '─', v: '│' }
const ASCII: Glyphs = { ok: '#', dot: '*', dotOff: '.', unmeasured: '~', sep: '-', tl: '+', tr: '+', bl: '+', br: '+', h: '-', v: '|' }

const SEV_CLASS: Record<FindingSeverity, Cls> = { critical: 'crit', high: 'hi', medium: 'md', low: 'lo', info: 'lo' }
const SEV_WORD: Record<FindingSeverity, string> = { critical: 'CRIT', high: 'HIGH', medium: 'MED', low: 'LOW', info: 'LOW' }
const LEVEL_CLASS: Record<Level, Cls> = { high: 'ok', medium: 'md', low: 'dim' }
const LEVEL_DOTS: Record<Level, number> = { high: 3, medium: 2, low: 1 }
const MARK_CLASS: Record<Exclude<Mark, 'ok'>, Cls> = { H: 'hi', M: 'md', L: 'lo', none: 'dim' }

/** `●●○` and the star of an unmeasured level; with the word when `word` is set (padded to 7 columns: ` medium`, ` low   `). */
function sureSegs(s: Sure, g: Glyphs, word: boolean): Line {
  const n = LEVEL_DOTS[s.level]
  const out: Line = [seg(LEVEL_CLASS[s.level], g.dot.repeat(n) + g.dotOff.repeat(3 - n)), seg('dim', s.measured ? ' ' : g.unmeasured)]
  if (word) out.push(seg(LEVEL_CLASS[s.level], ` ${s.level.padEnd(6)}`))
  return out
}

/** Columns that `n` marks take, in groups of five with a space between the groups. */
const marksWidth = (n: number): number => (n === 0 ? 0 : n + Math.floor((n - 1) / 5))

function marksSegs(marks: Mark[], g: Glyphs, room: number, cap: number): Line {
  let shown = marks.length
  const tail = (k: number): number => (k < marks.length ? 1 + String(marks.length - k).length + 1 : 0)
  while (shown > 0 && (shown > cap || marksWidth(shown) + tail(shown) > room)) shown--
  const out: Line = []
  for (let i = 0; i < shown; i++) {
    if (i > 0 && i % 5 === 0) out.push(sp(1))
    const m = marks[i]!
    out.push(m === 'ok' ? seg('ok', g.ok) : seg(MARK_CLASS[m], m === 'none' ? '-' : m))
  }
  if (shown < marks.length) out.push(seg('dim', ` +${marks.length - shown}`))
  return out
}

// ---------------------------------------------------------------------------------------------
// Pieces of the screen
// ---------------------------------------------------------------------------------------------

const ratingClass = (r: number): Cls => (r >= 9 ? 'ok' : r >= 5 ? 'md' : 'hi')

function ratingSegs(r: RowModel['rating']): Line {
  if (r.kind === 'pro') return [seg('ac', 'Pro')]
  if (r.kind === 'dash') return [seg('dim', ' -')]
  if (r.kind === 'none') return [seg('dim', '-/10')]
  return [seg(ratingClass(r.value), `${r.value}/10`)]
}

function planSegs(p: PlanWords): Line[] {
  const plan: Seg = p.plan === 'pro' ? seg('acb', 'Pro plan') : p.plan === 'free' ? seg('br', 'Free plan') : seg('br', 'Plan not verified')
  const signed = seg('dim', ` · ${p.signedIn ? 'signed in' : 'signed out'}`)
  return [[plan, signed]]
}

function headerLines(m: ScreenModel, narrow: boolean, g: Glyphs, w: number): Line[] {
  const title = seg('white', `ShipGuard ${g.sep} scan ${m.view}`)
  const plan = planSegs(m.plan)[0]!.map((s): Seg => (s[0] === 'dim' ? seg('dim', s[1].replace('·', g.sep)) : s))
  // A long project name gives way, never the facts after it.
  const rest = [...m.found, m.when].join(` ${g.sep} `)
  const detail = seg('dim', [cutWord(m.project, Math.max(8, w - textWidth(rest) - 3)), rest].join(` ${g.sep} `))
  if (narrow) return [[title], plan, [detail]]
  return [[title, seg('dim', '   '), ...plan], [detail]]
}

function legendLine(narrow: boolean, g: Glyphs): Line {
  const l: Line = [
    seg('ok', g.ok), seg('', ' no issue  '), seg('hi', 'H '), seg('md', 'M '), seg('lo', 'L'), seg('', ' not followed  '), seg('dim', '-'), seg('', ' not checked'),
  ]
  if (!narrow) l.push(seg('', '  '), seg('md', g.dot.repeat(2) + g.dotOff), seg('', ' sure'), seg('dim', ` (${g.unmeasured} not yet measured)`))
  return l
}

function cardTop(title: string, note: string, w: number, g: Glyphs): Line {
  const head: Line = [seg('ac', `${g.tl}${g.h} `), seg('white', title), seg('dim', `  ${note} `)]
  const fill = Math.max(1, w - 1 - width(head))
  return [...head, seg('ac', g.h.repeat(fill)), seg('ac', g.tr)]
}

function cardLine(inner: Line, w: number, g: Glyphs): Line {
  const content = pad(cutLine(inner, w - 4), w - 4)
  return [seg('ac', `${g.v} `), ...content, seg('ac', ` ${g.v}`)]
}

function cardBottom(w: number, g: Glyphs): Line {
  return [seg('ac', g.bl + g.h.repeat(w - 2) + g.br)]
}

function rowLine(r: RowModel, narrow: boolean, inner: number, g: Glyphs): Line {
  const NAME = narrow ? 18 : 24
  const RAT = narrow ? 6 : 7
  const SURE = narrow ? 5 : 12
  const MARKS = narrow ? 21 : 35
  const name = cutWord(narrow ? r.short : r.name, NAME)
  let l: Line = [seg(r.proOnly ? 'grey' : '', name)]
  l = pad(l, NAME)
  l.push(...ratingSegs(r.rating))
  l = pad(l, NAME + RAT)
  if (r.sure) l.push(...sureSegs(r.sure, g, !narrow))
  l = pad(l, NAME + RAT + SURE)
  l.push(...marksSegs(r.marks, g, MARKS, narrow ? 12 : Infinity))
  // A row with no marks lets a long result start where the marks would ("rulebook not loaded" must not be cut).
  const resultW = r.result.reduce((n, x) => n + textWidth(x[1]), 0)
  const resultAt = r.marks.length === 0 && resultW > inner - (NAME + RAT + SURE + MARKS) ? NAME + RAT + SURE : NAME + RAT + SURE + MARKS
  l = pad(l, resultAt)
  l.push(...r.result)
  return cutLine(l, inner)
}

/** The word-wrapped lines of a plain sentence; the continuation lines are indented by `hang`. */
export function wrapPlain(text: string, max: number, hang = 2): string[] {
  const out: string[] = []
  let cur = ''
  for (const word of text.split(/\s+/).filter((w) => w !== '')) {
    const next = cur === '' ? word : `${cur} ${word}`
    if (textWidth(next) <= max || cur === '') cur = next
    else {
      out.push(cur)
      cur = ' '.repeat(hang) + word
    }
  }
  if (cur !== '') out.push(cur)
  return out
}

function findingLine(f: FindingRow, narrow: boolean, w: number, g: Glyphs): Line[] {
  const head: Line = [seg(SEV_CLASS[f.severity], SEV_WORD[f.severity].padEnd(5)), ...sureSegs(f.sure, g, !narrow), seg('', ' ')]
  const loc = f.loc !== null && !narrow ? `${f.loc}  ` : ''
  const tag = f.pro ? 5 : 0
  const room = w - width(head) - tag
  const title = cutWord(loc + f.title, room)
  const l: Line = [...head]
  if (loc !== '' && title.startsWith(loc)) l.push(seg('dim', loc), seg('br', title.slice(loc.length)))
  else l.push(seg('br', title))
  const out: Line[] = [f.pro ? [...pad(l, w - 3), seg('ac', 'Pro')] : l]
  if (f.blocking && f.fix !== null) out.push([sp(5), seg('dim', cutWord(`fix: ${f.fix}`, w - 5))])
  return out
}

function summaryLines(s: ScreenModel['summary'], narrow: boolean, w: number): Line[] {
  const parts: Line = [seg('white', 'Summary  '), seg('br', s.head)]
  const split: Seg[] = []
  const add = (n: number, cls: Cls, word: string): void => {
    if (n > 0) split.push(...(split.length > 0 ? [seg('dim', ' · ')] : []), seg(cls, `${n} ${word}`))
  }
  if (s.showSplit) {
    add(s.counts.critical, 'crit', 'critical')
    add(s.counts.high, 'hi', 'high')
    add(s.counts.medium, 'md', 'medium')
    add(s.counts.low, 'lo', 'low')
  }
  if (split.length > 0) parts.push(seg('', '  '), ...split)
  const blocks: Line = [seg('dim', 'Blocks a push: '), s.blocks === 'none' ? seg('ok', 'none') : seg('hi', s.blocks)]
  const next: Line = [seg('dim', `next: ${s.next}`)]
  if (narrow) {
    const both: Line = [sp(9), ...blocks, seg('dim', ' · '), ...next]
    // When both do not fit on one line, the next step takes a line of its own.
    return width(both) <= w ? [parts, both] : [parts, [sp(9), ...blocks], [sp(9), ...next]]
  }
  return [[...parts, seg('dim', '  ·  '), ...blocks, seg('dim', '  ·  '), ...next]]
}

function lastLines(l: LastLine, narrow: boolean): Line[] {
  const p = l.plan
  if (p.plan === 'pro') {
    const usage = l.used !== null ? ` · ${l.used} rulebook scans${narrow ? '' : ' this month'}` : ''
    const run = l.runUsed !== null ? seg('dim', ` · this run used ${l.runUsed}`) : seg('', '')
    return [[seg('', `Pro plan, signed in${usage}`), ...(narrow ? [] : [run])]]
  }
  const who = p.plan === 'free' ? `Free plan, ${p.signedIn ? 'signed in' : 'signed out'}` : 'Signed in, plan not verified'
  if (!l.promo || p.plan === null) return [[seg('', who)]]
  const login: Line = p.signedIn ? [] : [seg('', ' · sign in: '), seg('ac', 'shipguard login')]
  const upgrade: Line = [seg('dim', 'see what Pro adds: '), seg('ac', 'shipguard upgrade')]
  if (narrow) return [[seg('', who), ...login], upgrade]
  return [[seg('', who), ...login, seg('dim', ' · '), ...upgrade]]
}

// ---------------------------------------------------------------------------------------------
// The screen
// ---------------------------------------------------------------------------------------------

/** The screen as text lines. `opts.width` comes from `resolveWidth`. */
export function renderScreen(m: ScreenModel, opts: RenderOpts): string[] {
  const w = opts.width
  const narrow = w < 90
  const g = opts.unicode ? UNICODE : ASCII
  const inner = w - 4
  const lines: Line[] = [...headerLines(m, narrow, g, w), legendLine(narrow, g)]

  m.cards.forEach((card, i) => {
    lines.push(cardTop(`${i + 1} ${g.sep} ${card.title}`, card.note, w, g))
    for (const r of card.rows ?? []) lines.push(cardLine(rowLine(r, narrow, inner, g), w, g))
    for (const t of card.lines ?? []) lines.push(cardLine([seg(t.dim ? 'dim' : '', t.text)], w, g))
    lines.push(cardBottom(w, g))
  })

  lines.push([])
  const f = m.findings
  if (f.shown.length > 0 || f.total > 0) {
    const label = `   ${f.shown.length} of ${f.total}${f.pointer !== null && !narrow ? ` ${g.sep} ${f.pointer}` : ''}`
    lines.push([seg('white', 'Top findings'), seg('dim', label)])
    for (const row of f.shown) lines.push(...findingLine(row, narrow, w, g))
  } else lines.push([seg('white', 'Top findings'), seg('dim', '   none')])

  if (m.extras.length > 0) {
    lines.push([])
    for (const e of m.extras) for (const t of wrapPlain(e, w)) lines.push([seg('dim', t)])
  }
  lines.push([])
  lines.push(...summaryLines(m.summary, narrow, w))
  lines.push(...lastLines(m.last, narrow))
  // The ASCII fallback has no middle dot either (the words of the screen carry no other non-ASCII mark).
  return lines.map((l) => toString(cutLine(l, w), opts.color)).map((t) => (opts.unicode ? t : t.replace(/\u00b7/g, '-').replace(/\u2026/g, '...')))
}
