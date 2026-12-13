/**
 * agent-card/facts/packages.ts: installed packages a served row can name by exact name and version (for known flaws).
 * The two agents themselves come from the version the scan already read; nothing is run and nothing is fetched.
 */
import type { FactInputs } from './inputs.js'

export interface PackageFact { name: string; version: string | null }

const AGENT_PACKAGES = { 'claude-code': '@anthropic-ai/claude-code', codex: '@openai/codex' } as const

/** The agents' own packages, only for an agent whose version was read. */
export function agentPackages(i: FactInputs): PackageFact[] {
  const out: PackageFact[] = []
  for (const [agent, name] of Object.entries(AGENT_PACKAGES) as [keyof typeof AGENT_PACKAGES, string][]) {
    const version = i.versions[agent]
    if (version !== null) out.push({ name, version })
  }
  return out
}
