/**
 * The one quiet line: fixed key order, yes/no booleans, set-only parts.
 */
import { describe, it, expect } from 'vitest'
import { renderQuietLine } from '../../src/core/render.js'
import { a1Findings, a3dResult, result } from './_fixtures.js'

describe('--quiet: one line', () => {
  it('blocked scan: fixed key order, yes/no booleans, run id of 8 characters', () => {
    const line = renderQuietLine({ result: result(a1Findings()), reportPath: '.shipguard/reports/latest.md' })
    expect(line).toBe('shipguard: verdict=DO_NOT_SHIP blocking=3 findings=5 incomplete=no agentAction=fix_and_rerun run=247f9045 report=.shipguard/reports/latest.md')
    expect(line).not.toContain('\n')
    expect(line).not.toMatch(/score=|Exit 1/)
  })

  it('incomplete scan: notScanned and fallback appear only when set', () => {
    const { result: r } = a3dResult()
    expect(renderQuietLine({ result: r, notScanned: 2, reportPath: '.shipguard/reports/latest.md' })).toBe(
      'shipguard: verdict=DO_NOT_SHIP blocking=0 findings=0 incomplete=yes notScanned=2 agentAction=ask_human run=247f9045 report=.shipguard/reports/latest.md',
    )
    expect(renderQuietLine({ result: result([]), fallbackCode: 'RULEBOOK_WITHHELD' })).toContain('incomplete=no fallback=RULEBOOK_WITHHELD agentAction=proceed')
  })
})
