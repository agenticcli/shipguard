/**
 * modules/free-agent-checks: the Free agent-setup facts. Reads the agent files the scan already read (nothing else, no
 * user-level folder, no process, no network) and keeps the counts plus the Free-tier facts: today one, an MCP server that
 * runs an npx or uvx package with no pinned version. The Pro inventory (modules/agent-inventory) shows the rest.
 *
 * No token: it is on whenever it is built and not switched off (`SHIPGUARD_OFF=free-agent-checks`). A fact is reported, it
 * never stops a scan.
 */
import { stubModule, type ScanModule } from '../types.js'
import type { Fact } from '../agent-inventory/facts.js'
import { readProject, type ProjectRead } from '../agent-inventory/read-project.js'
import { buildSetup, type AgentSetup } from '../agent-inventory/setup.js'

export interface FreeAgentChecksHandle {
  module: ScanModule
  /** The counts and Free facts of the scan that just ran; undefined when the module did not run. */
  getSetup: () => AgentSetup | undefined
}

export function createFreeAgentChecks(deps: { built?: boolean } = {}): FreeAgentChecksHandle {
  if (!deps.built) return { module: stubModule('free-agent-checks'), getSetup: () => undefined }
  let last: ProjectRead | undefined
  const mod: ScanModule = {
    id: 'free-agent-checks',
    built: true,
    collect(ctx) {
      last = readProject(ctx)
      return []
    },
  }
  return {
    module: mod,
    getSetup: () => {
      if (!last) return undefined
      const free: Fact[] = last.facts.filter((f) => f.tier === 'free')
      const setup = buildSetup(structuredClone(last.inventory), [], [], [], free)
      // Free reads nothing outside the project: the user-level line and the Pro server list are not part of it. The counts line
      // is Pro's list (the Free screen says "agent setup not checked here" and counts the files instead), so Free shows the Free facts only.
      return { ...setup, lines: setup.lines.filter((l) => !l.startsWith('Agent setup on this machine') && !l.startsWith('Agent setup in this project')) }
    },
  }
}

// Built: on whenever it is not switched off.
const instance = createFreeAgentChecks({ built: true })
export const module: ScanModule = instance.module
export const getSetup = instance.getSetup
