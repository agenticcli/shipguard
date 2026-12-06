/**
 * WP-15 lines: "Rulebook scans left this month: N" and the trial lines (from the one shared overlap check).
 * The CLI holds no plan fact: N, the reset date, the limit wording and the plan name are the server's.
 */
import { describe, expect, it } from 'vitest'
import type { PlanBlock, PlanServerBlock } from '../../src/core/plan-types.js'
import { planBlockFrom, unavailableBlock } from '../../src/core/plan.js'
import { overlapCheck, scansLeftLine, trialLines, type OverlapFinding } from '../../src/core/plan-lines.js'

const server = (over: Partial<PlanServerBlock> = {}): PlanServerBlock => ({
  fetchedAt: '2026-12-06T10:00:00Z', validUntil: '2026-12-07T10:00:00Z', label: null, account: null, usage: null, limit: null, capabilities: null,
  refreshAfter: null, updateNotice: null, proAdds: null, offer: null, ...over,
})
const plan = (over: Partial<PlanServerBlock> = {}): PlanBlock => planBlockFrom(server(over), 'live')
const withUsage = (): PlanBlock => plan({ label: 'Pro', usage: { percent: 10, state: 'ok', resetsAt: '2026-12-31T00:00:00Z', text: '10% used', counted: null } })

describe('scansLeftLine', () => {
  it('prints the server number verbatim, with the server reset date', () => {
    expect(scansLeftLine({ remaining: 940, accountStatus: 'active', plan: withUsage() })).toBe('Rulebook scans left this month: 940 (resets 2026-12-31).')
  })
  it('no reset date from the server: none printed', () => {
    expect(scansLeftLine({ remaining: 12, accountStatus: 'active', plan: plan() })).toBe('Rulebook scans left this month: 12.')
  })
  it('at 0 the server limit wording follows on the same line (one clear line)', () => {
    const p = plan({ limit: { text: 'Scans now run general rules and do not fail' } })
    expect(scansLeftLine({ remaining: 0, accountStatus: 'active', plan: p })).toBe('Rulebook scans left this month: 0. Scans now run general rules and do not fail.')
    expect(scansLeftLine({ remaining: 0, accountStatus: 'active', plan: plan() })).toBe('Rulebook scans left this month: 0.')
  })
  it('the limit wording is not added while scans remain', () => {
    const p = plan({ limit: { text: 'LIMIT TEXT' } })
    expect(scansLeftLine({ remaining: 3, accountStatus: 'active', plan: p })).not.toContain('LIMIT')
  })
  it('a trial and every other paying state shows it', () => {
    for (const s of ['active', 'trialing', 'past_due', 'ending'] as const) expect(scansLeftLine({ remaining: 5, accountStatus: s, plan: plan() })).not.toBeNull()
  })
  it('no number, no line: a run with no rulebook reply (hook, guard, edit-time check, status --week) prints nothing', () => {
    expect(scansLeftLine({ remaining: undefined, accountStatus: 'active', plan: plan() })).toBeNull()
    expect(scansLeftLine({ remaining: null, accountStatus: 'active', plan: plan() })).toBeNull()
  })
  it('never invents or prints a doubtful number', () => {
    for (const bad of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 1e12]) expect(scansLeftLine({ remaining: bad, accountStatus: 'active', plan: plan() })).toBeNull()
  })
  it('an account without a plan, a pending or unknown state, or no verified status: no line', () => {
    for (const s of [null, 'none', 'lapsed', 'pending', 'unsupported'] as const) expect(scansLeftLine({ remaining: 5, accountStatus: s, plan: plan() })).toBeNull()
    expect(scansLeftLine({ remaining: 5, accountStatus: 'active', plan: unavailableBlock('NOT_FETCHED') })).toBe('Rulebook scans left this month: 5.')
  })
  it('50 runs that made no rulebook call leave the line absent; the last real number is not repeated or moved', () => {
    const lines = Array.from({ length: 50 }, () => scansLeftLine({ remaining: undefined, accountStatus: 'active', plan: withUsage() }))
    expect(lines.every((l) => l === null)).toBe(true)
  })
})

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

describe('trialLines', () => {
  const base = { accountStatus: 'trialing' as const, rulebookRan: true, fallbackActive: false, plan: plan({ label: 'Pro' }) }
  it('counts only what the general rules did not report', () => {
    expect(trialLines({ ...base, overlap: { rulebook: 3, proOnly: 2 } })).toEqual(['Trial: 2 of the findings above come only from Pro rulebook rules; the general rules did not report them.'])
    expect(trialLines({ ...base, overlap: { rulebook: 3, proOnly: 1 } })).toEqual(['Trial: 1 of the findings above comes only from Pro rulebook rules; the general rules did not report it.'])
  })
  it('nothing beyond Free: says so, does not claim a gain', () => {
    expect(trialLines({ ...base, overlap: { rulebook: 2, proOnly: 0 } })).toEqual(['Trial: the Pro rulebook ran and found nothing the general rules had not already reported.'])
    expect(trialLines({ ...base, overlap: { rulebook: 0, proOnly: 0 } })).toHaveLength(1)
  })
  it('no plan name from the server: neutral wording', () => {
    expect(trialLines({ ...base, plan: plan(), overlap: { rulebook: 1, proOnly: 1 } })[0]).toContain('only from full rulebook rules')
  })
  it('nothing unless the server says trialing, the rulebook ran fully, and an overlap was computed', () => {
    const o = { rulebook: 1, proOnly: 1 }
    for (const s of ['active', 'past_due', 'ending', 'none', 'lapsed', 'pending', 'unsupported', null] as const) expect(trialLines({ ...base, accountStatus: s, overlap: o })).toEqual([])
    expect(trialLines({ ...base, rulebookRan: false, overlap: o })).toEqual([])
    expect(trialLines({ ...base, fallbackActive: true, overlap: o })).toEqual([])
    expect(trialLines({ ...base, overlap: null })).toEqual([])
  })
  it('prints no number the overlap check did not compute', () => {
    const out = trialLines({ ...base, overlap: { rulebook: 7, proOnly: 4 } }).join('\n')
    expect([...out.matchAll(/\d+/g)].map((m) => m[0])).toEqual(['4'])
  })
})

// "Trial lines match the scans 20 of 20": twenty generated scans; the printed number must equal an independent count.
describe('trial lines match the scan, 20 of 20', () => {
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
      const line = trialLines({ accountStatus: 'trialing', rulebookRan: true, fallbackActive: false, overlap: o, plan: plan({ label: 'Pro' }) })[0]
      if (expected > 0) expect(line).toContain(`Trial: ${expected} of the findings above`)
      else expect(line).toContain('found nothing the general rules had not already reported')
    })
  }
})
