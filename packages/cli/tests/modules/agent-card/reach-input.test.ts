import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { runAgents } from '../../../src/commands/agents.js'
import { gatherReach, projectAdds, projectPlugins, scanAgentBlock } from '../../../src/modules/agent-card/reach-input.js'
import { orderScanOutput, printable } from '../../../src/modules/agent-card/screen.js'
import { fsReader } from '../../../src/modules/agent-card/reader.js'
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

  it('the screen is 46 columns at most and prints nothing about a setup that was never approved', async () => {
    const out = await runAgents({}, { projectDir: proj, homeDir: home, consent: async () => false, lockDir: join(root, 'lock') })
    expect(out.lines.every((l) => l.length <= 46)).toBe(true)
    expect(out.lines.join('\n')).not.toContain('since you approved')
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
      expect(out.lines.join('\n')).not.toMatch(/Claude Code|Codex/)
      expect(out.gathered?.reach.agents).toEqual([])
    } finally {
      rmSync(empty, { recursive: true, force: true })
    }
  })

  it('finds no key files in a project that has none, and says the project only was checked', async () => {
    const out = await runAgents({ json: true }, { projectDir: proj, homeDir: home, consent: async () => false, lockDir: join(root, 'lock') })
    const j = out.json as { keyFiles: { names: string[] }; homeFolder: { read: boolean } }
    expect(j.keyFiles.names).toEqual([])
    expect(j.homeFolder.read).toBe(false)
  })

  it('shows control characters from a rule as text and hides token-like runs', () => {
    const t = printable('Bash(\u001b[2Jx) sk0123456789abcdefghijklmnop12')
    expect(t).not.toContain('\u001b')
    expect(t).toContain('\\x1b')
    expect(t).toContain('<hidden>')
  })
})

describe('plugins the project switches on', () => {
  const put = (name: string, body: string): void => writeFileSync(join(proj, '.claude', name), body)

  it('reads enabledPlugins entries set to true and ignores false ones', () => {
    put('settings.json', JSON.stringify({ enabledPlugins: { 'acme-tools@acme': true, 'old@acme': false } }))
    put('settings.local.json', JSON.stringify({ enabledPlugins: { 'lint@acme': true } }))
    expect(projectPlugins(fsReader, proj)).toEqual({ state: 'enabled', count: 2, names: ['acme-tools@acme', 'lint@acme'] })
  })

  it('is none only when the files were read and enable nothing', () => {
    expect(projectPlugins(fsReader, proj).state).toBe('none')
    put('settings.json', JSON.stringify({ enabledPlugins: { 'old@acme': false } }))
    expect(projectPlugins(fsReader, proj).state).toBe('none')
  })

  it('an unreadable or unknown shape is not-read, never none', () => {
    put('settings.json', '{ not json')
    expect(projectPlugins(fsReader, proj).state).toBe('not-read')
    put('settings.json', JSON.stringify({ enabledPlugins: ['acme@acme'] }))
    expect(projectPlugins(fsReader, proj).state).toBe('not-read')
    put('settings.json', JSON.stringify({ enabledPlugins: { 'acme@acme': 'maybe' } }))
    expect(projectPlugins(fsReader, proj).state).toBe('not-read')
  })

  it('never prints a key that is not a plain name@marketplace', () => {
    put('settings.json', JSON.stringify({ enabledPlugins: { 'evil\u001b[2J@x': true } }))
    expect(projectPlugins(fsReader, proj)).toEqual({ state: 'enabled', count: 1, names: [] })
  })

  it('the agents screen and the scan block say they were not read, never "adds no"', async () => {
    rmSync(join(proj, '.mcp.json'))
    put('settings.json', JSON.stringify({ enabledPlugins: { 'acme-tools@acme': true } }))
    const block = (await scanAgentBlock(proj, home, { stored: () => false })).join('\n')
    expect(block).toContain('acme-tools@acme')
    expect(block).not.toContain('adds no tool servers or hooks')
    const out = await runAgents({}, { projectDir: proj, homeDir: home, consent: async () => false, lockDir: join(root, 'lock') })
    expect(out.lines.join('\n')).not.toContain('adds no tool servers or hooks')
  })

  it('a project with only plugins still gets the scan block', async () => {
    const only = mkdtempSync(join(tmpdir(), 'reach-plugins-'))
    try {
      mkdirSync(join(only, '.claude'), { recursive: true })
      writeFileSync(join(only, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'a@b': true } }))
      expect((await scanAgentBlock(only, home, { stored: () => false })).length).toBeGreaterThan(0)
    } finally {
      rmSync(only, { recursive: true, force: true })
    }
  })
})

describe('what the project adds: unreadable is "not judged", never zero', () => {
  const only = (setup: (dir: string) => void): { dir: string; done: () => void } => {
    const dir = mkdtempSync(join(tmpdir(), 'reach-adds-'))
    mkdirSync(join(dir, '.claude'), { recursive: true })
    mkdirSync(join(dir, '.codex'), { recursive: true })
    setup(dir)
    return { dir, done: () => rmSync(dir, { recursive: true, force: true }) }
  }

  it('an .mcp.json that is not JSON, and a settings file that is not JSON, are listed as not judged', async () => {
    const t = only((d) => {
      writeFileSync(join(d, '.mcp.json'), '{ not json')
      writeFileSync(join(d, '.claude', 'settings.json'), '[1,2]')
    })
    try {
      expect(projectAdds(fsReader, t.dir)).toEqual({ servers: 0, hooks: 0, notJudged: ['.mcp.json', '.claude/settings.json'] })
      const block = (await scanAgentBlock(t.dir, home, { stored: () => false })).join('\n')
      expect(block).not.toContain('adds no tool servers or hooks')
      expect(block.replace(/\s+/g, ' ')).toContain('Not judged, because a file could not be read or is not understood: .mcp.json, .claude/settings.json')
    } finally {
      t.done()
    }
  })

  it('an oversized or linked file is not judged', () => {
    const t = only((d) => {
      writeFileSync(join(d, '.mcp.json'), `{"mcpServers":{"a":{"x":"${'y'.repeat(300_000)}"}}}`)
      symlinkSync(join(d, '.mcp.json'), join(d, '.claude', 'settings.local.json'))
    })
    try {
      expect(projectAdds(fsReader, t.dir)).toEqual({ servers: 0, hooks: 0, notJudged: ['.mcp.json', '.claude/settings.local.json'] })
    } finally {
      t.done()
    }
  })

  it('a wrong shape (mcpServers or hooks that is not an object) is not judged', () => {
    const t = only((d) => {
      writeFileSync(join(d, '.mcp.json'), JSON.stringify({ mcpServers: ['a'] }))
      writeFileSync(join(d, '.claude', 'settings.json'), JSON.stringify({ hooks: 'x' }))
    })
    try {
      expect(projectAdds(fsReader, t.dir).notJudged).toEqual(['.mcp.json', '.claude/settings.json'])
    } finally {
      t.done()
    }
  })

  it('files that are all absent, or read and empty, add nothing and are judged', () => {
    const t = only((d) => writeFileSync(join(d, '.mcp.json'), JSON.stringify({ mcpServers: {} })))
    try {
      expect(projectAdds(fsReader, t.dir)).toEqual({ servers: 0, hooks: 0, notJudged: [] })
    } finally {
      t.done()
    }
  })

  it('counts hooks in settings.local.json too', () => {
    const t = only((d) => {
      writeFileSync(join(d, '.claude', 'settings.json'), JSON.stringify({ hooks: { PreToolUse: [] } }))
      writeFileSync(join(d, '.claude', 'settings.local.json'), JSON.stringify({ hooks: { Stop: [], PostToolUse: [] } }))
    })
    try {
      expect(projectAdds(fsReader, t.dir)).toEqual({ servers: 0, hooks: 3, notJudged: [] })
    } finally {
      t.done()
    }
  })

  it('counts Codex project tool servers and hooks, and does not judge a Codex file it cannot parse', () => {
    const t = only((d) => writeFileSync(join(d, '.codex', 'config.toml'), '[mcp_servers.docs]\ncommand = "x"\n[mcp_servers.db]\ncommand = "y"\n[hooks]\nstop = "z"\n'))
    try {
      expect(projectAdds(fsReader, t.dir)).toEqual({ servers: 2, hooks: 1, notJudged: [] })
    } finally {
      t.done()
    }
    const bad = only((d) => writeFileSync(join(d, '.codex', 'config.toml'), 'this = = nope [['))
    try {
      expect(projectAdds(fsReader, bad.dir)).toEqual({ servers: 0, hooks: 0, notJudged: ['.codex/config.toml'] })
    } finally {
      bad.done()
    }
  })
})

describe('--json says whether the home folder was read', () => {
  it('names the refusal and its reason', async () => {
    const off = await runAgents({ json: true }, { projectDir: proj, homeDir: home, consent: async () => false, lockDir: join(root, 'lock') })
    expect((off.json as { homeFolder: unknown }).homeFolder).toEqual({ read: false, reason: 'no-consent', notRead: ['home folder settings', 'home key files', 'doors between agents'] })
    const on = await runAgents({ json: true }, { projectDir: proj, homeDir: home, consent: async () => true, lockDir: join(root, 'lock') })
    expect((on.json as { homeFolder: unknown }).homeFolder).toEqual({ read: true })
  })
})
