/**
 * The human scan screen with the agent-setup block: the change line on top of the facts, after the plan lines; no block, no
 * line, no difference at all when the agent-inventory module is not on.
 */
import { describe, expect, it } from 'vitest'
import { renderScanScreen } from '../../src/core/render.js'
import { result } from './_fixtures.js'

const base = { elapsedMs: 200, strict: false, generalRuleCount: 36 }
const CHANGE = 'Agent setup changed since the last scan: new: MCP server "files" (project, .mcp.json).'
const LINES = ['Agent setup in this project: 0 skills, 0 plugins, 1 MCP server in 1 MCP file, 0 settings files, 0 instruction files.', 'MCP servers: "files" (project, .mcp.json)']

describe('agent setup on the scan screen', () => {
  it('prints the change line first, then the facts lines', () => {
    const out = renderScanScreen({ ...base, result: result([]), agentSetup: { change: CHANGE, lines: LINES } }).split('\n')
    const at = out.indexOf(CHANGE)
    expect(at).toBeGreaterThan(0)
    expect(out.slice(at, at + 3)).toEqual([CHANGE, ...LINES])
  })

  it('without a change it prints the facts lines only', () => {
    const out = renderScanScreen({ ...base, result: result([]), agentSetup: { change: null, lines: LINES } })
    expect(out).toContain(LINES[0])
    expect(out).not.toContain('Agent setup changed')
  })

  it('the verdict stays on line 1', () => {
    const out = renderScanScreen({ ...base, result: result([]), agentSetup: { change: CHANGE, lines: LINES } })
    expect(out.split('\n')[0]).not.toContain('Agent setup')
  })

  it('with no agentSetup input the screen is exactly what it was', () => {
    const plain = renderScanScreen({ ...base, result: result([]) })
    expect(renderScanScreen({ ...base, result: result([]), agentSetup: undefined })).toBe(plain)
    expect(plain).not.toContain('Agent setup')
  })
})
