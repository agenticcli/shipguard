import { homedir } from 'node:os'
import { Command } from 'commander'
import { EXIT_CODES } from '@agenticcli/shared'
import { logger } from '../utils/logger.js'
import { detectAgent } from '../core/telemetry.js'
import { agentReachConsent, consentRefusedLine, whatItReadsJson, whatItReadsLines } from '../modules/agent-card/cred-presence.js'
import { gatherReach, type Gathered } from '../modules/agent-card/reach-input.js'
import {
  agentReachJson, agentSetupJson, changesJson, cleanStrings, doorsJson, paidRowsJson, renderAgentSetupBlock, renderCheckLines, renderDoorLines,
  renderPaidRows, renderReachScreen, renderRows, renderServerLines, wrap,
} from '../modules/agent-card/screen.js'
import { checkSetup } from '../modules/change-guard/check.js'
import { agentsApproveCommand } from './agents-approve.js'
import { loadPaidRows, type RowsDeps } from './agents-rows.js'

export interface AgentsOptions {
  json?: boolean
  whatItReads?: boolean
}

export interface AgentsDeps {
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
  const paid = await loadPaidRows(g.rowFacts(check.state === 'changes' ? check.report : null), deps.rows, deps.homeDir)
  if (o.json) {
    return {
      lines: [],
      json: {
        agentReach: agentReachJson(g.reach), homeFolder, agentSetup: agentSetupJson(g.project), doors: doorsJson(g.doors),
        keyFiles: cleanStrings(g.facts.keyFiles), changes: changesJson(check), paidRows: paidRowsJson(paid),
      },
      gathered: g,
    }
  }
  const servers = Object.values(g.adds.servers).flat()
  const lines = [...renderReachScreen(g.reach, { ...g.facts, lines: renderServerLines(servers) })]
  const rows = renderRows(g.reach)
  if (rows.length > 0) lines.push('', ...rows)
  const paidLines = renderPaidRows(paid)
  if (paidLines.length > 0) lines.push('', ...paidLines)
  if (refusal) lines.push('', ...wrap(refusal))
  lines.push('', ...renderAgentSetupBlock(g.project))
  const doorLines = renderDoorLines(g.doors)
  if (doorLines.length > 0) lines.push(...doorLines)
  lines.push('', ...renderCheckLines(check, now))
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
