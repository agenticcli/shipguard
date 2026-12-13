/** Hand-coded fact producers: repo and CI startup code, instruction files, sub-agents (facts the table cannot express). */
import type { FactProducer } from '../inputs.js'
import { startupGit } from './startup-git.js'
import { startupInstr } from './startup-instr.js'
import { startupMisc } from './startup-misc.js'
import { startupWorkflows } from './startup-workflows.js'

export const STARTUP_PRODUCERS: readonly FactProducer[] = [startupGit, startupWorkflows, startupInstr, startupMisc]
