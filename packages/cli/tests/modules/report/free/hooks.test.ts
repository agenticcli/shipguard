/** Free hook check: no fact -> not run; bad -> hit; good -> ran, no hit. */
import { describe, expect, it } from 'vitest'
import { FREE_HOOKS } from '../../../../src/modules/report/free/hooks.js'
import { REASON } from '../../../../src/modules/report/constants.js'

const f = (value: string) => [{ kind: 'fact', key: 'hook.repo.count', value }]
const run = (facts: ReturnType<typeof f>) => FREE_HOOKS[0]!(facts)

describe('servers.hook-repo-count', () => {
  it('is not run when the fact was not read', () => {
    expect(run([])).toMatchObject({ id: 'servers.hook-repo-count', dimension: 'servers', ran: false, reason: REASON.factNotRead })
  })
  it('hits when the project declares hooks', () => {
    const c = run(f('2'))
    expect(c.ran).toBe(true)
    expect(c.hit).toMatchObject({ severity: 'medium', evidence: { path: '.claude/settings.json' } })
  })
  it('ran with no hit when the project declares none', () => {
    const c = run(f('0'))
    expect(c.ran).toBe(true)
    expect(c.hit).toBeUndefined()
  })
})
