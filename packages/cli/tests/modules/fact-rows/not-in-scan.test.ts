/**
 * A Pro `scan` must not ask for the served fact-row lists: only the `agents` command does. The scan builds its request from
 * planModules() and requestFrameworks() over the real registry, so that is the path checked here.
 */
import { describe, expect, it } from 'vitest'
import { ROWS_TOKEN } from '../../../src/commands/agents-rows.js'
import { REGISTRY, planModules, requestFrameworks } from '../../../src/modules/index.js'

describe('scan request and the fact rows token', () => {
  it('the fact-rows module is not built and has no token', () => {
    const m = REGISTRY.find((x) => x.id === 'fact-rows')
    expect(m).toBeDefined()
    expect(m!.built).toBe(false)
    expect(m!.token).toBeUndefined()
  })

  it('no token in the registry is the fact-rows token', () => {
    expect(REGISTRY.flatMap((m) => (m.token ? [m.token] : []))).not.toContain(ROWS_TOKEN)
  })

  it('the frameworks a Pro scan sends do not carry the fact-rows token', () => {
    const plan = planModules({ env: {} })
    const sent = requestFrameworks(plan, ['generic', 'nextjs'])
    expect(sent).toEqual(expect.arrayContaining(['generic', 'nextjs']))
    expect(sent.join(' ')).not.toContain(ROWS_TOKEN)
    expect(sent.join(' ')).not.toContain('fact-rows')
  })
})
