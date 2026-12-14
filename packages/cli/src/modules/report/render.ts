/**
 * report/render.ts: the report as text lines, each at most `columns` wide (46 by default). Pure: no colour, no I/O.
 * Every name in the report was cleaned when the report was built; this file only lays it out.
 */
import { accountPlainLine, type AccountView } from './account.js'
import { confidenceText } from './confidence.js'
import { COLUMNS, REASON, SCREEN_CLOSING, STATUS_WORDS } from './constants.js'
import type { Report, ReportDimension, ReportFinding } from './types.js'

const len = (s: string): number => Array.from(s).length

/** Words wrapped to `width`; the first line starts at `first` spaces, the rest at `rest`. A word longer than the line is cut. */
export function wrapText(text: string, width: number, first: number, rest: number): string[] {
  const out: string[] = []
  let line = ' '.repeat(first)
  let empty = true
  const room = (): number => width - len(line)
  // A command to copy ("shipguard login") is one unit: it never splits across two lines.
  const words = text.split(/\s+/).filter((w) => w !== '')
  const units: string[] = []
  for (let i = 0; i < words.length; i++) {
    if (words[i] === 'shipguard' && i + 1 < words.length) { units.push(`shipguard ${words[i + 1]}`); i++ } else units.push(words[i]!)
  }
  for (const raw of units) {
    let word = raw
    for (;;) {
      const need = (empty ? 0 : 1) + len(word)
      if (need <= room()) { line += (empty ? '' : ' ') + word; empty = false; break }
      if (!empty) { out.push(line); line = ' '.repeat(rest); empty = true; continue }
      // One word wider than the whole line: cut it.
      const keep = Math.max(1, room())
      const chars = Array.from(word)
      line += chars.slice(0, keep).join('')
      out.push(line)
      line = ' '.repeat(rest)
      word = chars.slice(keep).join('')
      if (word === '') break
    }
  }
  if (!empty) out.push(line)
  return out
}

/** `left` and `right` on one line, right-aligned; when they do not fit together, the left part is cut. */
function sides(left: string, right: string, width: number): string {
  const gap = width - len(left) - len(right)
  if (gap >= 1) return left + ' '.repeat(gap) + right
  return Array.from(left).slice(0, Math.max(0, width - len(right) - 1)).join('') + ' ' + right
}

const SEV: Record<ReportFinding['severity'], string> = { high: 'HIGH', medium: 'MED ', low: 'LOW ' }

function areaLines(d: ReportDimension, findings: ReportFinding[], width: number): string[] {
  const out: string[] = []
  // An area rated on a single check says so beside the rating, so 0 or 10 is not misread.
  const rating = d.rating === null ? STATUS_WORDS.notRated : `${d.rating}/10${d.checked === 1 ? ` on 1 of ${d.total}` : ''}`
  out.push(sides(`${d.number} ${d.name}`, rating, width))
  const basis = `${d.followed} of ${d.checked} best practices ${STATUS_WORDS.followed} · ${d.notFollowed} ${STATUS_WORDS.notFollowed} · ${d.uncovered} ${STATUS_WORDS.uncovered} · ${d.notRun} ${STATUS_WORDS.notChecked}`
  out.push(...wrapText(d.notes > 0 ? `${basis} · ${d.notes} ${d.notes === 1 ? 'note' : 'notes'}` : basis, width, 2, 4))
  if (d.rating === null && d.notRatedReason !== undefined) out.push(...wrapText(`${STATUS_WORDS.notRated}: ${d.notRatedReason}`, width, 2, 4))
  // Counted findings first, then the ones at low confidence (listed, not counted).
  const mine = findings.filter((x) => x.dimension === d.id)
  for (const f of [...mine.filter((x) => x.status === 'not-followed'), ...mine.filter((x) => x.status === 'uncovered')]) {
    const note = f.status === 'uncovered' ? ' (not counted)' : ''
    out.push(...wrapText(`${SEV[f.severity]} ${confidenceText(f.confidenceLevel, f.confidence)}${note}  ${f.title}`, width, 2, 8))
    if (f.fix !== null) out.push(...wrapText(`fix: ${f.fix}`, width, 8, 13))
  }
  // A note that fired is said by its words (it is never counted).
  for (const c of d.checks.filter((x) => x.status === 'note')) out.push(...wrapText(`Note: ${c.practice}`, width, 2, 4))
  for (const n of d.notChecked) {
    const what = n.reason === REASON.rulebookNotLoaded && n.checks > 0 ? `${n.reason}, ${n.checks} checks` : n.file !== undefined ? `${n.reason} ${n.file}` : n.reason
    out.push(...wrapText(`Not checked: ${what}`, width, 2, 4))
  }
  return out
}

function changesLine(r: Report): string | null {
  if (r.changes === null) return null
  const c = r.changes
  if (c.state === 'quiet') return 'Changes since approve: none'
  const parts = [c.headlines > 0 ? `${c.headlines} ${c.headlines === 1 ? 'change' : 'changes'} to look at` : null, c.quiet > 0 ? `${c.quiet} minor` : null].filter((x): x is string => x !== null)
  return `Changes since approve: ${parts.join(', ')}`
}

/** "Since your last run: 1 new, 2 fixed, 3 still open" when an earlier run was compared; null on a first run. Ids and counts only. */
export function movementText(r: Report): string | null {
  if (r.lastRun === null) return null
  const open = r.findings.filter((f) => f.status === 'not-followed')
  const added = open.filter((f) => f.state === 'new').length
  const still = open.length - added
  return `Since your last run: ${added} new, ${r.lastRun.fixed.length} fixed, ${still} still open`
}

export function renderReport(report: Report, opts: { columns?: number; account?: AccountView } = {}): string[] {
  const width = opts.columns ?? COLUMNS
  const out: string[] = []
  const tag = report.tier === 'pro' ? ' [Pro]' : ''
  out.push(sides('AGENT SETUP REPORT', `ShipGuard${report.appVersion ? ` ${report.appVersion}` : ''}${tag}`, width))
  out.push(...wrapText(`Confidence: high ${report.options.highFrom}% and up, medium ${report.options.mediumFrom} to ${report.options.highFrom - 1}%, low under ${report.options.mediumFrom}%. A low Pro finding is listed, not counted.`, width, 0, 0))
  if (report.tier === 'pro') {
    const loaded = !report.dimensions.some((d) => d.notChecked.some((n) => n.reason === REASON.rulebookNotLoaded))
    out.push(`Rulebook: ${loaded ? 'loaded' : 'not loaded'}`)
  }
  out.push('')
  for (const d of report.dimensions) out.push(...areaLines(d, report.findings, width))
  out.push('')
  const ch = changesLine(report)
  if (ch !== null) out.push(...wrapText(ch, width, 0, 2))
  const move = movementText(report)
  if (move !== null) out.push(...wrapText(move, width, 0, 2))
  const adds = [report.upgrade?.areas !== undefined ? `${report.upgrade.areas} more ${report.upgrade.areas === 1 ? 'area' : 'areas'}` : null, report.upgrade?.checks !== undefined ? `${report.upgrade.checks} more checks` : null].filter((x) => x !== null)
  if (adds.length > 0) out.push(...wrapText(`With Pro: ${adds.join(', ')}`, width, 0, 2))
  if (opts.account !== undefined) out.push(...wrapText(accountPlainLine(opts.account), width, 0, 2))
  if (ch !== null || adds.length > 0 || opts.account !== undefined) out.push('')
  out.push(...SCREEN_CLOSING)
  return out
}
