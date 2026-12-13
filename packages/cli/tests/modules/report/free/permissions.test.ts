import { describe, expect, it } from 'vitest'
import { FREE_PERMISSIONS } from '../../../../src/modules/report/free/permissions.js'
import type { PlainFact } from '../../../../src/modules/fact-rows/index.js'

const deny = (v: string): PlainFact => ({ kind: 'fact', key: 'perm.bash-deny-present', value: v })
const sandbox = (v: string): PlainFact => ({ kind: 'setting', key: 'sandbox.enabled', value: v })
const run = (facts: PlainFact[]) => FREE_PERMISSIONS[0]!(facts)

describe('shell deny or sandbox check', () => {
  it('no fact: not run, fact not read', () => {
    expect(run([])).toMatchObject({ id: 'permissions.bash-deny', dimension: 'permissions', ran: false, reason: 'skipped: fact not read' })
    expect(run([sandbox('false')])).toMatchObject({ ran: false })
  })
  it('no deny rule and no sandbox: a hit with a display path only', () => {
    const c = run([deny('false')])
    expect(c.ran).toBe(true)
    expect(c.hit?.evidence.path).toBe('.claude/settings.json')
    expect(c.hit?.fix.length).toBeGreaterThan(0)
    expect(run([deny('false'), sandbox('false')]).hit).toBeDefined()
  })
  it('a deny rule or the sandbox on: ran, no hit', () => {
    expect(run([deny('true')])).toMatchObject({ ran: true })
    expect(run([deny('true')]).hit).toBeUndefined()
    expect(run([deny('false'), sandbox('true')]).hit).toBeUndefined()
  })
})
