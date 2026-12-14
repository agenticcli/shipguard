/**
 * screen/assemble.ts: from the facts of a run to the pieces of the screen. Pure: nothing is read, printed or sent here.
 *
 * Only claims backed by real data reach the screen: a Pro check count or a hollow dot appears only when signed data carries it
 * (not in 0.16.4), a level shows its measured form only when the shipped levels data holds it, and "Blocks a push" comes from
 * what `--strict` would really do.
 */
import type { Finding } from '@agenticcli/shared'
import type { RulesRan } from '../rules-ran.js'
import { squaresOf } from '../../modules/report/squares.js'
import { DIMENSIONS } from '../../modules/report/dimensions.js'
import type { LevelSource } from '../../modules/report/confidence.js'
import type { Report, ReportDimension, ReportFinding } from '../../modules/report/types.js'
import { areaSure, CODE_AREA_NAMES, findingSure, markOf, type CodeArea } from './code-areas.js'
import { accountLines, type AccountView } from '../../modules/report/account.js'
import type { CardModel, FindingRow, FindingSeverity, LastLine, Level, Mark, PlanWords, RowModel, Seg, Sure } from './types.js'

/** One area as `areas[]` in the JSON: counts only, additive to the scan object. */
export interface AreaJson {
  id: string
  name: string
  part: 'code' | 'agents' | 'packages'
  tier: 'free' | 'pro'
  checksRun: number
  /** How many checks only Pro runs here: null until signed data carries the number. */
  checksPro: number | null
  followed: number
  notFollowed: number
  notChecked: number
  /** null when no rating is worked out (code areas, and an area where nothing ran). */
  rating: number | null
  confidence: Sure | null
}

// ---------------------------------------------------------------------------------------------
// Code and packages
// ---------------------------------------------------------------------------------------------

const SEV_WORD: Record<string, string> = { critical: 'critical', high: 'high', medium: 'medium', low: 'low', info: 'info' }

/** The words at the end of a code row: `0 found`, `1 low`, or `3 found` when the severities differ. */
function codeResult(area: CodeArea): Seg[] {
  const found = area.checks.flatMap((c) => c.findings)
  if (!area.checks.some((c) => c.applied)) return [['dim', 'not checked']]
  if (found.length === 0) return [['dim', '0 found']]
  const sevs = new Set(found.map((f) => f.severity))
  const worst = ['critical', 'high', 'medium', 'low', 'info'].find((s) => sevs.has(s as Finding['severity']))!
  const cls = worst === 'critical' ? 'crit' : worst === 'high' ? 'hi' : worst === 'medium' ? 'md' : 'lo'
  return [[cls, sevs.size === 1 ? `${found.length} ${SEV_WORD[worst]}` : `${found.length} found`]]
}

function codeRow(area: CodeArea): RowModel {
  const names = CODE_AREA_NAMES[area.id]
  return {
    name: names.name, short: names.short, rating: { kind: 'dash' }, sure: areaSure(area.checks),
    marks: area.checks.map(markOf), result: codeResult(area),
  }
}

export function codeAreaJson(area: CodeArea): AreaJson {
  const ran = area.checks.filter((c) => c.applied)
  const failed = ran.filter((c) => c.findings.length > 0).length
  return {
    id: area.id, name: CODE_AREA_NAMES[area.id].name, part: area.id === 'packages' ? 'packages' : 'code', tier: area.id === 'packages' ? 'pro' : 'free',
    checksRun: ran.length, checksPro: null, followed: ran.length - failed, notFollowed: failed, notChecked: area.checks.length - ran.length,
    rating: null, confidence: areaSure(area.checks),
  }
}

export interface CodeCardsInput {
  areas: readonly CodeArea[]
  rules: RulesRan | undefined
}

/** The code card and the packages card. The words follow what really ran (`rules`), never the plan. */
export function codeCards(i: CodeCardsInput): { cards: CardModel[]; areas: AreaJson[] } {
  const kind = i.rules?.kind ?? 'general'
  const rulebook = kind === 'rulebook' || kind === 'partial'
  const code = i.areas.filter((a) => a.id !== 'packages')
  const pkg = i.areas.find((a) => a.id === 'packages')
  const note = `${code.length} areas · general rules${kind === 'rulebook' ? ' + full rulebook' : kind === 'partial' ? ' + part of the full rulebook' : ''}`
  const cards: CardModel[] = [{ title: 'CODE', note, rows: code.map(codeRow) }]
  const areas = code.map(codeAreaJson)
  let packages: CardModel
  if (rulebook && pkg !== undefined) {
    packages = { title: 'PACKAGES', note: 'known flaws in pinned versions', rows: [codeRow(pkg)] }
    areas.push(codeAreaJson(pkg))
  } else if (rulebook) {
    packages = { title: 'PACKAGES', note: 'known flaws in pinned versions', lines: [{ text: 'No package flaw checks came with the rulebook for this project.' }] }
  } else if (kind === 'fallback' || (i.rules?.kind === 'general' && i.rules.signedOut === true)) {
    packages = { title: 'PACKAGES', note: 'known flaws in pinned versions', lines: [{ text: 'Package flaw checks did not run: the full rulebook was not used.' }] }
  } else {
    packages = {
      title: 'PACKAGES', note: 'known flaws in pinned versions',
      lines: [{ text: 'Package flaw checks come with Pro.' }, { text: 'The general rules have no known-flaw checks for packages.', dim: true }],
    }
  }
  if (pkg === undefined || !rulebook) {
    areas.push({ id: 'packages', name: CODE_AREA_NAMES.packages.name, part: 'packages', tier: 'pro', checksRun: 0, checksPro: null, followed: 0, notFollowed: 0, notChecked: 0, rating: null, confidence: null })
  }
  cards.push(packages)
  return { cards, areas }
}

// ---------------------------------------------------------------------------------------------
// Agent setup
// ---------------------------------------------------------------------------------------------

const SHORT_NAMES: Readonly<Record<string, string>> = {
  'Payments and webhooks': 'Payments, webhooks', 'Environment variables': 'Env variables', 'Changes since approval': 'Changes since OK',
  'Known flaws in packages': 'Package flaws', 'Network and outside writes': 'Network, writes', 'Plugins and skills': 'Plugins, skills',
}
const WIDE_NAMES: Readonly<Record<string, string>> = { 'Network and outside writes': 'Network and writes' }

const MARK_OF: Record<string, Mark> = { high: 'H', medium: 'M', low: 'L', uncovered: 'none', followed: 'ok', notChecked: 'none' }

/** The level of an agent area: the lowest among the checks that ran, a star when any is unmeasured. null when nothing ran. */
function agentSure(d: ReportDimension): Sure | null {
  const ran = d.checks.filter((c) => c.status === 'followed' || c.status === 'not-followed')
  if (ran.length === 0) return null
  const rank: Record<Level, number> = { high: 2, medium: 1, low: 0 }
  let lowest: Level = ran[0]!.confidenceLevel ?? 'medium'
  for (const c of ran) if (rank[c.confidenceLevel ?? 'medium'] < rank[lowest]) lowest = c.confidenceLevel ?? 'medium'
  return { level: lowest, measured: ran.every((c) => c.confidence !== undefined) }
}

function agentRow(d: ReportDimension, findings: ReportFinding[]): RowModel {
  const wide = WIDE_NAMES[d.name] ?? d.name
  const notRated: Seg[] = [['dim', d.notRatedReason === 'rulebook not loaded' ? 'rulebook not loaded' : 'not rated']]
  return {
    name: wide, short: SHORT_NAMES[d.name] ?? wide,
    rating: d.rating === null ? { kind: 'none' } : { kind: 'score', value: d.rating },
    sure: agentSure(d),
    marks: squaresOf(d, findings).map((k) => MARK_OF[k] ?? 'none'),
    result: d.rating === null ? notRated : [[d.notFollowed > 0 ? 'hi' : 'dim', `${d.notFollowed} not followed`]],
  }
}

export function agentAreaJson(d: ReportDimension): AreaJson {
  return {
    id: d.id, name: WIDE_NAMES[d.name] ?? d.name, part: 'agents', tier: d.tier, checksRun: d.checked, checksPro: null, followed: d.followed,
    notFollowed: d.notFollowed, notChecked: d.notRun, rating: d.rating, confidence: agentSure(d),
  }
}

export interface AgentCardInput {
  report: Report
  /** The names of the coding agents found (several are listed). */
  agentNames: readonly string[]
  /** Nothing of an agent setup was found in the project. */
  noSetup: boolean
}

/** The agent setup card: the areas the report carries, then (on a Free run) the Pro areas as grey rows that say Pro. */
export function agentCard(i: AgentCardInput): { card: CardModel; areas: AreaJson[] } {
  const total = DIMENSIONS.length
  const have = i.report.dimensions
  const names = i.agentNames.length > 0 ? `${i.agentNames.join(', ')} · ` : ''
  const note = `${names}${have.length} of ${total} areas`
  const areas = have.map(agentAreaJson)
  if (i.noSetup) return { card: { title: 'AGENT SETUP', note, lines: [{ text: 'No coding agent setup found in this project.' }] }, areas }
  const rows = have.map((d) => agentRow(d, i.report.findings))
  const missing = DIMENSIONS.filter((def) => !have.some((d) => d.id === def.id))
  for (const def of missing) {
    const wide = WIDE_NAMES[def.name] ?? def.name
    rows.push({ name: wide, short: SHORT_NAMES[def.name] ?? wide, rating: { kind: 'pro' }, sure: null, marks: [], result: [['dim', 'checks in Pro']], proOnly: true })
    areas.push({ id: def.id, name: wide, part: 'agents', tier: 'pro', checksRun: 0, checksPro: null, followed: 0, notFollowed: 0, notChecked: 0, rating: null, confidence: null })
  }
  return { card: { title: 'AGENT SETUP', note, rows }, areas }
}

// ---------------------------------------------------------------------------------------------
// Top findings and the summary
// ---------------------------------------------------------------------------------------------

const SEV_RANK: Record<FindingSeverity, number> = { critical: 0, high: 1, medium: 2, low: 3, info: 4 }
const LEVEL_RANK: Record<Level, number> = { high: 0, medium: 1, low: 2 }

export interface CodeFindingFacts {
  finding: Finding
  /** The one-line title (already cleaned, the secret value hidden). */
  title: string
  fix: string | null
  loc: string | null
  /** Found by the full rulebook only. */
  pro: boolean
}

/**
 * The findings in the order the screen lists them: what blocks first, then severity, then how sure, then code before agent
 * setup, then the order the run produced them. Never ranked by "only Pro found it".
 */
export function topFindings(code: readonly CodeFindingFacts[], agent: readonly ReportFinding[], levels: Readonly<Record<string, LevelSource>>): FindingRow[] {
  const rows: Array<FindingRow & { order: number; part: number }> = []
  code.forEach((c, i) => rows.push({
    severity: c.finding.severity, sure: findingSure(c.finding, levels), loc: c.loc, title: c.title, fix: c.fix, pro: c.pro, blocking: c.finding.blocking, order: i, part: 0,
  }))
  agent.filter((f) => f.status === 'not-followed').forEach((f, i) => rows.push({
    severity: f.severity, sure: { level: f.confidenceLevel, measured: f.confidence !== undefined }, loc: null, title: f.title, fix: null, pro: f.source === 'row', blocking: false, order: i, part: 1,
  }))
  rows.sort((a, b) => Number(b.blocking) - Number(a.blocking) || SEV_RANK[a.severity] - SEV_RANK[b.severity] || LEVEL_RANK[a.sure.level] - LEVEL_RANK[b.sure.level] || a.part - b.part || a.order - b.order)
  return rows.map(({ order: _order, part: _part, ...r }) => r)
}

export interface SummaryInput {
  /** `agents` counts what is not followed; the other views count findings. */
  view: 'code' | 'pr' | 'agents' | 'full'
  counts: { critical: number; high: number; medium: number; low: number }
  blocking: number
  /** What `--strict` would do on the code part: 0 = it would not stop. null for the agents view (nothing there stops a push). */
  strictWouldExit: number | null
  degraded: boolean
  /** The scan left files or checks out. */
  notChecked: boolean
}

const sum = (c: SummaryInput['counts']): number => c.critical + c.high + c.medium + c.low

/** The summary: the count, what blocks a push, and the next step. Plain words, no verdict. */
export function buildSummary(i: SummaryInput): { head: string; counts: SummaryInput['counts']; showSplit: boolean; blocks: string; next: string } {
  const n = sum(i.counts)
  const agents = i.view === 'agents'
  let blocks = 'none'
  if (i.strictWouldExit !== null && i.strictWouldExit !== 0) {
    blocks = i.blocking > 0 ? `${i.blocking} ${i.blocking === 1 ? 'finding' : 'findings'}` : i.degraded ? 'the scan did not finish' : 'too many high findings together'
  }
  let next: string
  if (i.blocking > 0) next = `fix the ${i.blocking} blocking`
  else if (i.counts.critical + i.counts.high > 0) next = `fix the ${i.counts.critical + i.counts.high} ${i.counts.critical > 0 && i.counts.high === 0 ? 'critical' : 'high'}`
  else if (n > 0) next = 'review the report'
  else if (i.degraded || i.notChecked) next = 'see what was not checked'
  else next = 'nothing to fix'
  return {
    head: agents ? `${n} not followed` : `${n} ${n === 1 ? 'finding' : 'findings'}`,
    counts: i.counts, showSplit: !agents, blocks, next,
  }
}

/** Severity counts of code findings (critical apart; info counts with low) and agent findings that are not followed. */
export function countSeverities(code: readonly Finding[], agent: readonly ReportFinding[]): SummaryInput['counts'] {
  const c = { critical: 0, high: 0, medium: 0, low: 0 }
  for (const f of code) c[f.severity === 'info' ? 'low' : f.severity]++
  for (const f of agent) if (f.status === 'not-followed') c[f.severity]++
  return c
}

/** A signed-in run whose plan could not be read says so in one plain line (the reason is the account's own: offline, no answer, too many requests). */
export function notVerifiedNote(account: AccountView): string | null {
  return account.signedIn && account.plan === null ? accountLines(account, null)[0] ?? null : null
}

export function planWords(account: { signedIn: boolean; plan: 'free' | 'pro' | null }): PlanWords {
  return { plan: account.signedIn || account.plan !== null ? account.plan : 'free', signedIn: account.signedIn }
}

/** The last line: the plan in words, the scans used (only when the signed plan data carries both numbers) and what this run used. */
export function lastLineFor(account: AccountView, o: { runUsed: number | null; promo: boolean }): LastLine {
  const both = account.scansUsed !== undefined && account.scansAllowance !== undefined && account.scansAllowance > 0
  const used = account.plan === 'pro' && both ? `${account.scansUsed!.toLocaleString('en-US')} of ${account.scansAllowance!.toLocaleString('en-US')}` : null
  return { plan: planWords(account), used, runUsed: account.plan === 'pro' ? o.runUsed : null, promo: o.promo }
}
