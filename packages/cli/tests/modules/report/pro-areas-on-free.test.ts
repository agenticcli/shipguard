/**
 * What a Free report shows of the Pro areas: never a rating (a Pro area is not rated on Free; it is one dim "Pro only" line),
 * and the "N more areas" count equals the Pro areas the report names and lists.
 */
import { describe, expect, it } from 'vitest'
import { buildReport, renderReport, reportJson, type AccountView } from '../../../src/modules/report/index.js'
import { DIMENSIONS } from '../../../src/modules/report/dimensions.js'
import { accountLines } from '../../../src/modules/report/account.js'
import { base } from './fixtures.js'

const CHANGES_NOW = { state: 'changes', approvedAt: 'x', headlines: [{ text: 'Made-up change' }], quiet: { count: 1, items: [] }, cellChanges: [], unchanged: 0, surfaces: 0 } as never
const PRO_AREA_COUNT = DIMENSIONS.filter((d) => d.tier === 'pro').length
const SIGNED_OUT: AccountView = { signedIn: false, plan: null }

describe('a Free report never rates the Pro-only "Changes since approval" area', () => {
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
  it('the plain block and the --json upgrade object give the same number', () => {
    const r = buildReport(base({ options: { proAreas: 3 } }))
    expect(renderReport(r, { columns: 46 }).join(' ')).toContain(`With Pro: ${PRO_AREA_COUNT} more areas`)
    expect(accountLines(SIGNED_OUT, r.upgrade, { areaNames: DIMENSIONS.filter((d) => d.tier === 'pro').map((d) => d.name) })[1]).toContain(`${PRO_AREA_COUNT} more areas`)
  })
})
