/** Free tool server check over agent facts. */
import { describe, expect, it } from 'vitest'
import { FREE_MCP } from '../../../../src/modules/report/free/mcp.js'

const run = (value?: string) => FREE_MCP.map((c) => c(value === undefined ? [] : [{ kind: 'fact', key: 'mcp.tools.wildcard-approval', value }]))[0]!

describe('servers.wildcard-approval', () => {
  it('no fact: not run', () => {
    expect(run()).toMatchObject({ id: 'servers.wildcard-approval', ran: false, reason: 'skipped: fact not read' })
  })
  it('true: a hit with a display path', () => {
    const r = run('true')
    expect(r.ran).toBe(true)
    expect(r.hit).toMatchObject({ severity: 'high', evidence: { path: '.claude/settings.json' } })
  })
  it('false: ran, no hit', () => {
    const r = run('false')
    expect(r.ran).toBe(true)
    expect(r.hit).toBeUndefined()
  })
})
