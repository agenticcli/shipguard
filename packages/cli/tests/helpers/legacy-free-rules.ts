/**
 * The 20 rules the Free bundle carried before it was cut to the 13 key rules (0.14.0 bundle, public in the npm package). The engine
 * and its filters still run these when the rulebook serves them, so the tests of that engine keep a copy: `legacyFreeRules()` is the
 * old 33-rule set (today's bundle plus these). Nothing here ships: this folder is test-only.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { QualityGateRule } from '@agenticcli/shared'
import { loadBundledRules } from '../../src/core/bundled-rules.js'

const removed = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'removed-free-rules.json'), 'utf-8')) as QualityGateRule[]

export const removedFreeRules = (): QualityGateRule[] => removed.map((r) => structuredClone(r))
export const legacyFreeRules = (): QualityGateRule[] => [...loadBundledRules(), ...removedFreeRules()]
