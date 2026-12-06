/**
 * modules/agent-inventory (WP-30): the agent inventory. The REGISTERED module is a stub until the 0.15.0 stop (see below). Finds the settings, skills, plugins and MCP files of the project
 * and, only after a consent recorded from a terminal, of the user-level agent folders (modules/agent-inventory/user-level.ts).
 *
 *  - Pro switch: token `sgmod-agent-inventory`. The module runs in a scan only when `sgmod-agent-inventory.switch.on` is in
 *    the verified rulebook (modules/token.ts); otherwise it is off and `modules.off` says so. `SHIPGUARD_OFF=agent-inventory` too.
 *  - `collect` (project): counts from the files the scan already read; adds no file (they are real files and already scanned).
 *  - `collectUserLevel`: called by the seam only with a consent, and it checks the consent again itself. Returns
 *    `@agent-home/<kind>/<n>` virtual files with masked text; kinds: settings-json, settings-toml, skill-md, plugin-json,
 *    mcp-json, claude-json (rebuilt `mcpServers` only), npmrc (rebuilt risky facts only). Rules for them match on these kinds.
 *  - The counts for the agent card (WP-31) come from `getInventory()`: same numbers as the command's JSON.
 *  - No `run`: findings come from Pro rules over the virtual files. No process, no network, nothing in telemetry.
 */
import { homedir } from 'node:os'
import { stubModule, type ScanModule } from '../types.js'
import { hasConsent as realHasConsent } from '../consent.js'
import { classifyRepoPaths } from './classify.js'
import { inventoryCommand } from './command.js'
import { emptyCounts, emptySkipped, type Inventory } from './inventory.js'
import { countProject, type RepoEntry } from './project.js'
import { collectUserLevelFiles } from './user-level.js'

export const TOKEN = 'sgmod-agent-inventory'

export interface AgentInventoryDeps {
  /**
   * false (the default) = the registered module is a stub: not built, no token, no command, so a release before the 0.15.0
   * stop shows nothing of it (`--help`, `modules.off` and the rulebook request are as without it). Tests build it with `true`.
   */
  built?: boolean
  home?: () => string
  hasConsent?: typeof realHasConsent
}

export function createAgentInventory(deps: AgentInventoryDeps = {}): { module: ScanModule; getInventory: () => Inventory | undefined } {
  if (!deps.built) return { module: stubModule('agent-inventory'), getInventory: () => undefined }
  const home = deps.home ?? homedir
  const consented = deps.hasConsent ?? realHasConsent
  let last: Inventory | undefined

  const blank = (): Inventory => ({ project: { ...emptyCounts(), partial: false }, userState: 'not-read', user: null, skipped: emptySkipped() })

  const mod: ScanModule = {
    id: 'agent-inventory',
    built: true,
    token: TOKEN,
    consent: 'user-level-read',
    collect(ctx) {
      const wanted = new Set(classifyRepoPaths(ctx.files.map((f) => f.relativePath)).map((i) => i.rel))
      const entries: RepoEntry[] = ctx.files.filter((f) => wanted.has(f.relativePath)).map((f) => ({ rel: f.relativePath, text: f.content }))
      const { counts, skipped } = countProject(entries)
      last = { ...blank(), project: { ...counts, partial: ctx.mode === 'changed' }, skipped }
      return []
    },
    collectUserLevel() {
      // The seam calls this only with a consent; check again so a direct call can never read outside the project without one.
      if (!consented('user-level-read')) return []
      const r = collectUserLevelFiles(home())
      const base = last ?? blank()
      const s = base.skipped
      last = {
        ...base,
        userState: 'read',
        user: { ...r.counts, npmrc: r.npmrc },
        skipped: {
          symlinks: s.symlinks + r.skipped.symlinks, tooLarge: s.tooLarge + r.skipped.tooLarge, unreadable: s.unreadable + r.skipped.unreadable,
          unparsed: s.unparsed + r.skipped.unparsed, overCap: s.overCap + r.skipped.overCap,
        },
      }
      return r.files
    },
    command: () => inventoryCommand({ home }),
  }
  return { module: mod, getInventory: () => (last ? structuredClone(last) : undefined) }
}

// The 0.15.0 stop flips this ONE line to `createAgentInventory({ built: true })` (its own PR, after the privacy text is live).
const instance = createAgentInventory()
export const module: ScanModule = instance.module
export const getInventory = instance.getInventory
