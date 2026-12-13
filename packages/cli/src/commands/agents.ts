import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { Command } from 'commander'
import { EXIT_CODES } from '@agenticcli/shared'
import { logger } from '../utils/logger.js'
import { pathEscapeReason, writeFileAtomic } from '../utils/paths.js'
import {
  accountJson, buildReport, MEDIUM_COLUMNS, renderReport, renderSquares, reportForDisk, reportJson, upgradeJson, type AccountView, type Found, type ReportInput,
} from '../modules/report/index.js'
import { detectAgent } from '../core/telemetry.js'
import { agentReachConsent, consentRefusedLine, whatItReadsJson, whatItReadsLines } from '../modules/agent-card/cred-presence.js'
import { gatherReach, type Gathered } from '../modules/agent-card/reach-input.js'
import {
  agentReachJson, agentSetupJson, changesJson, cleanStrings, doorsJson, paidRowsJson, renderAgentSetupBlock, renderCheckLines, renderDoorLines,
  paidRowsDiskJson, renderPaidRows, renderReachScreen, renderRows, SCREEN_WIDTH, servedRowIds, wrap,
} from '../modules/agent-card/screen.js'
import { checkSetup } from '../modules/change-guard/check.js'
import { agentsApproveCommand } from './agents-approve.js'
import { loadPaidRows, readAccountView, type RowsDeps, type RowsSink } from './agents-rows.js'

declare const __SHIPGUARD_VERSION__: string | undefined

/** The findings file: the same JSON `--json` prints, written in the project on every run (replaced each time). */
export const FINDINGS_FILE = '.shipguard/agents-report.json'

const WRITE_FAILURES: Readonly<Record<string, string>> = {
  EACCES: 'permission denied', EPERM: 'permission denied', EROFS: 'the folder is read-only', ENOSPC: 'no space left on the disk', EDQUOT: 'the disk quota is used up',
}

/** Writes the findings file. Returns null on success, else one plain line saying why it was not written. Never throws. */
function writeFindingsFile(projectDir: string, json: unknown): string | null {
  const why = pathEscapeReason(projectDir, FINDINGS_FILE)
  if (why !== null) return `Findings file not written: ${why}.`
  try {
    const dir = join(projectDir, '.shipguard')
    mkdirSync(dir, { recursive: true })
    // The folder must never be committed by accident: the same one-line ignore file the other commands write.
    if (!existsSync(join(dir, '.gitignore'))) writeFileSync(join(dir, '.gitignore'), '*\n', 'utf-8')
    writeFileAtomic(join(projectDir, FINDINGS_FILE), `${JSON.stringify(json, null, 2)}\n`)
    return null
  } catch (err) {
    logger.debug(`agents: findings file not written: ${(err as Error).message}`)
    const code = (err as NodeJS.ErrnoException).code ?? ''
    return `Findings file not written: ${WRITE_FAILURES[code] ?? 'the folder could not be written'}.`
  }
}

export interface AgentsOptions {
  json?: boolean
  whatItReads?: boolean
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

/** "13 Dec 09:12", local time. */
function whenText(d: Date): string {
  const two = (n: number): string => String(n).padStart(2, '0')
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${two(d.getHours())}:${two(d.getMinutes())}`
}

/** The project folder with the home folder shown as "~". */
function projectText(projectDir: string, homeDir: string): string {
  return projectDir === homeDir ? '~' : projectDir.startsWith(`${homeDir}/`) ? `~${projectDir.slice(homeDir.length)}` : projectDir
}

function realScreen(): Required<ScreenDeps> {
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
  lockDir?: string
  print?: (text: string) => void
  now?: () => Date
  /** Replaces the sign-in check and the signed rows fetch (tests). */
  rows?: RowsDeps
}

/** The counts the command already has. A count that is not read today is left out (skills and sub-agent files), never shown as 0. */
function foundCounts(g: Gathered): Found {
  const s = g.report.localFacts.servers
  const p = g.project.plugins
  return {
    ...(s.read ? { servers: s.servers.length, hooks: s.hooks.length } : {}),
    ...(p.state === 'enabled' ? { plugins: p.count } : p.state === 'none' ? { plugins: 0 } : {}),
    ...(g.facts.keyFiles ? { keyFiles: g.facts.keyFiles.names.length } : {}),
  }
}

/** Everything the command prints, as lines; the JSON body when `json` is set. */
export async function runAgents(o: AgentsOptions, deps: AgentsDeps = {}): Promise<{ lines: string[]; json: unknown | null; gathered: Gathered | null }> {
  if (o.whatItReads) {
    return o.json ? { lines: [], json: whatItReadsJson(), gathered: null } : { lines: whatItReadsLines(), json: null, gathered: null }
  }
  let refusal: string | null = null
  let refusalReason: string | null = null
  const consent =
    deps.consent ??
    (async (): Promise<boolean> => {
      const r = await agentReachConsent({ agentRun: detectAgent() !== 'none' })
      if (!r.ok) {
        refusal = consentRefusedLine(r.reason)
        refusalReason = r.reason.toLowerCase().replace(/_/g, '-')
      }
      return r.ok
    })
  const g = await gatherReach({ projectDir: deps.projectDir ?? process.cwd(), homeDir: deps.homeDir ?? homedir(), consent })
  const now = deps.now ? deps.now() : new Date()
  const check = checkSetup(g.setup, deps.lockDir ? { dir: deps.lockDir } : {})
  // The home folder was or was not read: said outright in the JSON too, with the reason when the question was refused.
  // Not read: said on screen and in the JSON, with what that leaves out (also when no person is there to ask).
  const notRead = ['home folder settings', 'home key files', 'doors between agents']
  const homeFolder = g.homeStatus === 'read' ? { read: true } : { read: false, reason: refusalReason ?? 'no-consent', ...(refusal ? { message: refusal } : {}), notRead }
  if (g.homeStatus !== 'read' && refusal === null) refusal = `Home folder not read: ${notRead.join(', ')} were not checked.`
  else if (refusal !== null) refusal = `${refusal} Not checked: ${notRead.join(', ')}.`
  // Served rows: asked for only when signed in; any failure gives no rows and one plain line.
  const sink: RowsSink = {}
  const rowsDeps: RowsDeps = { ...deps.rows, sink: deps.rows?.sink ?? sink }
  const paid = await loadPaidRows(g.rowFacts(check.state === 'changes' ? check.report : null), rowsDeps, deps.homeDir)
  const account = await readAccountView(paid, rowsDeps, deps.homeDir)
  // The report: rated on what this run read. Signed in is Pro: when the rows did not load (offline, not verified, no rulebook)
  // the report is still Pro and every Pro area says the rulebook was not loaded. Signed out, or safe mode, is Free.
  const reportRows: ReportInput['rows'] =
    paid.state === 'loaded' ? { open: [...paid.open], clear: [...paid.clear], skipped: [...(paid.skipped ?? [])], ignored: paid.ignored } : paid.state === 'not-loaded' ? 'not-loaded' : null
  const report = buildReport({
    tier: paid.state === 'off' ? 'free' : 'pro',
    localFacts: g.report.localFacts,
    doors: g.report.doors,
    keyFiles: g.report.keyFiles,
    changes: check.state === 'changes' ? check.report : null,
    rows: reportRows,
    options: typeof __SHIPGUARD_VERSION__ !== 'undefined' ? { version: __SHIPGUARD_VERSION__ } : {},
  })
  const upgrade = upgradeJson(account, report.upgrade)
  const full = {
    agentReach: agentReachJson(g.reach), homeFolder, agentSetup: agentSetupJson(g.project), doors: doorsJson(g.doors),
    keyFiles: cleanStrings(g.facts.keyFiles), changes: changesJson(check), paidRows: paidRowsJson(paid), report: reportJson(report),
    account: accountJson(account), ...(upgrade !== null ? { upgrade } : {}),
  }
  // The file on disk holds no paid rule text except the open findings (the person's own agent needs them to fix the setup).
  const notWritten = writeFindingsFile(deps.projectDir ?? process.cwd(), { ...full, paidRows: paidRowsDiskJson(paid), report: reportForDisk(full.report, servedRowIds(paid)) })
  if (o.json) {
    // stdout stays the JSON alone; a write problem is one line on stderr and changes no exit code.
    if (notWritten !== null) logger.warn(notWritten)
    return { lines: [], json: full, gathered: g }
  }
  // The report block below lists the typed-in tokens as findings, so the one-line token notes are not printed twice.
  // The served rows keep their own block: it carries the vendor quote, the doc link and the clear rows, which the report does not print.
  const lines = [...renderReachScreen(g.reach, g.facts)]
  const rows = renderRows(g.reach)
  if (rows.length > 0) lines.push('', ...rows)
  const paidLines = renderPaidRows(paid)
  if (paidLines.length > 0) lines.push('', ...paidLines)
  if (refusal) lines.push('', ...wrap(refusal))
  lines.push('', ...renderAgentSetupBlock(g.project))
  const doorLines = renderDoorLines(g.doors)
  if (doorLines.length > 0) lines.push(...doorLines)
  lines.push('', ...renderCheckLines(check, now))
  const scr: Required<ScreenDeps> = { ...realScreen(), ...deps.screen }
  if (scr.isTTY && scr.columns >= MEDIUM_COLUMNS) {
    // A terminal wide enough: the Squares screen. It carries the findings file line, unless the file was not written.
    const found = foundCounts(g)
    const header = { agents: g.report.localFacts.agents.map((a) => a.name), project: projectText(deps.projectDir ?? process.cwd(), deps.homeDir ?? homedir()), when: whenText(now) }
    lines.push('', ...renderSquares(report, {
      columns: scr.columns, rows: scr.rows, color: scr.color, unicode: scr.unicode, tier: report.tier, found, header, account,
      findingsFile: notWritten === null ? FINDINGS_FILE : null,
    }))
    if (notWritten !== null) lines.push('', ...wrap(notWritten, SCREEN_WIDTH, 0, 2))
    return { lines, json: null, gathered: g }
  }
  lines.push('', ...renderReport(report, { columns: SCREEN_WIDTH, ...(scr.isTTY ? { account } : {}) }), '', ...wrap(notWritten ?? `Findings for your coding agent: ${FINDINGS_FILE}`, SCREEN_WIDTH, 0, 2))
  return { lines, json: null, gathered: g }
}

export function agentsCommand(deps: AgentsDeps = {}): Command {
  const cmd = new Command('agents')
    .description('Show what each coding agent can reach in this project, and what changed since you approved it')
    .option('--json', 'Machine-readable output')
    .option('--what-it-reads', 'List every path the check looks at, then stop')
    .exitOverride()
    .action(async (o: AgentsOptions) => {
      try {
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
