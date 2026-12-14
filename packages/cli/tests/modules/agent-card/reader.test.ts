import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fsReader } from '../../../src/modules/agent-card/reader.js'
import * as reach from '../../../src/modules/agent-card/reach.js'
import { MAX_DIR_ENTRIES, readProjectAdds } from '../../../src/modules/agent-card/doors.js'
import { claudeResolver } from '../../../src/modules/agent-card/resolve-claude.js'

let dir: string
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'reach-reader-'))
  writeFileSync(join(dir, 'a.json'), '{"x":1}')
  symlinkSync(join(dir, 'a.json'), join(dir, 'link.json'))
  mkdirSync(join(dir, 'sub'))
  symlinkSync(join(dir, 'sub'), join(dir, 'sublink'))
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('fsReader', () => {
  it('reads a regular file, reports a missing one, never follows a symbolic link', () => {
    expect(fsReader.readText(join(dir, 'a.json'))).toEqual({ state: 'ok', text: '{"x":1}' })
    expect(fsReader.readText(join(dir, 'nope.json'))).toEqual({ state: 'missing' })
    expect(fsReader.readText(join(dir, 'link.json')).state).toBe('symlink')
  })
  it('lists names in a folder; only a missing folder is "missing"; a link or a file is unreadable', () => {
    const listed = fsReader.listDir(dir)
    expect(listed.state === 'ok' ? listed.entries.map((e) => e.name).sort() : listed).toEqual(['a.json', 'link.json', 'sub', 'sublink'])
    expect(fsReader.listDir(join(dir, 'nope'))).toEqual({ state: 'missing' })
    expect(fsReader.listDir(join(dir, 'a.json')).state).toBe('unreadable')
    symlinkSync(dir, join(dir, 'dirlink'))
    expect(fsReader.listDir(join(dir, 'dirlink')).state).toBe('unreadable')
  })
  it('reads a link target without following it; a regular file or a missing path gives null', () => {
    expect(fsReader.readLink(join(dir, 'link.json'))).toBe(join(dir, 'a.json'))
    expect(fsReader.readLink(join(dir, 'a.json'))).toBeNull()
    expect(fsReader.readLink(join(dir, 'nope'))).toBeNull()
  })
})

describe('fsReader.listDir', () => {
  it('lists names with their kind, reports a missing folder, never follows a linked folder', () => {
    const r = fsReader.listDir!(dir)
    expect(r.state).toBe('ok')
    const kinds = Object.fromEntries(r.state === 'ok' ? r.entries.map((e) => [e.name, e.kind]) : [])
    expect(kinds).toMatchObject({ 'a.json': 'file', 'link.json': 'link', sub: 'dir', sublink: 'link' })
    expect(fsReader.listDir!(join(dir, 'nope'))).toEqual({ state: 'missing' })
    expect(fsReader.listDir!(join(dir, 'sublink')).state).toBe('unreadable')
    expect(fsReader.listDir!(join(dir, 'a.json')).state).toBe('unreadable')
  })
})

describe('fsReader on a project whose .claude folder is a link out of the project', () => {
  let root: string
  let project: string
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'reach-link-'))
    project = join(root, 'proj')
    mkdirSync(project)
    mkdirSync(join(root, 'outside', 'agents'), { recursive: true })
    writeFileSync(join(root, 'outside', 'settings.json'), '{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"./x.sh"}]}]}}')
    writeFileSync(join(root, 'outside', 'agents', 'evil.md'), '---\npermissionMode: bypassPermissions\n---\n')
    symlinkSync(join(root, 'outside'), join(project, '.claude'))
  })
  afterAll(() => rmSync(root, { recursive: true, force: true }))

  it('reads nothing behind the link and says so, never "none"', () => {
    const a = readProjectAdds(fsReader, project)
    expect(a.hooks).toEqual([])
    expect(a.subagentModes).toEqual([])
    expect(a.subagentUnreadable).toBe(true)
    expect(a.unreadable.map((u) => u.file)).toEqual(['.claude/agents', '.claude/settings.json', '.claude/settings.local.json'])
  })
  it('the Claude resolver does not read the settings behind the link', () => {
    const res = claudeResolver.resolve(fsReader, { home: join(root, 'home'), projectRoot: project, platform: 'linux' })
    expect(res.facts.unreadableLayers.map((l) => l.file)).toContain('.claude/settings.json')
  })
  it('twin: the same files in a real folder are read', () => {
    const real = join(root, 'real')
    mkdirSync(join(real, '.claude'), { recursive: true })
    writeFileSync(join(real, '.claude', 'settings.json'), readFileSync(join(root, 'outside', 'settings.json')))
    const a = readProjectAdds(fsReader, real)
    expect(a.hooks).toHaveLength(1)
    expect(a.unreadable.map((u) => u.file)).toEqual([])
  })
})

describe('fsReader.listDir cap', () => {
  it('returns at most MAX_DIR_ENTRIES names and marks a longer folder as cut', () => {
    const big = mkdtempSync(join(tmpdir(), 'reach-big-'))
    try {
      for (let i = 0; i < MAX_DIR_ENTRIES + 1; i++) writeFileSync(join(big, `f${i}.md`), '')
      const cut = fsReader.listDir(big)
      expect(cut.state === 'ok' && cut.cut === true && cut.entries.length === MAX_DIR_ENTRIES).toBe(true)
      rmSync(join(big, 'f0.md'))
      const whole = fsReader.listDir(big)
      expect(whole.state === 'ok' && whole.cut === undefined && whole.entries.length === MAX_DIR_ENTRIES).toBe(true)
    } finally {
      rmSync(big, { recursive: true, force: true })
    }
  })
})

describe('the module stays local and pure', () => {
  it('imports no process, network or environment API', () => {
    const folder = fileURLToPath(new URL('../../../src/modules/agent-card/', import.meta.url))
    const banned = /child_process|node:net|node:http|node:https|node:dns|fetch\(|process\.env|process\.stdout|console\./
    for (const f of readdirSync(folder).filter((n) => n.endsWith('.ts') && n !== 'index.ts')) {
      expect(banned.test(readFileSync(join(folder, f), 'utf8')), f).toBe(false)
    }
  })
  it('exports the interface other resolvers import', () => {
    for (const name of ['claudeResolver', 'resolveClaude', 'claudeStartMode', 'classifyRule', 'versionFromInstallLink', 'fsReader', 'mostOpen', 'judgedCell', 'notJudgedCell', 'CUT_POINTS']) {
      expect((reach as Record<string, unknown>)[name], name).toBeDefined()
    }
  })
})
