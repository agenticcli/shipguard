/** Free skill check: no fact -> not run; bad -> hit; good -> ran, no hit. */
import { describe, expect, it } from 'vitest'
import { FREE_SKILLS } from '../../../../src/modules/report/free/skills.js'
import { REASON } from '../../../../src/modules/report/constants.js'

const f = (value: string) => [{ kind: 'fact', key: 'skill.pipe-to-shell', value }]
const run = (facts: ReturnType<typeof f>) => FREE_SKILLS[0]!(facts)

describe('servers.skill-pipe-to-shell', () => {
  it('is not run when the fact was not read', () => {
    expect(run([])).toMatchObject({ id: 'servers.skill-pipe-to-shell', dimension: 'servers', basis: 'pattern', ran: false, reason: REASON.factNotRead })
  })
  it('hits when a skill downloads and runs code', () => {
    const c = run(f('true'))
    expect(c.ran).toBe(true)
    expect(c.hit).toMatchObject({ severity: 'high', evidence: { path: '.claude/skills' } })
  })
  it('ran with no hit when no skill does', () => {
    const c = run(f('false'))
    expect(c.ran).toBe(true)
    expect(c.hit).toBeUndefined()
  })
})
