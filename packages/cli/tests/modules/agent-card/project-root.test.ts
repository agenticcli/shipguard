/**
 * The project root is the nearest parent folder holding a `.git` entry (else the current folder). Run from a nested folder, the
 * project files, the project tool-server file and the lock key come from that root. Planted fixtures only.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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
})
