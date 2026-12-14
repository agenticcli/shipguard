/**
 * agent-card/facts: the plain facts served rows match on, from the agents' settings, servers, hooks, skills and files.
 *
 *   agentFacts(inputs)     the table lines (table/*.ts, run by table-run.ts) plus the hand-coded producers (code/*.ts)
 *   agentPackages(inputs)  the agents' own packages, for version-floor rows
 *
 * Facts are neutral: a name, yes/no, a short word or a number. Which value is bad lives in the served rows, never here.
 */
import type { PlainFact } from '../../fact-rows/index.js'
import { installFacts } from '../../install-guard/install-facts.js'
import { toolTextFacts } from '../../mcp-descriptions/tool-text.js'
import { BUILD_FILE_PRODUCERS } from './code/build-files.js'
import { ENV_CI_PRODUCERS } from './code/env-ci.js'
import { JANUARY_TEXT_PRODUCERS } from './code/january-text.js'
import { ENV_FILES_PRODUCERS } from './code/env-files.js'
import { ENV_LAYOUT_PRODUCERS } from './code/env-layout.js'
import { RC_PRODUCERS } from './code/rc-files.js'
import { HOOKS_SKILLS_PRODUCERS } from './code/hooks-skills.js'
import { MCP_PRODUCERS } from './code/mcp.js'
import { PLUGINS_KEYS_PRODUCERS } from './code/plugins-keys.js'
import { PLUGINS_SHELF_PRODUCERS } from './code/plugins-shelf.js'
import { PLUGIN_CACHE_PRODUCERS } from '../../plugin-cache/facts.js'
import { SETTINGS_PRODUCERS } from './code/settings.js'
import { STARTUP_PRODUCERS } from './code/startup.js'
import { BIND_ALL_PRODUCERS } from './code/bind-all.js'
import { CODEX_RULES_PRODUCERS } from './code/codex-rules.js'
import { CI_PRODUCERS } from './code/startup-ci.js'
import { TEXT_PRODUCERS } from './code/text-facts.js'
import type { FactInputs, FactProducer } from './inputs.js'
import { TABLE } from './table/index.js'
import { runTable } from './table-run.js'

export { buildFactInputs } from './build-inputs.js'
export type { BuildInputsOptions } from './build-inputs.js'
export { agentPackages } from './packages.js'
export type { FactInputs, FactProducer } from './inputs.js'
export { FACT_CONTRACT, CONTRACT_AREAS } from './contract.js'
export type { ContractArea, ReadType } from './contract.js'
export { TABLE }

export const FACT_PRODUCERS: readonly FactProducer[] = [
  ...MCP_PRODUCERS, ...HOOKS_SKILLS_PRODUCERS, ...SETTINGS_PRODUCERS, ...STARTUP_PRODUCERS, ...PLUGINS_KEYS_PRODUCERS, ...PLUGINS_SHELF_PRODUCERS,
  ...PLUGIN_CACHE_PRODUCERS, ...ENV_FILES_PRODUCERS, ...TEXT_PRODUCERS, ...CI_PRODUCERS, ...CODEX_RULES_PRODUCERS, ...BIND_ALL_PRODUCERS,
  ...ENV_LAYOUT_PRODUCERS, ...RC_PRODUCERS, ...BUILD_FILE_PRODUCERS, ...ENV_CI_PRODUCERS, ...JANUARY_TEXT_PRODUCERS,
]

/** Producers that live in their own module folders. */
const MODULE_PRODUCERS: readonly FactProducer[] = [toolTextFacts, installFacts]

/**
 * Every agent fact. A producer that throws gives no facts (its rows read "not checked"), never a failed run: a broken file
 * must not stop the scan.
 */
export function agentFacts(i: FactInputs): PlainFact[] {
  const out: PlainFact[] = []
  const seen = new Set<string>()
  const add = (f: PlainFact): void => {
    const id = `${f.kind}\u0000${f.key}\u0000${f.value}`
    if (!seen.has(id)) { seen.add(id); out.push(f) }
  }
  try { for (const f of runTable(TABLE, i)) add(f) } catch { /* the table gives nothing; its rows read not checked */ }
  for (const produce of [...FACT_PRODUCERS, ...MODULE_PRODUCERS]) {
    try { for (const f of produce(i)) add(f) } catch { /* this producer gives nothing */ }
  }
  return out
}
