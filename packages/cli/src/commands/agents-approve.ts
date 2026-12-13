import { Command, Option } from 'commander'
import { EXIT_CODES } from '@agenticcli/shared'
import { detectCi, CLI_VERSION } from '../core/telemetry.js'
import { getConfigDir } from '../core/telemetry-config.js'
import { logger } from '../utils/logger.js'
import { askOnTerminal } from '../modules/consent.js'
import { APPROVE_HINT, checkSetup, lockRewriteLine } from '../modules/change-guard/check.js'
import { renderCheckLines } from '../modules/agent-card/screen.js'
import { approveSetup, lockPath } from '../modules/change-guard/lock.js'
import { printable } from '../modules/change-guard/printable.js'
import type { SetupFacts } from '../modules/change-guard/types.js'

/** How long the question waits: the person is reading a change list. */
const APPROVE_TIMEOUT_MS = 10 * 60 * 1000

export interface ApproveDeps {
  isTerminal?: () => boolean
  /** Asks the yes/no question; null = no answer in time. Replaced in tests. */
  ask?: (question: string) => Promise<boolean | null>
  dir?: string
  now?: () => number
  env?: NodeJS.ProcessEnv
  print?: (line: string) => void
}

export interface ApproveOptions {
  json?: boolean
  yes?: boolean
}

export interface ApproveOutcome {
  approved: boolean
  exitCode: number
  reason?: 'not-a-terminal' | 'yes-flag' | 'env-answer' | 'declined' | 'timed-out' | 'write-failed'
  lines: string[]
}

const defaultIsTerminal = (): boolean => Boolean(process.stdin.isTTY) && Boolean(process.stdout.isTTY) && !detectCi()

/** An environment variable can never answer for the person: CI markers and any SHIPGUARD_* yes/approve/assume switch refuse. */
const ANSWER_VARS = /^SHIPGUARD_.*(YES|APPROVE|ASSUME)/i
const envAnswers = (env: NodeJS.ProcessEnv): boolean =>
  detectCi(env) || Object.keys(env).some((k) => ANSWER_VARS.test(k) && env[k] !== undefined)

const REFUSALS = {
  'not-a-terminal': 'agents approve needs a person at a terminal: it was not run, and nothing was written',
  'yes-flag': 'agents approve cannot be answered with --yes: run it in a terminal and answer the question',
  'env-answer': 'agents approve cannot be answered with an environment variable or from CI: run it in a terminal',
} as const

function summary(facts: SetupFacts): string {
  // Agent ids come from settings files: shown as visible escapes and bounded, like every other name.
  const names = facts.agents.map((a) => printable(a.id, 60))
  const items = facts.agents.reduce(
    (n, a) => n + a.allowRules.length + a.servers.length + a.hooks.length + a.plugins.length + a.skills.length + a.instructionFiles.length,
    0,
  )
  return `approving ${items} items across ${names.length === 0 ? 'no agents' : names.join(', ')}`
}

/** The whole approve flow. Everything outside the process is a dependency, so tests drive it directly. */
export async function runApprove(
  collect: () => SetupFacts | Promise<SetupFacts>,
  opts: ApproveOptions = {},
  deps: ApproveDeps = {},
): Promise<ApproveOutcome> {
  const lines: string[] = []
  const print = (l: string): void => {
    const shown = printable(l, 400)
    lines.push(shown)
    // With --json the review goes to stderr so stdout stays one JSON body; the question still follows the review.
    if (opts.json) process.stderr.write(`${shown}\n`)
    else (deps.print ?? ((x: string) => void process.stdout.write(`${x}\n`)))(shown)
  }
  const refuse = (reason: keyof typeof REFUSALS): ApproveOutcome => {
    print(REFUSALS[reason])
    return { approved: false, exitCode: EXIT_CODES.CONFIG_ERROR, reason, lines }
  }
  // Refusals come first, before anything is read or written.
  if (opts.yes === true) return refuse('yes-flag')
  if (envAnswers(deps.env ?? process.env)) return refuse('env-answer')
  if (!(deps.isTerminal ?? defaultIsTerminal)()) return refuse('not-a-terminal')

  const dir = deps.dir ?? getConfigDir()
  const nowMs = (deps.now ?? Date.now)()
  const facts = await collect()
  const current = checkSetup(facts, { dir })
  if (current.state === 'changes' || current.state === 'quiet') {
    for (const l of renderCheckLines(current, new Date(nowMs))) if (l !== APPROVE_HINT) print(l)
  } else if (current.state === 'lock-missing' || current.state === 'project-not-approved') {
    print(summary(facts))
  } else {
    print(`the old approved setup cannot be trusted (${current.why}); this approval replaces it`)
    print(summary(facts))
  }
  const rewrite = lockRewriteLine(facts, dir)
  if (rewrite !== null) print(`note: ${rewrite}`)

  const ask = deps.ask ?? ((q: string) => askOnTerminal(q, APPROVE_TIMEOUT_MS))
  const answer = await ask('Approve this setup as it is now? [y/N] ')
  if (answer === null) {
    print('no answer in time: nothing was approved')
    return { approved: false, exitCode: EXIT_CODES.CONFIG_ERROR, reason: 'timed-out', lines }
  }
  if (!answer) {
    print('not approved: the lock is unchanged')
    return { approved: false, exitCode: EXIT_CODES.SAFE, reason: 'declined', lines }
  }
  const written = approveSetup(facts, new Date(nowMs).toISOString(), CLI_VERSION, dir)
  if (!written.ok) {
    print(written.reason)
    return { approved: false, exitCode: EXIT_CODES.RUNTIME_ERROR, reason: 'write-failed', lines }
  }
  print(`approved: ${written.path}`)
  return { approved: true, exitCode: EXIT_CODES.SAFE, lines }
}

/**
 * `shipguard agents approve`: records the current setup as approved. Terminal only. The `agents` command passes the provider
 * of the facts and adds this command with `addCommand`.
 */
export function agentsApproveCommand(collect: () => SetupFacts | Promise<SetupFacts>, deps: ApproveDeps = {}): Command {
  return new Command('approve')
    .description('Record the current agent setup as approved (terminal only; later changes are shown against it)')
    .option('--json', 'Machine-readable output')
    .addOption(new Option('-y, --yes', 'Never accepted: approval needs a person at a terminal').hideHelp())
    .exitOverride()
    .action(async (o: ApproveOptions) => {
      const out = await runApprove(collect, o, deps)
      if (o.json) {
        const body = {
          version: 1,
          approved: out.approved,
          ...(out.reason ? { reason: out.reason } : {}),
          ...(out.approved ? { lock: lockPath(deps.dir) } : {}),
          lines: out.lines,
        }
        process.stdout.write(JSON.stringify(body, null, 2) + '\n')
      }
      if (!out.approved) logger.debug(`agents approve: not approved (${out.reason ?? 'failed'})`)
      process.exitCode = out.exitCode
    })
}
