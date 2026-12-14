import { stubModule } from '../types.js'

// Deliberately NOT registered as a built module. A built module with a token makes the registry add that token to the
// frameworks list of EVERY Pro scan (requestFrameworks in ../index.ts), and the `scan` command must not ask for these lists.
// The `agents` command asks for them itself, by token, in commands/agents-rows.ts (one signed request per run, only when signed in).
// Keep this a stub; tests/modules/fact-rows/not-in-scan.test.ts fails if a scan request ever carries the token.
// The engine itself is rows.ts (load and check served rows) and engine.ts (match them against local facts).
export const module = stubModule('fact-rows')
export { loadRows, decodeRow, validateRow, ROW_RULE_PREFIX } from './rows.js'
export type { FactRow, LoadedRows } from './rows.js'
export { evaluateRows, evaluateServedRows, inRange, inScope, SKIP_REASONS, NOT_APPLICABLE_REASONS } from './engine.js'
export type { LocalFacts, RowMatch, RowResult, RowShape, SkipReason, SkippedRow, ReachAgent, PlainFact } from './engine.js'
