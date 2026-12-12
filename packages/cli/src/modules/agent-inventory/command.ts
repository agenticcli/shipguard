/**
 * agent-inventory/command.ts: `shipguard agent-inventory [--json]`: counts of the agent settings, skills, plugins and MCP
 * servers in this project and, after a consent, on this machine. This is the place where the consent is asked: once, from a
 * terminal, by an answer. There is no `--yes`, no environment variable and no file you can write to answer for the person
 * (modules/consent.ts). The output has counts only: no path, no item name, no value from any file.
 */
import { Command } from 'commander'
import { EXIT_CODES } from '@agenticcli/shared'
import { logger } from '../../utils/logger.js'
import { askBlockers } from '../../core/run-context.js'
import { hasConsent, recordConsent, type ConsentDeps } from '../consent.js'
import { inventoryLines, emptySkipped, type Inventory } from './inventory.js'
import { countProject, walkProject } from './project.js'
import { collectUserLevelFiles } from './user-level.js'

export interface RunDeps {
  cwd: string
  home: string
  consent?: Pick<ConsentDeps, 'dir' | 'isTerminal' | 'ask'>
  /** A coding agent runs the command: it is never asked and never records a consent. */
  agent?: boolean
  /** Safe mode is on: it is never asked and records nothing. */
  safeMode?: boolean
}

const NOT_FOR_AGENT = 'A person has to run `shipguard agent-inventory` themselves in their own terminal to allow this. It is not asked while a coding agent runs it, so nothing outside this project was read.'
const NOT_IN_SAFE_MODE = 'The question is not asked in safe mode. A person has to run `shipguard agent-inventory` themselves in their own terminal, without safe mode, to allow this. Nothing outside this project was read.'

export interface RunResult {
  inventory: Inventory
  consent: 'already' | 'recorded' | 'none'
  /** Stderr lines about the consent (why nothing was read). */
  notes: string[]
}

export async function runInventory(deps: RunDeps): Promise<RunResult> {
  const notes: string[] = []
  let consent: RunResult['consent'] = 'none'
  if (hasConsent('user-level-read', deps.consent)) consent = 'already'
  else if (deps.agent || deps.safeMode) notes.push(deps.agent ? NOT_FOR_AGENT : NOT_IN_SAFE_MODE)
  else {
    const r = await recordConsent('user-level-read', deps.consent)
    if (r.ok) consent = 'recorded'
    else if (r.reason === 'NOT_A_TERMINAL') notes.push('Consent can only be given from a terminal, by answering the question. Nothing outside this project was read.')
    else if (r.reason === 'DECLINED') notes.push('No consent recorded. Nothing outside this project was read.')
    else if (r.reason === 'TIMED_OUT') notes.push('No answer in time, so no consent was recorded. Nothing outside this project was read.')
    else notes.push('The consent could not be saved. Nothing outside this project was read.')
  }
  const { counts, skipped } = countProject(await walkProject(deps.cwd))
  const inventory: Inventory = { project: { ...counts, partial: false }, userState: 'not-read', user: null, skipped }
  if (consent !== 'none') {
    const u = collectUserLevelFiles(deps.home)
    inventory.userState = 'read'
    inventory.user = { ...u.counts, npmrc: u.npmrc }
    for (const k of Object.keys(emptySkipped()) as Array<keyof typeof skipped>) inventory.skipped[k] += u.skipped[k]
  }
  return { inventory, consent, notes }
}

export function inventoryCommand(opts: { home: () => string }): Command {
  return new Command('agent-inventory')
    .description('Count the agent settings, skills and MCP servers in this project (and on this machine, after one yes)')
    .option('--json', 'Machine-readable output')
    .action(async (o: { json?: boolean }) => {
      try {
        const r = await runInventory({ cwd: process.cwd(), home: opts.home(), ...askBlockers() })
        for (const n of r.notes) logger.info(n)
        if (o.json) console.log(JSON.stringify({ version: 1, consent: r.consent, inventory: r.inventory }, null, 2))
        else for (const line of inventoryLines(r.inventory)) console.log(line)
      } catch (err) {
        logger.error(`agent-inventory failed: ${err instanceof Error ? err.message : String(err)}`)
        process.exitCode = EXIT_CODES.RUNTIME_ERROR
      }
    })
}
