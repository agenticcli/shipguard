/**
 * The human scan screen: a Pro (rulebook) finding shows its whole title, id, file, line, why and whole fix.
 * A general (Free) finding is printed exactly as before.
 */
import { describe, expect, it } from 'vitest'
import { renderScanScreen } from '../../src/core/render.js'
import { rulesRanLines } from '../../src/core/rules-ran.js'
import { finding, result } from './_fixtures.js'

const base = { elapsedMs: 200, strict: false, generalRuleCount: 36 }
const LONG_FIX = 'Move the value out of the source file and read it from an environment variable at start-up. Then rotate the old value, because it is already exposed in the history. Finally add the variable name to the example env file.'

const pro = (o: Record<string, unknown> = {}) =>
  ({ ...finding({ id: 'generic.auth.fake-two', title: 'Fake route two has no guard on any of its handlers in this project', category: 'auth', file: 'src/a.ts', line: 7, ...o }), origin: 'rulebook' })

describe('Pro findings on the screen', () => {
  it('a blocking Pro finding shows id, why and the whole fix under its title line', () => {
    const f = pro({ why: 'An open route lets anyone call it.', fix: LONG_FIX })
    const out = renderScanScreen({ ...base, result: result([f]), planLabel: 'Pro' })
    expect(out).toContain('src/a.ts:7  Fake route two has no guard on any of its handlers in this project [Pro rule]')
    expect(out).toContain('id: generic.auth.fake-two')
    expect(out).toContain('why: An open route lets anyone call it.')
    expect(out).toContain(`fix: ${LONG_FIX}`)
  })

  it('a Pro finding without guidance still shows its id and no why line', () => {
    const out = renderScanScreen({ ...base, result: result([pro({ fix: undefined, recommendation: '' })]) })
    expect(out).toContain('id: generic.auth.fake-two')
    expect(out).not.toContain('why:')
  })

  it('a non-blocking Pro finding under Also found shows its id', () => {
    const out = renderScanScreen({ ...base, result: result([pro({ blocking: false, confidence: 'LOW' })]) })
    expect(out).toContain('id: generic.auth.fake-two')
  })

  it('a general finding prints no id line and no why line', () => {
    const out = renderScanScreen({ ...base, result: result([finding({ why: 'ignored for general findings' } as never)]) })
    expect(out).not.toMatch(/^ +id: /m)
    expect(out).not.toContain('why:')
  })
})

describe('Rules ran line', () => {
  it('a rulebook run says how many of the rules are Pro checks', () => {
    expect(rulesRanLines({ kind: 'rulebook', label: null, count: 120, proCount: 40 }, 36).line).toBe('Rules ran: full rulebook, 120 rules; 40 of these are Pro checks.')
  })
  it('without a Pro count the line is as before', () => {
    expect(rulesRanLines({ kind: 'rulebook', label: null, count: 120 }, 36).line).toBe('Rules ran: full rulebook, 120 rules.')
  })
})
