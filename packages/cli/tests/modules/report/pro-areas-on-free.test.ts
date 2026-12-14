/**
 * What a Free report shows of the Pro areas: never a rating (a Pro area is not rated on Free; it is one dim "Pro only" line),
 * and the "N more areas" count equals the Pro areas the report names and lists.
 */
import { describe, expect, it } from 'vitest'
import { buildReport, renderReport, renderSquares, reportJson, type AccountView } from '../../../src/modules/report/index.js'
import { DIMENSIONS } from '../../../src/modules/report/dimensions.js'
import { accountLines } from '../../../src/modules/report/account.js'
import { base } from './fixtures.js'

// eslint-disable-next-line no-control-regex
const stripColor = (s: string): string => s.replace(/\u001b\[[0-9;]*m/g, '')
const CHANGES_NOW = { state: 'changes', approvedAt: 'x', headlines: [{ text: 'Made-up change' }], quiet: { count: 1, items: [] }, cellChanges: [], unchanged: 0, surfaces: 0 } as never
const PRO_AREA_COUNT = DIMENSIONS.filter((d) => d.tier === 'pro').length
const SIGNED_OUT: AccountView = { signedIn: false, plan: null }

describe('a Free report never rates the Pro-only "Changes since approval" area', () => {
  for (const [columns, unicode] of [[100, true], [100, false], [80, true], [80, false]] as const) {
    it(`${columns} columns, ${unicode ? 'Unicode' : 'plain marks'}: one dim "Pro only" line, no rating, no counts`, () => {
      const r = buildReport(base({ changes: CHANGES_NOW, options: { proAreas: 3 } }))
      const lines = renderSquares(r, { columns, rows: 30, color: unicode, unicode, tier: 'free', account: SIGNED_OUT }).map(stripColor)
      const mine = lines.filter((l) => l.includes('Changes since approval'))
      expect(mine.length).toBeGreaterThan(0)
      for (const l of mine) {
        expect(l).not.toMatch(/\d+\/10/)
        expect(l).not.toMatch(/followed/)
        expect(l).toMatch(/Pro only|Pro/)
      }
      expect(lines.filter((l) => /^ Changes since approval/.test(l)).every((l) => /\sPro\s+Pro only$/.test(l))).toBe(true)
    })
  }
  it('the findings file and the plain block carry no changes area on Free', () => {
    const r = buildReport(base({ changes: CHANGES_NOW }))
    expect(reportJson(r).dimensions.map((d) => d.id)).not.toContain('changes')
    expect(renderReport(r, { columns: 46 }).join('\n')).not.toMatch(/Changes since approval/)
  })
})

describe('the "N more areas" count equals the Pro areas listed', () => {
  it('the report counts the Pro areas it lists, not the number the plan data gave', () => {
    for (const given of [3, PRO_AREA_COUNT, 20]) {
      const r = buildReport(base({ options: { proAreas: given, proChecks: 40 } }))
      expect(r.upgrade?.areas).toBe(PRO_AREA_COUNT)
    }
  })
  it('no plan data count: no count (nothing is shown that was not listed)', () => {
    expect(buildReport(base()).upgrade?.areas).toBeUndefined()
  })
  it('the screen line gives the same number as the names after it', () => {
    const r = buildReport(base({ options: { proAreas: 3, proChecks: 40 } }))
    const line = renderSquares(r, { columns: 200, rows: 30, color: false, unicode: false, tier: 'free', account: SIGNED_OUT }).find((l) => l.includes('Pro checks'))!
    expect(line).toContain(`in ${PRO_AREA_COUNT} more areas`)
    const names = line.split(': ')[1]!.replace(/\.$/, '').split(', ')
    expect(names.length).toBe(PRO_AREA_COUNT)
  })
  it('the plain block and the --json upgrade object give the same number', () => {
    const r = buildReport(base({ options: { proAreas: 3 } }))
    expect(renderReport(r, { columns: 46 }).join(' ')).toContain(`With Pro: ${PRO_AREA_COUNT} more areas`)
    expect(accountLines(SIGNED_OUT, r.upgrade, { areaNames: DIMENSIONS.filter((d) => d.tier === 'pro').map((d) => d.name) })[1]).toContain(`${PRO_AREA_COUNT} more areas`)
  })
})
