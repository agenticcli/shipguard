/**
 * report/free: Free checks that read the agent facts (agent-card/facts). One file per area; this file joins them.
 * The shape of one check is in fact-check.ts.
 */
import type { PlainFact } from '../../fact-rows/index.js'
import type { CodeCheck } from '../checks.js'
import type { FreeCheck } from './fact-check.js'
import { FREE_ENV } from './env.js'
import { FREE_HOOKS } from './hooks.js'
import { FREE_KEYS } from './keys.js'
import { FREE_MCP } from './mcp.js'
import { FREE_PERMISSIONS } from './permissions.js'
import { FREE_SKILLS } from './skills.js'

export { factCheck } from './fact-check.js'
export type { FactCheckSpec, FreeCheck } from './fact-check.js'

export const FREE_AGENT_CHECKS: readonly FreeCheck[] = [...FREE_PERMISSIONS, ...FREE_MCP, ...FREE_HOOKS, ...FREE_SKILLS, ...FREE_KEYS, ...FREE_ENV]

/**
 * Every Free agent-fact check, in area order. With `agents` (the ids of the agents found), a check about one agent is left
 * out when that agent is not on this machine: it is not a check this setup can have, so it never shows as "not run".
 */
export const freeAgentChecks = (facts: readonly PlainFact[], agents?: readonly string[]): CodeCheck[] =>
  FREE_AGENT_CHECKS.filter((c) => agents === undefined || c.agent === undefined || agents.includes(c.agent)).map((c) => c(facts))
