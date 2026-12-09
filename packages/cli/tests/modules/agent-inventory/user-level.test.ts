/** WP-30: the user-level collector on a fake HOME: hand count, names, symlinks, sizes, caps, odd files, determinism. */
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { acceptVirtualFiles, newVirtualBudget } from '../../../src/modules/virtual-path.js'
import { collectUserLevelFiles, MAX_ITEMS_PER_KIND } from '../../../src/modules/agent-inventory/user-level.js'
import { MAX_ITEM_BYTES } from '../../../src/modules/agent-inventory/read.js'
import { FAKE_GH_TOKEN, FAKE_NPM_TOKEN, put, putAll, tmp } from './fixtures.js'

let home: string
let outside: string
beforeEach(() => {
  home = tmp('home')
  outside = tmp('outside')
})
afterEach(() => {
  rmSync(home, { recursive: true, force: true })
  rmSync(outside, { recursive: true, force: true })
})

const PATH_RE = /^@agent-home\/(settings-json|settings-toml|skill-md|plugin-json|mcp-json|claude-json|npmrc)\/[1-9][0-9]*$/

function hand(): void {
  putAll(home, {
    '.claude/settings.json': `{"env":{"API_KEY":"${FAKE_GH_TOKEN}"},"hooks":{}}`,
    '.claude/settings.local.json': '{}',
    '.claude/skills/alpha/SKILL.md': '# alpha',
    '.claude/skills/beta/SKILL.md': '# beta',
    '.claude/skills/not-a-skill/readme.md': 'no SKILL.md here',
    '.claude/plugins/cache/mkt/p1/1.0.0/.claude-plugin/plugin.json': '{"name":"p1"}',
    '.codex/config.toml': '[mcp_servers.one]\ncommand = "npx"\n[mcp_servers.two]\ncommand = "uvx"\n',
    '.codex/skills/gamma/SKILL.md': '# gamma',
    '.cursor/mcp.json': '{"mcpServers":{"c1":{"command":"x"}}}',
    '.cursor/hooks.json': '{}',
    '.config/claude/settings.json': '{}',
    '.claude.json': JSON.stringify({ mcpServers: { u1: { command: 'npx', args: ['-y', 'pkg'] }, u2: { url: 'https://m.example/x' } }, history: ['private'] }),
    '.npmrc': `//registry.npmjs.org/:_authToken=${FAKE_NPM_TOKEN}\nregistry=https://npm.corp.example/\n`,
  })
}

describe('hand count', () => {
  it('counts every settings file, skill, plugin, MCP file and server, including user-level MCP servers', () => {
    hand()
    const r = collectUserLevelFiles(home)
    expect(r.counts).toEqual({ settings: 5, skills: 3, plugins: 1, mcpFiles: 1, mcpServers: 5, instructions: 0 })
    expect(r.npmrc).toEqual({ present: true, registryOverride: true, tokenLine: true, insecure: false })
    expect(r.skipped).toEqual({ symlinks: 0, tooLarge: 0, unreadable: 0, unparsed: 0, partlyRead: 0, partlyReadTables: 0, overCap: 0 })
  })

  it('a missing home folder is an empty inventory, not an error', () => {
    const r = collectUserLevelFiles(join(home, 'nothing-here'))
    expect(r.files).toEqual([])
    expect(r.counts).toEqual({ settings: 0, skills: 0, plugins: 0, mcpFiles: 0, mcpServers: 0, instructions: 0 })
    expect(r.npmrc.present).toBe(false)
  })
})

describe('virtual paths carry no home path and no item name', () => {
  it('every path is @agent-home/<fixed kind>/<n>, and the seam accepts every file', () => {
    hand()
    put(home, '.claude/skills/@pkg/SKILL.md', 'x') // a folder NAMED like a virtual prefix is just an item
    put(home, '.claude/skills/docs/SKILL.md', 'x')
    put(home, '.claude/skills/__tests__/SKILL.md', 'x')
    const { files } = collectUserLevelFiles(home)
    expect(files.length).toBeGreaterThan(8)
    for (const f of files) {
      expect(f.path).toBe(f.relativePath)
      expect(f.relativePath).toMatch(PATH_RE)
    }
    expect(acceptVirtualFiles('agent-inventory', files, newVirtualBudget())).toHaveLength(files.length)
    const joined = files.map((f) => f.relativePath).join('\n')
    for (const name of ['alpha', 'beta', 'gamma', 'docs', '__tests__', 'p1', home, '.claude', 'someone']) expect(joined, name).not.toContain(name)
  })

  it('the same input gives the same output twice (pure, deterministic order)', () => {
    hand()
    const a = collectUserLevelFiles(home)
    const b = collectUserLevelFiles(home)
    expect(b).toEqual(a)
  })
})

describe('what enters the scan is masked', () => {
  it('no token from settings, ~/.claude.json or ~/.npmrc reaches any file text; the home path is hidden', () => {
    hand()
    put(home, '.claude/settings.local.json', `{"path":"${home}/x"}`)
    const text = collectUserLevelFiles(home).files.map((f) => f.content).join('\n')
    for (const secret of [FAKE_GH_TOKEN, FAKE_NPM_TOKEN, 'private', home]) expect(text, secret).not.toContain(secret)
    expect(text).toContain('token-line-present=true')
  })
})

describe('symlinks are never followed', () => {
  it('a symlinked settings file, skill folder, skill file, plugins folder and whole root are counted as skipped and not read', () => {
    writeFileSync(join(outside, 'secret.json'), `{"mcpServers":{"leak":{"command":"${FAKE_GH_TOKEN}"}}}`)
    mkdirSync(join(outside, 'skill'), { recursive: true })
    writeFileSync(join(outside, 'skill', 'SKILL.md'), `# leaked ${FAKE_GH_TOKEN}`)
    mkdirSync(join(home, '.claude/skills'), { recursive: true })
    symlinkSync(join(outside, 'secret.json'), join(home, '.claude/settings.json'))
    symlinkSync(join(outside, 'skill'), join(home, '.claude/skills/linked'))
    mkdirSync(join(home, '.claude/skills/real'), { recursive: true })
    symlinkSync(join(outside, 'skill', 'SKILL.md'), join(home, '.claude/skills/real/SKILL.md'))
    symlinkSync(outside, join(home, '.claude/plugins'))
    symlinkSync(outside, join(home, '.codex'))
    symlinkSync(join(outside, 'secret.json'), join(home, '.claude.json'))
    symlinkSync(join(outside, 'secret.json'), join(home, '.npmrc'))
    const r = collectUserLevelFiles(home)
    expect(r.counts).toEqual({ settings: 0, skills: 0, plugins: 0, mcpFiles: 0, mcpServers: 0, instructions: 0 })
    expect(r.files).toEqual([])
    expect(r.skipped.symlinks).toBe(7)
  })
})

describe('size caps and odd files', () => {
  it('a file over the cap is counted as a file, not read, and does not crash', () => {
    put(home, '.claude/settings.json', '{"a":"' + 'x'.repeat(MAX_ITEM_BYTES) + '"}')
    const r = collectUserLevelFiles(home)
    expect(r.counts.settings).toBe(1)
    expect(r.skipped.tooLarge).toBe(1)
    expect(r.files).toEqual([])
  })

  it('a huge ~/.claude.json is not read (counted as too large), never a crash', () => {
    put(home, '.claude.json', '{"mcpServers":{},"history":"' + 'x'.repeat(17 * 1024 * 1024) + '"}')
    const r = collectUserLevelFiles(home)
    expect(r.skipped.tooLarge).toBe(1)
    expect(r.counts.mcpServers).toBe(0)
  })

  it('a file that is not valid text is skipped and counted, not garbled into the scan', () => {
    writeFileSync(join(home, '.npmrc'), Buffer.from([0xff, 0xfe, 0x00, 0x80]))
    mkdirSync(join(home, '.claude/skills/bin'), { recursive: true })
    writeFileSync(join(home, '.claude/skills/bin/SKILL.md'), Buffer.from([0xc3, 0x28]))
    const r = collectUserLevelFiles(home)
    expect(r.skipped.unreadable).toBe(2)
    expect(r.files).toEqual([])
  })

  it('a FIFO where a file should be does not hang and is skipped', () => {
    mkdirSync(join(home, '.claude'), { recursive: true })
    execFileSync('mkfifo', [join(home, '.claude/settings.json')])
    const r = collectUserLevelFiles(home)
    expect(r.skipped.unreadable).toBe(1)
    expect(r.counts.settings).toBe(0)
  })

  it('a bad ~/.claude.json and a bad user-level MCP file are "unparsed", not zero servers', () => {
    put(home, '.claude.json', '{oops')
    put(home, '.cursor/mcp.json', '[1]')
    const r = collectUserLevelFiles(home)
    expect(r.skipped.unparsed).toBe(2)
  })

  it('more items than the per-kind cap are all counted, only the cap is handed to the rules, and it is said', () => {
    for (let i = 0; i < MAX_ITEMS_PER_KIND + 20; i++) put(home, `.claude/skills/s${i}/SKILL.md`, '# s')
    const r = collectUserLevelFiles(home)
    expect(r.counts.skills).toBe(MAX_ITEMS_PER_KIND + 20)
    expect(r.files.filter((f) => f.relativePath.startsWith('@agent-home/skill-md/'))).toHaveLength(MAX_ITEMS_PER_KIND)
    expect(r.skipped.overCap).toBe(20)
  })

  it('a plugin folder tree deeper than the walk limit is not followed to the end', () => {
    put(home, `.claude/plugins/${'d/'.repeat(12)}.claude-plugin/plugin.json`, '{}')
    expect(collectUserLevelFiles(home).counts.plugins).toBe(0)
  })
})
