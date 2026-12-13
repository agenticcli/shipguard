import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { runAgents } from '../../../src/commands/agents.js'
import { gatherReach, scanAgentBlock } from '../../../src/modules/agent-card/reach-input.js'
import { orderScanOutput, printable } from '../../../src/modules/agent-card/screen.js'
import { validateAgentReach } from './schema-check.js'

let root: string
let home: string
let proj: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'reach-'))
  home = join(root, 'home')
  proj = join(root, 'proj')
  mkdirSync(join(proj, '.claude'), { recursive: true })
  mkdirSync(join(home, '.claude'), { recursive: true })
  writeFileSync(join(proj, '.claude', 'settings.json'), JSON.stringify({ permissions: { allow: ['Bash(*)'] }, hooks: { PreToolUse: [] } }))
  writeFileSync(join(proj, '.mcp.json'), JSON.stringify({ mcpServers: { a: {}, b: {} } }))
  writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ permissions: { allow: ['Read'] } }))
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('agents wiring', () => {
  it('without a yes the home folder is not read and its cells are not judged', async () => {
    const g = await gatherReach({ projectDir: proj, homeDir: home, consent: async () => false })
    expect(g.homeStatus).toBe('no-consent')
    expect(g.reach.scope).toBe('project')
    expect(g.project.machine).toBe('not-read:no-consent')
    expect(g.project.allowRules).toEqual({ total: 1, runAnything: 1 })
    expect(g.project.projectAdds).toEqual({ servers: 2, hooks: 1 })
    expect(g.reach.agents.every((a) => Object.values(a.axes).every((c) => !c.judged))).toBe(true)
  })

  it('with a yes the home folder is read and the scope is machine', async () => {
    const g = await gatherReach({ projectDir: proj, homeDir: home, consent: async () => true })
    expect(g.homeStatus).toBe('read')
    expect(g.reach.scope).toBe('machine')
  })

  it('the --json body validates against the schema', async () => {
    const out = await runAgents({ json: true }, { projectDir: proj, homeDir: home, consent: async () => false, lockDir: join(root, 'lock') })
    expect(validateAgentReach((out.json as { agentReach: unknown }).agentReach)).toEqual([])
  })

  it('the screen is 46 columns at most and names the missing approval', async () => {
    const out = await runAgents({}, { projectDir: proj, homeDir: home, consent: async () => false, lockDir: join(root, 'lock') })
    expect(out.lines.every((l) => l.length <= 46)).toBe(true)
    expect(out.lines.join('\n')).toContain('no approved setup yet')
  })

  it('--what-it-reads lists paths and reads nothing', async () => {
    const out = await runAgents({ whatItReads: true }, {})
    expect(out.lines.join('\n')).toContain('never opens a file')
    expect(out.gathered).toBeNull()
  })

  it('the scan block prints above the result, and is empty for a project that adds nothing', async () => {
    const block = await scanAgentBlock(proj, home, { stored: () => false })
    expect(block.length).toBeGreaterThan(0)
    const lines = orderScanOutput({ header: [], block, result: ['RESULT'] })
    expect(lines.indexOf('RESULT')).toBeGreaterThan(lines.findIndex((l) => l.includes('AGENT SETUP')))
    const empty = mkdtempSync(join(tmpdir(), 'reach-empty-'))
    try {
      expect(await scanAgentBlock(empty, home, { stored: () => false })).toEqual([])
    } finally {
      rmSync(empty, { recursive: true, force: true })
    }
  })
})

describe('output safety', () => {
  it('the JSON carries no raw permission rule text', async () => {
    const out = await runAgents({ json: true }, { projectDir: proj, homeDir: home, consent: async () => true, lockDir: join(root, 'lock') })
    const text = JSON.stringify(out.json)
    expect(text).not.toContain('Bash(*)')
    expect(text).toMatch(/Bash\(rule [0-9a-f]{8}\)/)
  })
})

describe('installed agents and printable text', () => {
  it('a folder with no agent files gets no agent column', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'reach-none-'))
    try {
      const out = await runAgents({}, { projectDir: empty, homeDir: join(empty, 'h'), consent: async () => true, lockDir: join(empty, 'lock') })
      expect(out.lines.join('\n')).toContain('no coding agent settings were found')
      expect(out.gathered?.reach.agents).toEqual([])
    } finally {
      rmSync(empty, { recursive: true, force: true })
    }
  })

  it('says none found for key files, with what was checked', async () => {
    const out = await runAgents({}, { projectDir: proj, homeDir: home, consent: async () => false, lockDir: join(root, 'lock') })
    expect(out.lines.join('\n')).toContain('no key files found (project checked)')
  })

  it('shows control characters from a rule as text and hides token-like runs', () => {
    const t = printable('Bash(\u001b[2Jx) sk0123456789abcdefghijklmnop12')
    expect(t).not.toContain('\u001b')
    expect(t).toContain('\\x1b')
    expect(t).toContain('<hidden>')
  })
})
