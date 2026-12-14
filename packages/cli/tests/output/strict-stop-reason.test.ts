/** The line after `Exit 1: --strict stopped this run:` says why, in plain words and without pass/fail words. */
import { describe, expect, it } from 'vitest'
import { strictStopReason } from '../../src/core/outcome.js'

describe('strictStopReason', () => {
  it('names a rule that was clear before and now has a finding, with no pass or fail words', () => {
    const r = strictStopReason({ regressionBlocks: true, blockingCount: 0, degraded: false })
    expect(r).toBe('--check-regressions found that a rule that was clear before now has a finding')
    expect(r).not.toMatch(/\b(pass|passed|fail|fails|failed)\b/i)
  })
  it('counts blocking findings, then an unfinished scan, then the high findings together', () => {
    expect(strictStopReason({ regressionBlocks: false, blockingCount: 1, degraded: false })).toBe('1 blocking finding')
    expect(strictStopReason({ regressionBlocks: false, blockingCount: 3, degraded: true })).toBe('3 blocking findings')
    expect(strictStopReason({ regressionBlocks: false, blockingCount: 0, degraded: true })).toBe('the scan did not finish')
    expect(strictStopReason({ regressionBlocks: false, blockingCount: 0, degraded: false })).toBe('too many high findings together')
  })
})
