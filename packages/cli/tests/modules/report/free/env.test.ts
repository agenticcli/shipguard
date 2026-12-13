/** Free env-file checks: no fact is not run, a bad value is a hit, a good value runs with no hit. */
import { describe, expect, it } from 'vitest'
import { FREE_ENV } from '../../../../src/modules/report/free/env.js'
import { FREE_AGENT_CHECKS } from '../../../../src/modules/report/free/index.js'
import { REASON } from '../../../../src/modules/report/constants.js'

const CASES: Array<{ id: string; key: string; bad: string; good: string; basis: string }> = [
  { id: 'keys.env-file-not-ignored', key: 'env.file-not-ignored', bad: 'true', good: 'false', basis: 'direct' },
  { id: 'keys.env-public-prefix-secret-name', key: 'env.public-prefix-secret-name', bad: 'true', good: 'false', basis: 'pattern' },
  { id: 'keys.env-file-mode-open', key: 'env.file-mode-open', bad: 'true', good: 'false', basis: 'direct' },
  { id: 'keys.env-read-not-denied', key: 'env.read-denied', bad: 'false', good: 'true', basis: 'direct' },
]

describe('Free env checks', () => {
  it('one check per case, each with its own id, all in the keys area and joined into the Free list', () => {
    expect(FREE_ENV.map((c) => c([]).id)).toEqual(CASES.map((c) => c.id))
    for (const c of FREE_ENV) {
      expect(FREE_AGENT_CHECKS).toContain(c)
      expect(c.agent).toBeUndefined()
    }
  })
  for (const [n, c] of CASES.entries()) {
    const check = FREE_ENV[n]!
    it(`${c.id}: no fact is not run`, () => {
      const r = check([{ kind: 'fact', key: 'env.unrelated', value: 'true' }])
      expect(r).toMatchObject({ id: c.id, dimension: 'keys', basis: c.basis, ran: false, reason: REASON.factNotRead })
      expect(r.hit).toBeUndefined()
    })
    it(`${c.id}: bad value is a hit with one fix and no home path`, () => {
      const r = check([{ kind: 'fact', key: c.key, value: c.bad }])
      expect(r.ran).toBe(true)
      expect(r.hit?.fix).toMatch(/\.$/)
      expect(JSON.stringify(r.hit)).not.toMatch(/\/home\//)
    })
    it(`${c.id}: good value ran with no hit`, () => {
      const r = check([{ kind: 'fact', key: c.key, value: c.good }])
      expect(r.ran).toBe(true)
      expect(r.hit).toBeUndefined()
    })
  }
})
