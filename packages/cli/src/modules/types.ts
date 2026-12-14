/**
 * modules/types.ts: the ONE contract every engine module (0.14.x / 0.15.x) plugs into (Module seam).
 *
 * Rules a module keeps:
 *  - `run` is a pure function of (files, policy): same input, same output, no fs, no network, no clock.
 *  - `collect` is the ONLY place a module may read outside the scan root. It returns files under a
 *    virtual prefix (modules/virtual-path.ts). It never starts or contacts any process or server.
 *  - A module that needs a Pro switch owns ONE token `sgmod-<name>`. It turns on only when the rule
 *    `<token>.switch.on` arrives inside the verified rulebook (modules/token.ts). No version compare.
 *  - No plan logic here: what a plan may use comes from the signed plan descriptor, never from a module.
 */
import type { Command } from 'commander'
import type { FileInfo, Finding, Policy } from '@agenticcli/shared'

/** Every planned module id. `SHIPGUARD_OFF=<id>` accepts exactly these. */
export const MODULE_IDS = [
  'agent-file-keys',
  'fact-rows',
  'free-agent-checks',
  'agent-inventory',
  'agent-card',
  'packages',
  'install-guard',
  'change-guard',
  'receipts',
  'agent-report',
  'canary',
  'canary-alerts',
  'age-lookup',
  'mcp-descriptions',
  'plugin-cache',
  'chat-logs',
] as const
export type ModuleId = (typeof MODULE_IDS)[number]

/** Where a consent is asked once and stored (modules/consent.ts). */
export type ConsentScope = 'user-level-read' | 'machine-settings-read' | 'agent-reach-read' | 'session-history-read'

export interface CollectContext {
  /** The scan root (absolute). */
  root: string
  mode: 'full' | 'changed'
  /** The real files of this scan, read-only. */
  files: readonly FileInfo[]
}

/** What `facts` and `run` see of the finished scan. Findings only; no plan data. */
export interface ModuleResultView {
  findings: readonly Finding[]
  /** Module ids that ran in this scan. */
  on: readonly string[]
}

export interface ScanModule {
  id: ModuleId
  /**
   * false = a stub: the folder exists so the registry is complete, nothing runs, no token is sent.
   * The WP that builds the module replaces its stub file and sets `built: true`.
   */
  built: boolean
  /** Optional Pro switch token, `sgmod-<name>` (at most 64 chars). Sent in the rulebook request, see token.ts. */
  token?: string
  /**
   * Read inside the scan root or the change and return virtual files (`@pkg/...`, `@change/...`).
   * Must not read outside the scan root: that is `collectUserLevel`.
   */
  collect?(ctx: CollectContext): Promise<FileInfo[]> | FileInfo[]
  /**
   * Read user-level folders (`~/.claude`, ...) and return `@agent-home/...` files. The seam calls it ONLY
   * when a consent for `consent` is recorded (modules/consent.ts); otherwise it is not called and one
   * line says so. A module with `collectUserLevel` must also set `consent`.
   */
  collectUserLevel?(ctx: CollectContext): Promise<FileInfo[]> | FileInfo[]
  consent?: ConsentScope
  /** Pure checks over the real files plus the virtual ones. */
  run?(files: readonly FileInfo[], policy: Policy): Finding[]
  /** Plain lines for the human screen (one source: the same numbers as the JSON). */
  facts?(view: ModuleResultView): string[]
  /** A command this module adds (`shipguard canary init`). Registered only when the module is built and not off. */
  command?(): Command
}

/** Build the stub every planned module folder exports until its WP replaces it. */
export function stubModule(id: ModuleId): ScanModule {
  return { id, built: false }
}
