/**
 * The one shared overlap check: which rulebook findings the general rules did not also report.
 */
import { describe, expect, it } from 'vitest'
import { overlapCheck, type OverlapFinding } from '../../src/core/plan-lines.js'

const f = (id: string, file: string, line: number | null, suppressed = false): OverlapFinding => ({ id, file, line, suppressed })
const PRO = new Set(['pro.a', 'pro.b'])

describe('overlapCheck (shared by every trial line)', () => {
  it('a rulebook finding on the same file and line as a general finding is not a rulebook gain', () => {
    expect(overlapCheck([f('gen.x', 'a.ts', 3), f('pro.a', 'a.ts', 3)], PRO)).toEqual({ rulebook: 1, proOnly: 0 })
  })
  it('a different line or a different file is a gain', () => {
    expect(overlapCheck([f('gen.x', 'a.ts', 3), f('pro.a', 'a.ts', 4), f('pro.b', 'b.ts', 3)], PRO)).toEqual({ rulebook: 2, proOnly: 2 })
  })
  it('a suppressed finding counts on neither side', () => {
    expect(overlapCheck([f('gen.x', 'a.ts', 3, true), f('pro.a', 'a.ts', 3)], PRO)).toEqual({ rulebook: 1, proOnly: 1 })
    expect(overlapCheck([f('pro.a', 'a.ts', 3, true)], PRO)).toEqual({ rulebook: 0, proOnly: 0 })
  })
  it('file-level findings (no line) overlap on the file', () => {
    expect(overlapCheck([f('gen.x', '.env', null), f('pro.a', '.env', null)], PRO)).toEqual({ rulebook: 1, proOnly: 0 })
    expect(overlapCheck([f('pro.a', '.env', null)], PRO)).toEqual({ rulebook: 1, proOnly: 1 })
  })
  it('two rulebook findings on one line do not hide each other', () => {
    expect(overlapCheck([f('pro.a', 'a.ts', 3), f('pro.b', 'a.ts', 3)], PRO)).toEqual({ rulebook: 2, proOnly: 2 })
  })
  it('no rulebook ids: nothing to count', () => {
    expect(overlapCheck([f('gen.x', 'a.ts', 1)], new Set())).toEqual({ rulebook: 0, proOnly: 0 })
  })
})

describe('the overlap check matches an independent count, 20 of 20', () => {
  let seed = 1234567
  const rnd = (n: number): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n }
  const files = ['a.ts', 'b.ts', 'c.ts', '.env']
  for (let run = 1; run <= 20; run++) {
    it(`scan ${run}`, () => {
      const findings: OverlapFinding[] = []
      const count = 3 + rnd(12)
      for (let k = 0; k < count; k++) {
        const pro = rnd(2) === 0
        findings.push({ id: pro ? `pro.${rnd(2) ? 'a' : 'b'}` : `gen.${rnd(3)}`, file: files[rnd(files.length)], line: rnd(5) === 0 ? null : 1 + rnd(4), suppressed: rnd(6) === 0 })
      }
      // Independent count: for every live rulebook finding, look for a live general finding at the same place.
      let expected = 0
      for (const p of findings) {
        if (p.suppressed || !PRO.has(p.id)) continue
        const twin = findings.some((g) => !g.suppressed && !PRO.has(g.id) && g.file === p.file && (g.line ?? 0) === (p.line ?? 0))
        if (!twin) expected++
      }
      const o = overlapCheck(findings, PRO)
      expect(o.proOnly).toBe(expected)
    })
  }
})
