import { describe, expect, it } from 'vitest'
import { rulebookUpdatedLine } from '../../src/core/rulebook-update-line.js'

describe('Rulebook updated line', () => {
  it('names the number of new checks only when checks were added since the last scan', () => {
    expect(rulebookUpdatedLine([{ reason: 'new-since-baseline' }, { reason: 'new-since-baseline' }, { reason: 'rule-version-changed' }])).toBe('Rulebook updated: 2 new checks since your last scan.')
    expect(rulebookUpdatedLine([{ reason: 'new-since-baseline' }])).toBe('Rulebook updated: 1 new check since your last scan.')
  })
  it('says nothing when the set did not change, when checks were only reworded or withdrawn, or with nothing to compare', () => {
    expect(rulebookUpdatedLine([])).toBeNull()
    expect(rulebookUpdatedLine(undefined)).toBeNull()
    expect(rulebookUpdatedLine([{ reason: 'rule-version-changed' }, { reason: 'withdrawn-since-baseline' }])).toBeNull()
  })
})
