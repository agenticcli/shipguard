/**
 * The everything-bad home and its clean twin, through every table line and every hand-coded producer at once.
 * For each key the expected value is written by hand in the area part (homes/<area>.ts).
 */
import { describe, expect, it } from 'vitest'
import { agentFacts } from '../../../../src/modules/agent-card/facts/index.js'
import { FACT_CONTRACT } from '../../../../src/modules/agent-card/facts/contract.js'
import { PROJECT } from '../fixtures.js'
import { HOME_PARTS } from './homes/index.js'
import { inputsFrom, mergeFiles } from './helpers.js'

const parts = Object.values(HOME_PARTS)
// Every planted project is a repository: an empty .git entry, so repository-root logic sees the same thing as a real checkout.
const GIT = { [`${PROJECT}/.git/HEAD`]: 'ref: refs/heads/main\n' }
export const BAD_HOME = mergeFiles(GIT, ...parts.map((p) => p.bad))
export const CLEAN_HOME = mergeFiles(GIT, ...parts.map((p) => p.clean))
const BAD_MODES = Object.assign({}, ...parts.map((p) => p.badModes ?? {})) as Record<string, number>
const CLEAN_MODES = Object.assign({}, ...parts.map((p) => p.cleanModes ?? {})) as Record<string, number>
const EXPECT = Object.assign({}, ...parts.map((p) => p.expect)) as Record<string, { bad: string; clean: string }>

const VERSIONS = { 'claude-code': '2.0.0', codex: '0.50.0' }

describe('everything-bad home and its clean twin', () => {
  const bad = agentFacts(inputsFrom(BAD_HOME, { modes: BAD_MODES, versions: VERSIONS }))
  const clean = agentFacts(inputsFrom(CLEAN_HOME, { modes: CLEAN_MODES, versions: VERSIONS }))

  it('every fact either home gives is a contract key of kind "fact" or a vendor setting', () => {
    for (const f of [...bad, ...clean]) {
      if (f.kind === 'fact') expect(FACT_CONTRACT[f.key], f.key).toBeDefined()
      else expect(f.kind, f.key).toBe('setting')
    }
  })

  for (const [key, want] of Object.entries(EXPECT)) {
    it(`${key}: reads "${want.bad}" in the bad home and "${want.clean}" in the clean twin`, () => {
      expect(FACT_CONTRACT[key], key).toBeDefined()
      expect(bad.filter((f) => f.key === key).map((f) => f.value)).toContain(want.bad)
      expect(clean.filter((f) => f.key === key).map((f) => f.value)).toContain(want.clean)
      expect(clean.filter((f) => f.key === key).map((f) => f.value)).not.toContain(want.bad)
    })
  }
})
