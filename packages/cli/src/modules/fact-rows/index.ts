import { stubModule } from '../types.js'

// Stub: replaced when the module is wired into the scan; the registry in ../index.ts is frozen.
// The engine itself is rows.ts (load and check served rows) and engine.ts (match them against local facts).
export const module = stubModule('fact-rows')
export { loadRows, decodeRow, validateRow, ROW_RULE_PREFIX } from './rows.js'
export type { FactRow, LoadedRows } from './rows.js'
export { evaluateRows, evaluateServedRows, inRange, inScope, SKIP_REASONS, NOT_APPLICABLE_REASONS } from './engine.js'
export type { LocalFacts, RowMatch, RowResult, RowShape, SkipReason, SkippedRow, ReachAgent, PlainFact } from './engine.js'
