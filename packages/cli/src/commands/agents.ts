import { mkdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { Command } from 'commander'
import { EXIT_CODES } from '@agenticcli/shared'
import { logger } from '../utils/logger.js'
import { ensureShipguardDirIgnored, pathEscapeReason, writeFileAtomic } from '../utils/paths.js'
import {
  accountJson, buildReport, reportForDisk, reportJson, upgradeJson, type AccountView, type ReportInput,
} from '../modules/report/index.js'
import { SHIPPED_LEVELS } from '../modules/report/levels.js'
import { agentCard, buildSummary, notVerifiedNote, countSeverities, lastLineFor, planWords, topFindings, type AreaJson } from '../core/screen/assemble.js'
import { renderScreen, resolveWidth } from '../core/screen/layout.js'
import type { CardModel, ScreenModel } from '../core/screen/types.js'
import type { LocalFacts } from '../modules/fact-rows/index.js'
import { detectAgent, detectCi } from '../core/telemetry.js'
import { agentReachConsent, consentRefusedLine } from '../modules/agent-card/cred-presence.js'
import { hasConsent, hasDeclined, recordConsent } from '../modules/consent.js'
import { freeUsedVsGranted, historyNote, usedVsGrantedForDisk } from '../modules/chat-logs/facts.js'
import { allReadJson, allReadLines, FINDINGS_FILE } from '../modules/agent-card/read-paths.js'
import type { ReachReader } from '../modules/agent-card/axes.js'
import { gatherReach, type Gathered } from '../modules/agent-card/reach-input.js'
import { fsReader } from '../modules/agent-card/reader.js'
import {
  agentReachJson, agentSetupJson, changesJson, cleanStrings, doorsJson, paidRowsJson, renderChanges, renderCheckLines, paidRowsDiskJson, servedRowIds, type PaidRowsView,
} from '../modules/agent-card/screen.js'
import { APPROVE_HINT, checkSetup } from '../modules/change-guard/check.js'
import { safeName } from '../modules/report/text.js'
import { agentsApproveCommand } from './agents-approve.js'
import { loadPaidRows, readAccountView, type RowsDeps, type RowsSink } from './agents-rows.js'
import { lookBackForDisk, runLookBack, type LookBackResult, type WeekDeps } from './agents-week.js'
import type { SetupFacts } from '../modules/session-history/index.js'
import { realProgressSink, startProgress, type Progress, type ProgressSink } from './agents-progress.js'

declare const __SHIPGUARD_VERSION__: string | undefined

/** Check states where the approved setup cannot be compared or trusted: said once on the screen. */
const UNTRUSTED_LOCK: readonly string[] = ['lock-unreadable', 'lock-tampered', 'lock-older', 'lock-unknown', 'key-changed']

const WRITE_FAILURES: Readonly<Record<string, string>> = {
  EACCES: 'permission denied', EPERM: 'permission denied', EROFS: 'the folder is read-only', ENOSPC: 'no space left on the disk', EDQUOT: 'the disk quota is used up',
}

/** Writes the findings file. Returns null on success, else one plain line saying why it was not written. Never throws. */
function writeFindingsFile(projectDir: string, json: unknown): string | null {
  const why = pathEscapeReason(projectDir, FINDINGS_FILE)
  if (why !== null) return `Findings file not written: ${why}.`
  try {
    mkdirSync(join(projectDir, '.shipguard'), { recursive: true })
    // The folder must never be committed by accident: the same one-line ignore file the other commands write (never through a link).
    // Without the ignore file in place (a link or a path problem) the folder could be committed: no file is written.
    if (!ensureShipguardDirIgnored(projectDir)) return 'Findings file not written: .shipguard/.gitignore could not be set up (a link or a path problem), so the folder would not stay out of git.'
    writeFileAtomic(join(projectDir, FINDINGS_FILE), `${JSON.stringify(json, null, 2)}\n`, 0o600)
    return null
  } catch (err) {
    logger.debug(`agents: findings file not written: ${(err as Error).message}`)
    const code = (err as NodeJS.ErrnoException).code ?? ''
    return `Findings file not written: ${WRITE_FAILURES[code] ?? 'the folder could not be written'}.`
  }
}

const NO_PROJECT_LINE = 'Findings file not written: there is no project folder here (the command ran in your home folder). Run it inside a project folder.'

const MAX_EARLIER_FINDINGS = 1000
const MAX_ID_CHARS = 200

/**
 * The finding ids of the last run, from the findings file it wrote (ids only: no text from the file is shown). A missing file is
 * a first run. A file that cannot be read, is not this report's shape or is from the other plan is "unusable": no comparison.
 */
function earlierRun(reader: ReachReader, projectRoot: string, tier: 'free' | 'pro'): { lastRun: NonNullable<ReportInput['lastRun']> | null; unusable: boolean } {
  const none = { lastRun: null, unusable: false }
  if (pathEscapeReason(projectRoot, FINDINGS_FILE) !== null) return none
  const file = join(projectRoot, FINDINGS_FILE)
  const r = reader.readText(file)
  if (r.state === 'missing') return none
  const unusable = { lastRun: null, unusable: true }
  if (r.state !== 'ok') return unusable
  try {
    const rep = (JSON.parse(r.text) as { report?: { version?: unknown; tier?: unknown; findings?: unknown } }).report
    if (rep === undefined || rep === null || rep.version !== 1 || rep.tier !== tier || !Array.isArray(rep.findings) || rep.findings.length > MAX_EARLIER_FINDINGS) return unusable
    const ids = new Set<string>()
    for (const f of rep.findings as Array<{ id?: unknown; ids?: unknown }>) {
      if (typeof f !== 'object' || f === null || typeof f.id !== 'string') return unusable
      for (const id of [f.id, ...(Array.isArray(f.ids) ? f.ids : [])]) {
        if (typeof id !== 'string' || id.length === 0 || id.length > MAX_ID_CHARS) return unusable
        ids.add(id)
      }
    }
    let at = ''
    try { at = statSync(file).mtime.toISOString().slice(0, 10) } catch (err) { logger.debug(`agents: earlier findings file time not read: ${(err as Error).message}`) }
    return { lastRun: { at, findingIds: [...ids] }, unusable: false }
  } catch (err) {
    logger.debug(`agents: earlier findings file not understood: ${(err as Error).message}`)
    return unusable
  }
}

export interface AgentsOptions {
  json?: boolean
  whatItReads?: boolean
  /** Look back over the last 7 days of session files (own consent; counts and names only). */
  week?: boolean
  /** `--general`: general rules only, so no rulebook request is sent for the paid rows. */
  general?: boolean
  /** `--quiet`: no progress text and no question, even at a terminal (a stored yes still counts). */
  quiet?: boolean
}

/** What the terminal can show. Every field defaults to the real terminal; tests pass their own. */
export interface ScreenDeps {
  isTTY?: boolean
  columns?: number
  rows?: number
  color?: boolean
  unicode?: boolean
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "13 Dec", local date. */
export function whenText(d: Date): string {
  return `${d.getDate()} ${MONTHS[d.getMonth()]}`
}

/** The project folder name, with the home folder shown as "~". */
export function projectText(projectDir: string, homeDir: string): string {
  return projectDir === homeDir ? '~' : basename(projectDir) || projectDir
}

export function realScreen(): Required<ScreenDeps> {
  const locale = process.env['LC_ALL'] || process.env['LC_CTYPE'] || process.env['LANG'] || ''
  const noColor = (process.env['NO_COLOR'] ?? '') !== '' || process.env['TERM'] === 'dumb'
  return {
    isTTY: process.stdout.isTTY === true,
    columns: process.stdout.columns ?? 0,
    rows: process.stdout.rows ?? 24,
    color: !noColor && typeof process.stdout.hasColors === 'function' && process.stdout.hasColors(),
    unicode: /utf-?8/i.test(locale) || (process.platform === 'win32' && (process.env['WT_SESSION'] ?? '') !== ''),
  }
}

export interface AgentsDeps {
  /** Replaces what is read from the terminal (tests). */
  screen?: ScreenDeps
  projectDir?: string
  homeDir?: string
  /** Replaces the question (tests). Default: the stored consent, else the terminal question. */
  consent?: () => Promise<boolean>
  /** Replaces the session history question (tests). Default: the stored yes, else the terminal question. */
  historyConsent?: () => Promise<boolean>
  lockDir?: string
  print?: (text: string) => void
  now?: () => Date
  /** Replaces the file reader (tests: a counting reader). */
  reader?: ReachReader
  /** Replaces the sign-in check and the signed rows fetch (tests). */
  rows?: RowsDeps
  /** Replaces where the progress line is written (tests). Default: stderr. */
  progress?: ProgressSink
  /** Replaces the look-back's question, files and limits (tests). */
  week?: Omit<WeekDeps, 'homeDir' | 'now'>
}

/** What the agent setup run knows before the rows come in: the consent answers, the read of this machine and the approved-setup check. */
export interface AgentsPrep {
  o: AgentsOptions
  deps: AgentsDeps
  scr: Required<ScreenDeps>
  progress: Progress
  g: Gathered
  check: ReturnType<typeof checkSetup>
  now: Date
  /** The one line saying the home folder was not read (or why the question was refused); null when it was read. */
  refusal: string | null
  refusalReason: string | null
  homeFolder: Record<string, unknown>
  /** The session history question was asked this run (the look-back reuses the answer). */
  asked: { ok: boolean; reason: string } | undefined
}

/** The finished run: the report, the account, the lines that stay besides it, and the JSON body. Nothing is rendered here. */
export interface AgentsOutcome {
  report: ReturnType<typeof buildReport>
  tier: 'free' | 'pro'
  account: AccountView
  paid: PaidRowsView
  g: Gathered
  now: Date
  /** The plain lines that stay besides the report (changes since approval, a rulebook that did not load, a home folder not read ...). */
  notes: string[]
  /** One plain line saying why the findings file was not written; null when it was. */
  notWritten: string | null
  /** The findings file path shown on the screen (null when it was not written). */
  findingsFile: string | null
  json: Record<string, unknown>
  /** The same body as written to disk: no served rule text. */
  disk: Record<string, unknown>
}

/** Everything the command prints, as lines; the JSON body when `json` is set. */
export async function runAgents(o: AgentsOptions, deps: AgentsDeps = {}): Promise<{ lines: string[]; json: unknown | null; gathered: Gathered | null; outcome?: AgentsOutcome }> {
  if (o.whatItReads) {
    return o.json ? { lines: [], json: allReadJson(), gathered: null } : { lines: allReadLines(), json: null, gathered: null }
  }
  const scr: Required<ScreenDeps> = { ...realScreen(), ...deps.screen }
  // The one-line progress text: terminal only, never with --json, never when piped (see agents-progress.ts).
  const progress = startProgress(deps.progress ?? realProgressSink(), scr.isTTY && o.json !== true && o.quiet !== true)
  try {
    const prep = await prepareAgents(o, deps, scr, progress)
    const out = await finishAgents(prep, (local, rowsDeps) => loadPaidRowsAndAccount(local, rowsDeps, deps.homeDir, o.general === true))
    if (o.json) {
      // stdout stays the JSON alone; a write problem is one line on stderr and changes no exit code.
      if (out.notWritten !== null) logger.warn(out.notWritten)
      return { lines: [], json: out.json, gathered: out.g, outcome: out }
    }
    progress.done()
    const model = agentsScreenModel(out, { projectDir: deps.projectDir ?? process.cwd(), homeDir: deps.homeDir ?? homedir() })
    return { lines: renderScreen(model, { width: resolveWidth(scr.isTTY ? scr.columns : null), color: scr.color && scr.isTTY, unicode: scr.unicode }), json: null, gathered: out.g, outcome: out }
  } finally {
    progress.done()
  }
}

/** The rows request of `scan agents` on its own, and the account it tells. */
async function loadPaidRowsAndAccount(local: LocalFacts, rowsDeps: RowsDeps, homeDir: string | undefined, general: boolean): Promise<{ paid: PaidRowsView; account: AccountView }> {
  // `--general` sends no request at all: the rows are off, as for a signed-out run.
  const paid: PaidRowsView = general ? { state: 'off' } : await loadPaidRows(local, rowsDeps, homeDir)
  return { paid, account: await readAccountView(paid, rowsDeps, homeDir) }
}

/**
 * The first half of a run: the questions (home folder, session history) and the read of this machine. The questions come before
 * any progress text of the scan itself; `--json`, an agent run and CI never ask.
 */
export async function prepareAgents(o: AgentsOptions, deps: AgentsDeps, scr: Required<ScreenDeps>, progress: Progress): Promise<AgentsPrep> {
  let refusal: string | null = null
  let refusalReason: string | null = null
  progress.step('Reading agent settings...')
  // `--json` and `--quiet` are for a program or a script reading the output: they never wait for an answer.
  const noAsk = o.json === true || o.quiet === true
  const consent =
    deps.consent ??
    (async (): Promise<boolean> => {
      // The question needs the line to itself: the progress text is erased first and comes back after the answer.
      progress.done()
      // A stored yes still counts.
      const r = await agentReachConsent({ agentRun: detectAgent() !== 'none', ...(noAsk ? { isTerminal: () => false } : {}) })
      progress.step('Reading agent settings...')
      if (!r.ok) {
        // `--json` and `--quiet` never ask, even on a real terminal: say that, not "needs a person at a terminal".
        const flag = o.json === true ? '--json' : '--quiet'
        const neverAsked = noAsk && r.reason === 'NOT_A_TERMINAL' && process.stdin.isTTY === true && process.stdout.isTTY === true
        refusal = neverAsked
          ? `Home folder not read: ${flag} never asks the question. Run \`shipguard scan agents\` without ${flag} and answer it; the answer is kept for later ${flag} runs.`
          : consentRefusedLine(r.reason)
        refusalReason = neverAsked ? (o.json === true ? 'json-never-asks' : 'quiet-never-asks') : r.reason.toLowerCase().replace(/_/g, '-')
      }
      return r.ok
    })
  // The session history has its own question, asked only after the home yes. `--json` and an agent run never ask: a stored yes counts.
  // One question per run: the answer is kept for the look-back, so `--week` never asks the same thing twice.
  let asked: { ok: boolean; reason: string } | undefined
  const historyConsent =
    deps.historyConsent ??
    (async (): Promise<boolean> => {
      if (hasConsent('session-history-read')) return true
      if (hasDeclined('session-history-read') || noAsk || detectAgent() !== 'none') return false
      // The question needs the line to itself, as for the home folder.
      progress.done()
      const r = await recordConsent('session-history-read', { rememberDecline: true })
      progress.step('Reading agent settings...')
      asked = { ok: r.ok, reason: r.ok ? '' : r.reason }
      return r.ok
    })
  const g = await gatherReach({ projectDir: deps.projectDir ?? process.cwd(), homeDir: deps.homeDir ?? homedir(), consent, historyConsent, ...(deps.reader ? { reader: deps.reader } : {}) })
  const now = deps.now ? deps.now() : new Date()
  const check = checkSetup(g.setup, deps.lockDir ? { dir: deps.lockDir } : {})
  // The home folder was or was not read: said outright in the JSON too, with the reason when the question was refused.
  // Not read: said on screen and in the JSON, with what that leaves out (also when no person is there to ask).
  const notRead = ['home folder settings', 'home key files', 'doors between agents']
  const homeFolder = g.homeStatus === 'read' ? { read: true } : { read: false, reason: refusalReason ?? 'no-consent', ...(refusal ? { message: refusal } : {}), notRead }
  if (g.homeStatus !== 'read' && refusal === null) refusal = `Home folder not read: ${notRead.join(', ')} were not checked.`
  else if (refusal !== null) refusal = `${refusal} Not checked: ${notRead.join(', ')}.`
  return { o, deps, scr, progress, g, check, now, refusal, refusalReason, homeFolder, asked }
}

/**
 * The second half: the served rows (asked for by `getPaid`: its own request for `scan agents`, the scan's own reply for `scan full`),
 * the report, the findings file and the JSON body. Any failure of the rows gives no rows and one plain line.
 */
export async function finishAgents(
  prep: AgentsPrep,
  getPaid: (local: LocalFacts, rowsDeps: RowsDeps) => Promise<{ paid: PaidRowsView; account: AccountView }>,
): Promise<AgentsOutcome> {
  const { o, deps, progress, g, check, now, refusal, homeFolder, asked } = prep
  // Served rows: asked for only when signed in; any failure gives no rows and one plain line.
  const sink: RowsSink = {}
  const rowsDeps: RowsDeps = { ...deps.rows, sink: deps.rows?.sink ?? sink }
  progress.step('Checking the rules for your plan...')
  const { paid, account } = await getPaid(g.rowFacts(check.state === 'changes' ? check.report : null, check.state), rowsDeps)
  // The tier follows the plan in the signed plan data: a Pro plan gets the Pro report (when its rows did not load, every Pro area
  // says the rulebook was not loaded). Free, signed out, safe mode, or a plan that is not known gets the Free report.
  const tier = account.plan === 'pro' ? 'pro' : 'free'
  // The look-back (`--week`): its own question, its own read. Counts only on Free; Pro adds names, used versus allowed and the week before.
  let week: LookBackResult | null = null
  if (o.week) {
    progress.done()
    const servers = g.report.localFacts.servers
    // The allow rules and sub-agent files are not passed on: a result that compares against them would read "none" after reading nothing.
    const facts: SetupFacts = { serversConfigured: servers.servers.map((s) => s.name), hooksConfigured: servers.hooks.map((h) => h.name) }
    week = await runLookBack(facts, { json: o.json === true, pro: tier === 'pro' }, { homeDir: deps.homeDir ?? homedir(), now: deps.now, ...(asked !== undefined ? { asked } : {}), ...deps.week })
    progress.step('Building the report...')
  } else progress.step('Building the report...')
  // The report: rated on what this run read.
  const reportRows: ReportInput['rows'] =
    tier === 'free' ? null
      : paid.state === 'loaded' ? { open: [...paid.open], clear: [...paid.clear], skipped: [...(paid.skipped ?? [])], ignored: paid.ignored, ...(paid.overCap !== undefined && { overCap: paid.overCap }) } : 'not-loaded'
  // The last run's findings, so each finding is new or still open and the fixed ones are counted. Paid rows that did not load
  // leave nothing to compare (they would all read as fixed).
  const earlier = g.noProject || (tier === 'pro' && reportRows === 'not-loaded') ? { lastRun: null, unusable: false } : earlierRun(deps.reader ?? fsReader, g.projectRoot, tier)
  const report = buildReport({
    tier,
    ...(earlier.lastRun !== null ? { lastRun: earlier.lastRun } : {}),
    localFacts: g.report.localFacts,
    doors: g.report.doors,
    keyFiles: g.report.keyFiles,
    changes: check.state === 'changes' ? check.report : null,
    rows: reportRows,
    options: { ...(typeof __SHIPGUARD_VERSION__ !== 'undefined' ? { version: __SHIPGUARD_VERSION__ } : {}), ...(account.proAreas !== undefined ? { proAreas: account.proAreas } : {}) },
  })
  const upgrade = upgradeJson(account, report.upgrade)
  const full = {
    // The view this object is: `scan agents --json` and the findings file say so (additive; every other key is as before).
    mode: 'agents',
    agentReach: agentReachJson(g.reach), homeFolder, agentSetup: agentSetupJson(g.project), doors: doorsJson(g.doors),
    keyFiles: cleanStrings(g.facts.keyFiles), changes: changesJson(check), paidRows: paidRowsJson(paid), report: reportJson(report),
    account: accountJson(account), ...(upgrade !== null ? { upgrade } : {}), ...(week !== null ? { lookBack: week.lookBack } : {}),
    // Names of what was granted but never used are Pro only; a Free run carries the counts and the way to the details.
    usedVsGranted: tier === 'pro' ? g.usedVsGranted : freeUsedVsGranted(g.usedVsGranted),
  }
  // The file on disk holds no served rule text, whatever the status: a served check is written without its text (id, status,
  // severity and the person's own evidence stay). Checks that come from the public code stay in full.
  // It lands in the project root (the nearest git folder), where the approved-setup baseline is also kept, wherever the command ran.
  // Run from the home folder itself there is no project: nothing is written there (no `.shipguard` folder in the home folder).
  const disk = { ...full, paidRows: paidRowsDiskJson(paid), report: reportForDisk(full.report, servedRowIds(paid)), usedVsGranted: usedVsGrantedForDisk(g.usedVsGranted), ...(week !== null ? { lookBack: lookBackForDisk(week.lookBack) } : {}) }
  const notWritten = g.noProject ? NO_PROJECT_LINE : writeFindingsFile(g.projectRoot, disk)
  // The lines that stay besides the report: the changes since approval, a rulebook that did not load, a home folder that was not read.
  const notes: string[] = []
  const changed = check.state === 'changes' ? renderChanges(check.report, now) : []
  if (changed.length > 0) {
    // The top change by name (the first headline, else the first widened setting), and how many more there are.
    const named = check.state === 'changes' ? [...check.report.headlines.map((h) => h.text), ...check.report.cellChanges.map((c) => c.text)] : []
    const top = named.length > 0 ? `: ${named[0]}${named.length > 1 ? ` (${named.length - 1} more)` : ''}` : ''
    notes.push(`${changed[0]}${top}. ${APPROVE_HINT}`)
  }
  if (tier === 'pro' && paid.state === 'not-loaded') notes.push(`Paid rows were not loaded (${paid.reason}).`)
  if (refusal) notes.push(refusal)
  // One weekly line, only when weekly data exists; a refused question is said once.
  if (week?.line) notes.push(week.line)
  if (week?.note) notes.push(week.note)
  if (earlier.unusable) notes.push('No earlier run to compare: the last findings file could not be used.')
  // A project file that could not be read or understood is said once, never counted as none.
  const projectUnread = (g.report.localFacts.found ?? []).filter((r) => r.project === null).map((r) => r.kind)
  if (projectUnread.length > 0) notes.push(`The project's ${projectUnread.join(', ')} could not be read, so they are not counted.`)
  // A lock that cannot be trusted or read is said once; "no approved setup yet" and "all quiet" print nothing.
  if (UNTRUSTED_LOCK.includes(check.state)) notes.push(renderCheckLines(check, now).filter((l) => l !== APPROVE_HINT).join(' '))
  if (g.usedVsGranted.read) notes.push(historyNote(g.usedVsGranted, tier === 'pro'))
  if (notWritten !== null) notes.push(notWritten)
  return { report, tier, account, paid, g, now, notes, notWritten, findingsFile: notWritten === null ? FINDINGS_FILE : null, json: full, disk }
}

/** The pieces of the agent setup part of a screen: its card, its areas for the JSON, its findings and the header facts. */
export function agentsParts(out: AgentsOutcome): { card: CardModel; areas: AreaJson[]; found: string[]; agentNames: string[] } {
  const { g, report } = out
  const names = g.report.localFacts.agents.map((a) => a.name)
  const noSetup = g.report.localFacts.agents.length === 0 && g.report.localFacts.servers.servers.length === 0 && g.report.localFacts.servers.hooks.length === 0
  const { card, areas } = agentCard({ report, agentNames: names, noSetup })
  // What was found, by kind: a kind found nowhere is left out; a place that was not read is never counted as none.
  const found = (g.report.localFacts.found ?? []).filter((r) => r.kind !== 'key files').flatMap((r) => {
    const n = (r.project ?? 0) + (r.user ?? 0) + (r.local ?? 0)
    return n > 0 ? [`${n} ${n === 1 ? r.kind.replace(/s$/, '') : r.kind}`] : []
  })
  return { card, areas, found, agentNames: names }
}

/** The whole `scan agents` screen as a model. */
export function agentsScreenModel(out: AgentsOutcome, ctx: { projectDir: string; homeDir: string }): ScreenModel {
  const { card, found } = agentsParts(out)
  const agentFindings = out.report.findings
  const top = topFindings([], agentFindings, SHIPPED_LEVELS)
  const counts = countSeverities([], agentFindings)
  const account = out.account
  const plan = planWords(account)
  // A file that could not be read is named, never counted as clean: the checks it feeds did not run. (Not read home folder and the unloaded rulebook have their own words.)
  const reasons = [...new Set(out.report.dimensions.flatMap((d) => d.notChecked.map((n) => safeName(n.file !== undefined ? `${n.reason} ${n.file}` : n.reason, 80))))]
    .filter((r) => r !== 'rulebook not loaded' && r !== 'home folder not read')
  const notChecked = reasons.length > 0 ? [`Not checked: ${reasons.slice(0, 4).join('; ')}${reasons.length > 4 ? `; +${reasons.length - 4} more` : ''}`] : []
  return {
    view: 'agents', plan, project: projectText(ctx.projectDir, ctx.homeDir), found, when: whenText(out.now), cards: [card],
    findings: { shown: top.slice(0, 5), total: top.length, pointer: out.findingsFile !== null ? `all in ${out.findingsFile}` : null },
    extras: [...notChecked, ...(notVerifiedNote(account) !== null ? [notVerifiedNote(account)!] : []), ...out.notes],
    summary: buildSummary({ view: 'agents', counts, blocking: 0, strictWouldExit: null, degraded: false, notChecked: false }),
    last: lastLineFor(account, { runUsed: out.paid.state === 'loaded' ? 1 : null, promo: process.env['SHIPGUARD_NO_PROMO'] !== '1' && !detectCi() }),
  }
}

export function agentsCommand(deps: AgentsDeps = {}): Command {
  const cmd = new Command('agents')
    .description('Same as `shipguard scan agents`: what each coding agent can reach in this project, and what changed since you approved it (this name stays for two releases)')
    .option('--json', 'Machine-readable output')
    .option('--what-it-reads', 'List every path the check looks at, then stop')
    .option('--week', 'Also count the last 7 days of your agent session files (asks once; counts and names only)')
    .exitOverride()
    .action(async (o: AgentsOptions) => {
      try {
        // The old name stays for two releases: the hint is for a person at a terminal, never in --json or a pipe.
        if (process.stdout.isTTY === true && process.stderr.isTTY === true && !o.json) process.stderr.write('shipguard agents is now shipguard scan agents. The old name keeps working for two releases.\n')
        const out = await runAgents(o, deps)
        const print = deps.print ?? ((t: string) => process.stdout.write(`${t}\n`))
        if (out.json !== null) print(JSON.stringify(out.json, null, 2))
        else for (const l of out.lines) print(l)
        process.exitCode = 0
      } catch (err) {
        logger.error(`agents: ${(err as Error).message}`)
        process.exitCode = EXIT_CODES.RUNTIME_ERROR
      }
    })
  cmd.addCommand(agentsApproveCommand(async () => (await gatherReach({ projectDir: deps.projectDir ?? process.cwd(), homeDir: deps.homeDir ?? homedir(), consent: async () => (await agentReachConsent({ agentRun: detectAgent() !== 'none' })).ok })).setup, deps.lockDir ? { dir: deps.lockDir } : {}))
  return cmd
}
