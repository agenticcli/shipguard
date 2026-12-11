/**
 * Warnings (findings that do not block) are tracked across runs like blocking findings, with their own counts.
 * Identity = rule id, file and position among that rule's findings in the file; never a line number or match text.
 */
import { describe, expect, it } from 'vitest'
import type { Finding } from '@agenticcli/shared'
import { computeVerified, stateFrom, verifiedJson, warningsLine } from '../../src/core/tracking.js'

const f = (id: string, file: string, line: number, extra: Partial<Finding> = {}): Finding => ({
  id, title: 'made-up title', severity: 'low', category: 'config', file, line,
  explanation: 'made-up explanation', recommendation: 'made-up fix', blocking: false, ...extra,
})
const never = (): boolean => false

describe('warning identity', () => {
  it('a warning moved to another line is the same warning', () => {
    const prev = stateFrom('r1', 's', [f('warn.a', 'a.ts', 2)])
    const v = computeVerified(prev, 's', [f('warn.a', 'a.ts', 90)], never)
    expect(v.warnings).toMatchObject({ compared: true, open: 1, fixed: [], new: [] })
  })

  it('a warning that disappears is fixed, a new one is new, a suppressed one is ignored', () => {
    const prev = stateFrom('r1', 's', [f('warn.a', 'a.ts', 1), f('warn.b', 'b.ts', 1), f('warn.c', 'c.ts', 1)])
    const now = [f('warn.b', 'b.ts', 1, { suppressed: true }), f('warn.c', 'c.ts', 1), f('warn.d', 'd.ts', 1)]
    const w = computeVerified(prev, 's', now, never).warnings
    expect(w.fixed).toEqual([{ rule: 'warn.a', file: 'a.ts', how: 'gone' }])
    expect(w.ignored).toEqual([{ rule: 'warn.b', file: 'b.ts', how: 'suppressed' }])
    expect(w.new).toEqual([{ rule: 'warn.d', file: 'd.ts' }])
    expect(w.open).toBe(1)
  })

  it('warnings and blocking findings are counted apart, even for one rule and file', () => {
    const prev = stateFrom('r1', 's', [f('rule.x', 'a.ts', 1, { blocking: true, severity: 'high' }), f('rule.x', 'a.ts', 5)])
    expect(prev.findings).toHaveLength(1)
    expect(prev.warnings).toHaveLength(1)
    expect(prev.findings[0].hash).not.toBe(prev.warnings?.[0].hash)
    const v = computeVerified(prev, 's', [f('rule.x', 'a.ts', 1, { blocking: true, severity: 'high' })], never)
    expect(v.open).toBe(1)
    expect(v.warnings.fixed).toHaveLength(1)
  })

  it('a state file from before warnings were tracked leaves warnings not compared', () => {
    const prev = { ...stateFrom('r1', 's', [f('warn.a', 'a.ts', 1)]), warnings: undefined }
    const v = computeVerified(prev, 's', [], never)
    expect(v.warnings.compared).toBe(false)
    expect(warningsLine(v)).toBeNull()
  })

  it('the warnings line and the JSON carry the counts, and the JSON has no hashes', () => {
    const prev = stateFrom('r1', 's', [f('warn.a', 'a.ts', 1), f('warn.b', 'b.ts', 1)])
    const v = computeVerified(prev, 's', [f('warn.b', 'b.ts', 1)], never)
    expect(warningsLine(v)).toBe('Warnings: 1 of 2 fixed, 0 new, 0 ignored')
    expect(JSON.stringify(verifiedJson(v))).not.toContain('newHashes')
  })

  it('the stored warnings hold fingerprints only', () => {
    const raw = JSON.stringify(stateFrom('r1', 's', [f('warn.a', 'a.ts', 1, { evidence: 'MATCH-TEXT', fix: 'FIX-TEXT', why: 'WHY-TEXT' })]))
    for (const banned of ['MATCH-TEXT', 'FIX-TEXT', 'WHY-TEXT', 'made-up']) expect(raw).not.toContain(banned)
  })
})
