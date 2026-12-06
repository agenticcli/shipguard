/**
 * modules/index.ts: the module registry and the seam every scan goes through (WP-01, then frozen).
 *
 * One flow per scan (one call site each in commands/scan.ts, core/scanner.ts, core/outcome.ts,
 * core/render.ts, commands/gate.ts and cli.ts):
 *   planModules()        read SHIPGUARD_OFF, pick the built modules that are not off
 *   requestFrameworks()  add the module tokens to the frameworks list the rulebook request sends
 *   settleModules()      turn a module on only when its switch rule is in the VERIFIED rulebook
 *   active.collect/run/facts/report   the scanner, the JSON and the screen read the result
 *
 * With every module a stub (nothing built) the seam does nothing: no token is sent, no file is added,
 * no key appears in the JSON. `SHIPGUARD_OFF` is never silent: one stderr line and `modules.off`.
 */
import type { Command } from 'commander'
import type { FileInfo, Finding, ModuleOff, ModulesReport, Policy } from '@agenticcli/shared'
import { logger } from '../utils/logger.js'
import { hasConsent } from './consent.js'
import { MODULE_IDS, type CollectContext, type ModuleId, type ModuleResultView, type ScanModule } from './types.js'
import { switchIsOn, tokenProblem, withTokens } from './token.js'
import { acceptVirtualFiles, newVirtualBudget } from './virtual-path.js'
import { module as agentFileKeys } from './agent-file-keys/index.js'
import { module as factRows } from './fact-rows/index.js'
import { module as freeAgentChecks } from './free-agent-checks/index.js'
import { module as agentInventory } from './agent-inventory/index.js'
import { module as agentCard } from './agent-card/index.js'
import { module as packages } from './packages/index.js'
import { module as installGuard } from './install-guard/index.js'
import { module as changeGuard } from './change-guard/index.js'
import { module as receipts } from './receipts/index.js'
import { module as agentReport } from './agent-report/index.js'
import { module as canary } from './canary/index.js'
import { module as canaryAlerts } from './canary-alerts/index.js'
import { module as ageLookup } from './age-lookup/index.js'
import { module as mcpDescriptions } from './mcp-descriptions/index.js'
import { module as pluginCache } from './plugin-cache/index.js'
import { module as chatLogs } from './chat-logs/index.js'

export { MODULE_IDS } from './types.js'
export type { ScanModule, ModuleId, CollectContext, ModuleResultView } from './types.js'
export { isModuleRuleId, withoutModuleRules } from './token.js'

export const REGISTRY: readonly ScanModule[] = [
  agentFileKeys, factRows, freeAgentChecks, agentInventory, agentCard, packages, installGuard, changeGuard,
  receipts, agentReport, canary, canaryAlerts, ageLookup, mcpDescriptions, pluginCache, chatLogs,
]

export interface ModulePlan {
  /** Modules named in SHIPGUARD_OFF (known ids only), in registry order. */
  off: ModuleOff[]
  /** Names in SHIPGUARD_OFF that are no module (ignored, but said out loud). */
  unknown: string[]
  /** Built modules that are not switched off. */
  candidates: ScanModule[]
  /** Tokens the rulebook request could not carry (bad form or more than 20 frameworks). */
  rejectedTokens: string[]
}

/** `SHIPGUARD_OFF=a,b`: ids split on commas, trimmed, lower-cased. */
export function parseShipguardOff(raw: string | undefined): { ids: string[]; unknown: string[] } {
  const names = (raw ?? '').split(',').map((s) => s.trim().toLowerCase()).filter((s) => s.length > 0)
  const known = new Set<string>(MODULE_IDS)
  const ids = [...new Set(names.filter((n) => known.has(n)))]
  const unknown = [...new Set(names.filter((n) => !known.has(n)))].map((n) => n.replace(/[^a-z0-9._-]/g, '?').slice(0, 40))
  return { ids, unknown }
}

export function planModules(opts: { env?: NodeJS.ProcessEnv; registry?: readonly ScanModule[] } = {}): ModulePlan {
  const registry = opts.registry ?? REGISTRY
  const { ids, unknown } = parseShipguardOff((opts.env ?? process.env).SHIPGUARD_OFF)
  const offIds = new Set(ids)
  return {
    off: registry.filter((m) => offIds.has(m.id)).map((m) => ({ id: m.id, reason: 'SHIPGUARD_OFF' as const })),
    unknown,
    candidates: registry.filter((m) => m.built && !offIds.has(m.id)),
    rejectedTokens: [],
  }
}

/** The stderr lines for a run with modules off. Empty when nothing is switched off (no noise). */
export function offLines(plan: ModulePlan): string[] {
  const lines: string[] = []
  if (plan.off.length > 0) {
    lines.push(`ShipGuard: modules switched off by SHIPGUARD_OFF: ${plan.off.map((o) => o.id).join(', ')}. This result does not include their checks.`)
  }
  for (const u of plan.unknown) {
    lines.push(`ShipGuard: SHIPGUARD_OFF names "${u}", which is not a module, so it was ignored. Modules: ${MODULE_IDS.join(', ')}.`)
  }
  return lines
}

/** The detected framework names plus the tokens of the modules that are built in and not off. */
export function requestFrameworks(plan: ModulePlan, frameworks: string[]): string[] {
  const tokens = plan.candidates.flatMap((m) => (m.token ? [m.token] : []))
  const sent = withTokens(frameworks, tokens)
  plan.rejectedTokens = sent.rejected
  return sent.frameworks
}

export interface ActiveModules {
  readonly on: readonly ScanModule[]
  /** Stderr lines for the user (a skipped user-level read). */
  readonly notices: readonly string[]
  /** Virtual files from the modules' collectors (repo-level always; user-level only with consent). */
  collect(ctx: CollectContext): Promise<FileInfo[]>
  /** Findings of the modules' pure checks over the real plus virtual files. */
  run(files: readonly FileInfo[], policy: Policy): Finding[]
  /** Lines for the human screen. */
  facts(view: Omit<ModuleResultView, 'on'>): string[]
  /** The `modules` key for the JSON, or undefined when there is nothing to say. */
  report(): ModulesReport | undefined
}

/**
 * A module with a token is ON only when its switch rule is among the VERIFIED rules of this scan
 * (`verifiedRules` undefined = no verified bundle). A module without a token is on when built and not off.
 * An off module is never an error and never degrades the scan.
 */
export function settleModules(
  plan: ModulePlan,
  verifiedRules: ReadonlyArray<{ id: string }> | undefined,
  deps: { hasConsent?: typeof hasConsent } = {},
): ActiveModules {
  const consented = deps.hasConsent ?? hasConsent
  const off: ModuleOff[] = [...plan.off]
  const on: ScanModule[] = []
  for (const m of plan.candidates) {
    if (m.token && (tokenProblem(m.token) !== null || plan.rejectedTokens.includes(m.token))) off.push({ id: m.id, reason: 'TOKEN_REJECTED' })
    else if (m.token && !switchIsOn(m.token, verifiedRules)) off.push({ id: m.id, reason: 'NO_SWITCH_RULE' })
    else on.push(m)
  }
  const noConsent: string[] = []
  const failed = new Set<string>()
  const notices: string[] = []
  const budget = newVirtualBudget()

  const guard = <T>(m: ScanModule, what: string, fallback: T, fn: () => T): T => {
    try {
      return fn()
    } catch (err) {
      failed.add(m.id)
      logger.warn(`[shipguard] module ${m.id} ${what} failed and was skipped: ${err instanceof Error ? err.message : String(err)}`)
      return fallback
    }
  }

  return {
    on,
    notices,
    async collect(ctx) {
      const out: FileInfo[] = []
      for (const m of on) {
        const readers: Array<() => Promise<FileInfo[]> | FileInfo[]> = []
        if (m.collect) readers.push(() => m.collect!(ctx))
        if (m.collectUserLevel) {
          if (m.consent && consented(m.consent)) readers.push(() => m.collectUserLevel!(ctx))
          else {
            noConsent.push(m.id)
            notices.push(`ShipGuard: ${m.id} did not read your user-level folders: no consent is recorded. Nothing outside this project was read.`)
          }
        }
        for (const read of readers) {
          try {
            out.push(...acceptVirtualFiles(m.id, await read(), budget))
          } catch (err) {
            failed.add(m.id)
            logger.warn(`[shipguard] module ${m.id} collect failed and was skipped: ${err instanceof Error ? err.message : String(err)}`)
          }
        }
      }
      return out
    },
    run(files, policy) {
      return on.flatMap((m) => (m.run ? guard(m, 'run', [] as Finding[], () => m.run!(files, policy)) : []))
    },
    facts(view) {
      const ran = on.filter((m) => !failed.has(m.id)).map((m) => m.id)
      return on.flatMap((m) => (m.facts ? guard(m, 'facts', [] as string[], () => m.facts!({ ...view, on: ran })) : []))
    },
    report() {
      const offAll = [...off, ...[...failed].map((id) => ({ id, reason: 'ERROR' as const }))]
      const onIds = on.filter((m) => !failed.has(m.id)).map((m) => m.id)
      // Nothing off, nothing skipped, and no module turned on by a switch rule: no `modules` key at all. A core module
      // that is simply on (no token) changes no output; a token module that is on is still reported (plan v9 1.1 item 3).
      if (offAll.length === 0 && noConsent.length === 0 && !on.some((m) => m.token)) return undefined
      const sorted = offAll.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      return { on: onIds, off: sorted, ...(noConsent.length > 0 ? { noConsent: [...new Set(noConsent)] } : {}) }
    },
  }
}

/**
 * Register the commands of built modules that are not off. Returns the names added, so cli.ts can
 * list them as known commands. A name that is already taken is skipped with a warning.
 */
export function registerModuleCommands(plan: ModulePlan, add: (cmd: Command) => void, taken: ReadonlySet<string>): string[] {
  const names: string[] = []
  for (const m of plan.candidates) {
    if (!m.command) continue
    const cmd = m.command()
    if (taken.has(cmd.name()) || names.includes(cmd.name())) {
      logger.warn(`[shipguard] module ${m.id}: command "${cmd.name()}" is already taken and was not registered`)
      continue
    }
    add(cmd)
    names.push(cmd.name())
  }
  return names
}
