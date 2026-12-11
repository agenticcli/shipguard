/**
 * Degrade table: which scan problems are notes and which stop the scan (unknown codes stop).
 */
import { describe, it, expect } from 'vitest'
import { DEGRADE_CLASS, degradeClassOf, type DegradeCode, type ScanResult } from '@agenticcli/shared'
import { applyVerdict, computeVerdict } from '../../src/core/verdict.js'

const counts = { blockingCount: 0, criticalCount: 0, highCount: 0, mediumCount: 0, lowCount: 0, infoCount: 0 }

describe('DEGRADE_CLASS: the one table', () => {
  it('a note is an unknown binary, a symlink inside the folder, a file over the size ceiling or a file scanned for keys only; everything else stops', () => {
    const notes = Object.entries(DEGRADE_CLASS).filter(([, c]) => c === 'note').map(([code]) => code).sort()
    expect(notes).toEqual(['FILE_KEYS_ONLY', 'FILE_TOO_LARGE', 'SYMLINK_SKIPPED', 'UNSCANNED_UNKNOWN_BINARY'])
    for (const code of ['COMPILE_FAILURE', 'CODEREF_SKIPPED', 'PRO_RULES_UNAVAILABLE', 'OUTPUT_TRUNCATED', 'UNREADABLE_FILE', 'INVALID_UTF8', 'NO_FILES_SCANNED', 'SYMLINK_OUTSIDE_ROOT'] as DegradeCode[]) {
      expect(DEGRADE_CLASS[code], code).toBe('stop')
    }
  })

  it('a code the table does not know is a stop (deny by default)', () => {
    expect(degradeClassOf('SOMETHING_NEW')).toBe('stop')
  })
})

describe('computeVerdict and notes', () => {
  it('a listed unscanned file is REVIEW_BEFORE_SHIP, never SAFE_TO_SHIP', () => {
    expect(computeVerdict({ riskScore: counts, notScanned: true })).toBe('REVIEW_BEFORE_SHIP')
    expect(computeVerdict({ riskScore: counts })).toBe('SAFE_TO_SHIP')
  })
  it('a note never lowers a blocking finding or a stop', () => {
    expect(computeVerdict({ riskScore: { ...counts, blockingCount: 1 }, notScanned: true })).toBe('DO_NOT_SHIP')
    expect(computeVerdict({ riskScore: counts, degraded: true, notScanned: true })).toBe('DO_NOT_SHIP')
  })
})

describe('applyVerdict reads the class of each reason', () => {
  const base = (over: Partial<ScanResult>): ScanResult => ({
    findings: [], riskScore: { score: 0, recommendation: 'SAFE_TO_SHIP', totalFindings: 0, ...counts }, filesScanned: 1, timestamp: 't', policyUsed: 'p', ...over,
  } as ScanResult)

  it('note reasons only (degraded unset): REVIEW_BEFORE_SHIP', () => {
    const r = applyVerdict(base({ degradedReasons: [{ code: 'UNSCANNED_UNKNOWN_BINARY' }, { code: 'SYMLINK_SKIPPED' }, { code: 'FILE_TOO_LARGE' }] }))
    expect(r.recommendation).toBe('REVIEW_BEFORE_SHIP')
    expect(r.riskScore.recommendation).toBe('REVIEW_BEFORE_SHIP')
  })

  it('a compile failure still stops', () => {
    const r = applyVerdict(base({ degraded: true, degradedReasons: [{ code: 'COMPILE_FAILURE' }] }))
    expect(r.recommendation).toBe('DO_NOT_SHIP')
  })
})
