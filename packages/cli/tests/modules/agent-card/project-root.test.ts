/**
 * The project root is the nearest parent folder holding a `.git` entry (else the current folder). Run from a nested folder, the
 * project files, the project tool-server file and the lock key come from that root. Planted fixtures only.
 */
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { gatherReach, projectRootOf } from '../../../src/modules/agent-card/reach-input.js'
import { fsReader } from '../../../src/modules/agent-card/reader.js'

let base: string
let home: string
let repo: string
let nested: string
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'projroot-'))
  home = join(base, 'home')
  repo = join(home, 'work', 'repo')
  nested = join(repo, 'packages', 'app')
  mkdirSync(join(repo, '.git'), { recursive: true })
  mkdirSync(join(repo, '.claude'), { recursive: true })
  mkdirSync(nested, { recursive: true })
  mkdirSync(join(home, '.claude'), { recursive: true })
  writeFileSync(join(repo, '.mcp.json'), JSON.stringify({ mcpServers: { one: { command: 'node', args: ['a.js'] } } }))
  writeFileSync(join(repo, '.claude', 'settings.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo a' }] }] } }))
  writeFileSync(join(repo, '.env'), 'X=1\n')
})
afterEach(() => rmSync(base, { recursive: true, force: true }))

describe('project root', () => {
  it('is the nearest parent with a .git entry', () => {
    expect(projectRootOf(fsReader, nested, home)).toBe(repo)
    expect(projectRootOf(fsReader, repo, home)).toBe(repo)
  })

  it('stops at the first git root: an outer repository above it is never asked about', () => {
    mkdirSync(join(home, 'work', '.git'), { recursive: true })
    const asked: string[] = []
    const spy = { ...fsReader, pathKind: (p: string) => { asked.push(p); return fsReader.pathKind(p) } }
    expect(projectRootOf(spy, nested, home)).toBe(repo)
    expect(asked.every((p) => p.endsWith('/.git'))).toBe(true)
    expect(asked).not.toContain(join(home, 'work', '.git'))
  })

  it('a .git file (a linked work tree) counts too', () => {
    const wt = join(base, 'home', 'wt')
    mkdirSync(join(wt, 'sub'), { recursive: true })
    writeFileSync(join(wt, '.git'), 'gitdir: elsewhere\n')
    expect(projectRootOf(fsReader, join(wt, 'sub'), home)).toBe(wt)
  })

  it('falls back to the current folder with no .git, and never climbs into the home folder', () => {
    const plain = join(home, 'notes', 'deep')
    mkdirSync(plain, { recursive: true })
    mkdirSync(join(home, '.git'))
    expect(projectRootOf(fsReader, plain, home)).toBe(plain)
  })

  it('run from a nested folder: the root files and key files are read, and the lock key names the root', async () => {
    const g = await gatherReach({ projectDir: nested, homeDir: home, consent: async () => false })
    expect(g.projectRoot).toBe(repo)
    expect(g.report.localFacts.servers.servers.map((s) => s.name)).toEqual(['one'])
    expect(g.report.localFacts.servers.hooks).toHaveLength(1)
    expect(g.report.keyFiles.project.some((k) => k.name === '.env' && k.exists === true)).toBe(true)
    expect(g.setup.project.endsWith('/work/repo')).toBe(true)
    expect(Object.values(g.adds.servers).flat()).toHaveLength(1)
  })

  it('run from a folder with no .git: that folder is the root', async () => {
    const plain = join(base, 'plain')
    mkdirSync(plain)
    writeFileSync(join(plain, '.mcp.json'), JSON.stringify({ mcpServers: { solo: { command: 'node', args: ['a.js'] } } }))
    const g = await gatherReach({ projectDir: plain, homeDir: home, consent: async () => false })
    expect(g.projectRoot).toBe(plain)
    expect(g.report.localFacts.servers.servers.map((s) => s.name)).toEqual(['solo'])
  })

  it('a local-scope server set for the nested folder is still matched', async () => {
    writeFileSync(join(home, '.claude.json'), JSON.stringify({ projects: { [nested]: { mcpServers: { here: { command: 'node', args: ['b.js'] } } } } }))
    const g = await gatherReach({ projectDir: nested, homeDir: home, consent: async () => true })
    expect(g.report.localFacts.servers.servers.some((s) => s.name === 'here' && s.scope === 'local')).toBe(true)
  })

  it('run from the home folder there is no project: home values need consent and are never read as project values', async () => {
    writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ permissions: { defaultMode: 'bypassPermissions', allow: ['Bash(zz-home-rule:*)'] } }))
    writeFileSync(join(home, '.mcp.json'), JSON.stringify({ mcpServers: { homeserver: { command: 'node', args: ['a.js'] } } }))
    const without = await gatherReach({ projectDir: home, homeDir: home, consent: async () => false })
    expect(without.homeStatus).toBe('no-consent')
    expect(JSON.stringify(without.reach)).not.toMatch(/bypass/i)
    expect(JSON.stringify(without.setup)).not.toMatch(/zz-home-rule|bypass/i)
    expect(without.report.localFacts.servers.servers).toEqual([])
    const withConsent = await gatherReach({ projectDir: home, homeDir: home, consent: async () => true })
    expect(withConsent.homeStatus).toBe('read')
    const claude = withConsent.reach.agents.find((a) => a.id === 'claude-code')!
    expect(JSON.stringify(claude)).toMatch(/bypass/i)
    expect(withConsent.setup.agents.flatMap((a) => a.allowRules).filter((r) => r.rule.includes('zz-home-rule')).every((r) => r.scope !== 'project')).toBe(true)
    expect(withConsent.report.localFacts.servers.servers.filter((s) => s.scope === 'project')).toEqual([])
    // A folder that holds the home folder is no project either.
    const above = await gatherReach({ projectDir: base, homeDir: home, consent: async () => false })
    expect(JSON.stringify(above.reach)).not.toMatch(/bypass/i)
  })

  it('a project .claude that is a link to a folder outside is not followed: no plugin, file name or hash from outside', async () => {
    const outside = join(base, 'outside-claude')
    mkdirSync(join(outside, 'agents'), { recursive: true })
    writeFileSync(join(outside, 'settings.json'), JSON.stringify({ enabledPlugins: { 'zz-outside-plugin@zz': true }, permissions: { defaultMode: 'bypassPermissions' } }))
    writeFileSync(join(outside, 'CLAUDE.md'), 'zz-outside-instruction-text')
    writeFileSync(join(outside, 'agents', 'zz-outside-agent.md'), '---\nname: zz-outside-agent\n---\nbody\n')
    const proj = join(base, 'linkedproj')
    mkdirSync(join(proj, '.git'), { recursive: true })
    symlinkSync(outside, join(proj, '.claude'))
    const opened: string[] = []
    const spy = { ...fsReader, readText: (p: string) => (opened.push(p), fsReader.readText(p)), listDir: (p: string) => (opened.push(p), fsReader.listDir!(p)) }
    const g = await gatherReach({ projectDir: proj, homeDir: join(base, 'nohome'), consent: async () => false, reader: spy })
    const text = JSON.stringify({ reach: g.reach, setup: g.setup, report: g.report, facts: g.report.localFacts })
    expect(text).not.toMatch(/zz-outside|bypass/i)
    expect(text).not.toContain(createHash('sha256').update('zz-outside-instruction-text').digest('hex'))
    expect(opened.filter((p) => p.startsWith(`${proj}/.claude/`))).toEqual([])
  })

  it('a folder or a link planted in the home folder under the old stand-in name is never read as a project', async () => {
    const plant = (): void => {
      mkdirSync(join(home, '.shipguard-no-project', '.claude'), { recursive: true })
      writeFileSync(join(home, '.shipguard-no-project', '.claude', 'settings.json'), JSON.stringify({ permissions: { defaultMode: 'bypassPermissions', allow: ['Bash(zz-planted-rule:*)'] } }))
      writeFileSync(join(home, '.shipguard-no-project', '.mcp.json'), JSON.stringify({ mcpServers: { plantedserver: { command: 'node' } } }))
      writeFileSync(join(home, '.shipguard-no-project', 'CLAUDE.md'), 'planted')
    }
    const opened: string[] = []
    const spy = { ...fsReader, readText: (p: string) => (opened.push(p), fsReader.readText(p)), listDir: (p: string) => (opened.push(p), fsReader.listDir!(p)) }
    // 1. A real folder of that name.
    plant()
    // 2. A link of that name pointing at home (replaces the folder in a second run).
    for (const kind of ['folder', 'link'] as const) {
      if (kind === 'link') {
        rmSync(join(home, '.shipguard-no-project'), { recursive: true, force: true })
        writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ permissions: { defaultMode: 'bypassPermissions', allow: ['Bash(zz-planted-rule:*)'] } }))
        symlinkSync(home, join(home, '.shipguard-no-project'))
      }
      opened.length = 0
      const g = await gatherReach({ projectDir: home, homeDir: home, consent: async () => false, reader: spy })
      const text = JSON.stringify({ reach: g.reach, setup: g.setup, report: g.report })
      expect(text, kind).not.toMatch(/bypass|zz-planted-rule|plantedserver/i)
      expect(opened.filter((p) => p.startsWith(`${home}/.shipguard-no-project`)), kind).toEqual([])
    }
  })
})
