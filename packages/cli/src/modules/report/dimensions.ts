/**
 * report/dimensions.ts: the nine areas, and which area a served row belongs to.
 * Free areas come first, then the Pro areas; the number printed beside an area is its place in this list.
 */
import { FACT_CONTRACT, type ContractArea, type ContractEntry } from '../agent-card/facts/contract.js'
import type { RowShape } from '../fact-rows/engine.js'
import { DIMENSION_IDS, type DimensionId, type Tier } from './types.js'

export interface DimensionDef { id: DimensionId; name: string; tier: Tier }

export const DIMENSIONS: readonly DimensionDef[] = [
  { id: 'permissions', name: 'Agent permissions', tier: 'free' },
  { id: 'mcp', name: 'MCP security', tier: 'free' },
  { id: 'hooks', name: 'Hooks', tier: 'free' },
  { id: 'keys', name: 'Keys within reach', tier: 'free' },
  { id: 'sandbox', name: 'Sandbox', tier: 'pro' },
  { id: 'network', name: 'Network and outside writes', tier: 'pro' },
  { id: 'subagents', name: 'Sub-agents', tier: 'pro' },
  { id: 'plugins', name: 'Plugins and skills', tier: 'pro' },
  { id: 'flaws', name: 'Known flaws', tier: 'pro' },
]

export const dimensionDef = (id: DimensionId): DimensionDef => DIMENSIONS[DIMENSION_IDS.indexOf(id)]!

const AGENT_TEAM_SETTING = /agent_?teams/i

/**
 * A row's named area (or the area of the fact it matches) to the report area. Repository start-up files and instruction files
 * are known ways in, so they sit with the known flaws. An area this version does not know falls back to the row's shape.
 */
const AREA_TO_DIMENSION: Readonly<Record<string, DimensionId | 'changes'>> = {
  permissions: 'permissions', mcp: 'mcp', hooks: 'hooks', keys: 'keys', sandbox: 'sandbox', network: 'network',
  subagents: 'subagents', plugins: 'plugins', startup: 'flaws', instructions: 'flaws', flaws: 'flaws', changes: 'changes',
} satisfies Record<ContractArea, DimensionId | 'changes'>

const contractEntry = (key: string): ContractEntry | undefined => (Object.hasOwn(FACT_CONTRACT, key) ? FACT_CONTRACT[key] : undefined)

/**
 * The area a row belongs to, or 'changes' for a change-class row (it feeds the changes line, not an area).
 * First match wins:
 *   a package, then a change class, then a server or hook fact, then a skill fact, then a key-file fact or the key-file cell,
 *   then an agent file or an agent-team setting, then a sandbox key or fact, then the network or outside-write cells,
 *   and everything else is agent permissions.
 */
export function dimensionOfRow(row: Pick<RowShape, 'match' | 'axis' | 'packageName' | 'area'>): DimensionId | 'changes' {
  // The area the row names wins; then the area of the agent fact it matches on; then the row's own shape.
  const named = row.area !== undefined ? AREA_TO_DIMENSION[row.area] : undefined
  if (named !== undefined) return named
  const kind = row.match?.kind
  const key = row.match?.key ?? ''
  const contract = kind === 'fact' ? contractEntry(key) : undefined
  if (contract !== undefined) return AREA_TO_DIMENSION[contract.area]!
  if (row.packageName !== undefined) return 'flaws'
  if (kind === 'changeClass') return 'changes'
  if (kind === 'fact' && key.startsWith('server-')) return 'mcp'
  if (kind === 'fact' && key.startsWith('hook-')) return 'hooks'
  if (kind === 'fact' && key.startsWith('skill-')) return 'plugins'
  if ((kind === 'fact' && key.startsWith('key-file')) || row.axis === 'readKeyFiles') return 'keys'
  if (kind === 'agentFile' || (kind === 'setting' && AGENT_TEAM_SETTING.test(key))) return 'subagents'
  if ((kind === 'setting' && /sandbox/i.test(key)) || (kind === 'fact' && key.startsWith('sandbox-'))) return 'sandbox'
  if (row.axis === 'network' || row.axis === 'writeOutsideProject') return 'network'
  return 'permissions'
}

/** How a row's open finding is known: a direct read of one named value, or a pattern that needs a measurement. */
export function rowBasis(row: Pick<RowShape, 'match' | 'axis' | 'packageName'>): 'direct' | 'pattern' {
  if (row.packageName !== undefined) return 'direct'
  if (row.axis !== undefined || row.match === undefined) return 'pattern'
  const { kind, key = '' } = row.match
  // An agent fact says how it is read in the fact contract.
  const contract = kind === 'fact' ? contractEntry(key) : undefined
  if (contract !== undefined) return contract.read
  if (kind === 'setting' || kind === 'agentFile') return 'direct'
  if (kind === 'fact' && key.startsWith('key-file')) return 'direct'
  return 'pattern'
}
