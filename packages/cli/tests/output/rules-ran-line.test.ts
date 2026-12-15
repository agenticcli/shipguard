/** The "Rules ran" line of a rulebook run (one source: core/rules-ran.ts). */
import { describe, expect, it } from 'vitest'
import { rulesRanLines } from '../../src/core/rules-ran.js'

describe('Rules ran line', () => {
  it('a rulebook run says how many of the rules are Pro checks', () => {
    expect(rulesRanLines({ kind: 'rulebook', label: null, count: 120, proCount: 40 }, 36).line).toBe('Rules ran: full rulebook, 120 rules; 40 of these are Pro checks.')
  })
  it('without a Pro count the line is as before', () => {
    expect(rulesRanLines({ kind: 'rulebook', label: null, count: 120 }, 36).line).toBe('Rules ran: full rulebook, 120 rules.')
  })
})
