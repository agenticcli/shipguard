/**
 * Tool servers the person set up in their own home folder: read only with the yes, fed through the same launch checks as the
 * project's servers, and carried into the setup lock facts with the place they were declared. Planted fixtures only.
 */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ReachReader } from '../../../src/modules/agent-card/axes.js'
import { gatherReach } from '../../../src/modules/agent-card/reach-input.js'
import { fsReader } from '../../../src/modules/agent-card/reader.js'
import { buildReport } from '../../../src/modules/report/index.js'

let root: string
let home: string
let proj: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'homesrv-'))
  home = join(root, 'home')
  proj = join(root, 'proj')
  mkdirSync(join(proj, '.claude'), { recursive: true })
  mkdirSync(join(home, '.claude'), { recursive: true })
  mkdirSync(join(home, '.codex'), { recursive: true })
  writeFileSync(join(proj, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
  writeFileSync(
    join(home, '.claude.json'),
    JSON.stringify({
      numStartups: 3,
      mcpServers: {
        floaty: { type: 'stdio', command: 'npx', args: ['-y', 'made-up-server'] },
        keyed: { type: 'stdio', command: 'npx', args: ['-y', 'other-server@1.2.3'], env: { MADE_UP_TOKEN: 'sk-made-up-0000000000000000' } },
      },
      projects: {
        [proj]: { mcpServers: { here: { type: 'http', url: 'https://example.invalid/mcp' } } },
        [join(root, 'other-project')]: { mcpServers: { elsewhere: { command: 'npx', args: ['-y', 'x'] } } },
      },
    }),
  )
  writeFileSync(join(home, '.codex', 'config.toml'), '[mcp_servers.cx]\ncommand = "uvx"\nargs = ["made-up-tool"]\n')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const free = (g: Awaited<ReturnType<typeof gatherReach>>) =>
  buildReport({ tier: 'free', localFacts: g.report.localFacts, doors: g.report.doors, keyFiles: g.report.keyFiles, changes: null, rows: null })

describe('user-level tool servers', () => {
  it('with a yes: both agents, user and local scope, other projects left out', async () => {
    const g = await gatherReach({ projectDir: proj, homeDir: home, consent: async () => true })
    const list = g.report.localFacts.servers.servers
    expect(list.map((s) => [s.name, s.scope, s.file]).sort()).toEqual([
      ['cx', 'user', '~/.codex/config.toml'],
      ['floaty', 'user', '~/.claude.json'],
      ['here', 'local', '~/.claude.json'],
      ['keyed', 'user', '~/.claude.json'],
    ])
    const by = (n: string) => list.find((s) => s.name === n)!
    // the same launch checks as the project's servers
    expect(by('floaty')).toMatchObject({ versionNotFixed: true, tokenTypedIn: false })
    expect(by('keyed')).toMatchObject({ versionNotFixed: false, tokenTypedIn: true })
    expect(by('cx')).toMatchObject({ versionNotFixed: true })
    expect(by('here')).toMatchObject({ versionNotFixed: false, launchUnknown: false })
    expect(g.report.localFacts.servers.read).toBe(true)
  })

  it('the report changes: findings name the servers and the home file', async () => {
    const without = free(await gatherReach({ projectDir: proj, homeDir: home, consent: async () => false }))
    const withYes = free(await gatherReach({ projectDir: proj, homeDir: home, consent: async () => true }))
    expect(without.findings.some((f) => f.id.startsWith('servers.'))).toBe(false)
    const ids = withYes.findings.map((f) => f.id)
    expect(ids).toContain('servers.version-not-fixed')
    expect(ids).toContain('servers.token-typed-in')
    const v = withYes.findings.find((f) => f.id === 'servers.version-not-fixed')!
    expect(v.title).toContain('floaty')
    expect(JSON.stringify(withYes)).not.toContain('sk-made-up')
  })

  it('the lock facts carry them, with the project scope kept apart', async () => {
    writeFileSync(join(proj, '.mcp.json'), JSON.stringify({ mcpServers: { floaty: { command: 'npx', args: ['-y', 'made-up-server@2.0.0'] } } }))
    const g = await gatherReach({ projectDir: proj, homeDir: home, consent: async () => true })
    const claude = g.setup.agents.find((a) => a.id === 'claude-code')!
    expect(claude.servers.map((s) => `${s.scope}:${s.name}`).sort()).toEqual(['project:floaty', 'user:floaty', 'user:here', 'user:keyed'])
    expect(claude.servers.find((s) => s.scope === 'user' && s.name === 'keyed')!.secrets).toEqual([{ name: 'MADE_UP_TOKEN', form: 'literal' }])
    // the project's own server is unchanged by the home one of the same name
    expect(claude.servers.find((s) => s.scope === 'project')!.pinned).toBe('exact')
    const codex = g.setup.agents.find((a) => a.id === 'codex')!
    expect(codex.servers.map((s) => `${s.scope}:${s.name}`)).toEqual(['user:cx'])
  })

  it('a home file that cannot be understood is listed, never counted as no servers', async () => {
    writeFileSync(join(home, '.claude.json'), '{ not json')
    const g = await gatherReach({ projectDir: proj, homeDir: home, consent: async () => true })
    expect(g.report.localFacts.servers.unreadable).toContain('~/.claude.json')
    expect(g.report.localFacts.servers.read).toBe(false)
    expect(g.rowFacts(null).agents.length).toBeGreaterThan(0)
  })

  it('a linked ~/.claude.json is not followed', async () => {
    const real = join(root, 'real.json')
    writeFileSync(real, JSON.stringify({ mcpServers: { sneaky: { command: 'npx', args: ['x'] } } }))
    rmSync(join(home, '.claude.json'))
    symlinkSync(real, join(home, '.claude.json'))
    const g = await gatherReach({ projectDir: proj, homeDir: home, consent: async () => true })
    expect(g.report.localFacts.servers.servers.map((s) => s.name)).not.toContain('sneaky')
    expect(g.report.localFacts.servers.unreadable).toContain('~/.claude.json')
  })

  it('a large ~/.claude.json goes through the large-file reader', async () => {
    const asked: string[] = []
    const reader: ReachReader = { ...fsReader, readLarge: (p) => (asked.push(p), fsReader.readLarge!(p)) }
    await gatherReach({ projectDir: proj, homeDir: home, consent: async () => true, reader })
    expect(asked).toEqual([join(home, '.claude.json')])
  })

  it('without a yes nothing in the home folder is opened, large reader included', async () => {
    const asked: string[] = []
    const note = (p: string): string => (asked.push(p), p)
    const reader: ReachReader = {
      readText: (p) => fsReader.readText(note(p)),
      readLarge: (p) => fsReader.readLarge!(note(p)),
      readLink: (p) => fsReader.readLink(note(p)),
      pathKind: (p) => fsReader.pathKind(note(p)),
      listDir: (p) => fsReader.listDir!(note(p)),
    }
    const g = await gatherReach({ projectDir: proj, homeDir: home, consent: async () => false, reader })
    // Inside the project, or the existence check of a `.git` entry on a folder above it (to find the project root).
    for (const p of asked) expect(p === proj || p.startsWith(`${proj}/`) || (p.endsWith('/.git') && `${proj}/`.startsWith(p.slice(0, -4))), p).toBe(true)
    expect(g.report.localFacts.servers.servers).toEqual([])
    expect(g.report.localFacts.servers.unreadable).toEqual([])
  })
})
