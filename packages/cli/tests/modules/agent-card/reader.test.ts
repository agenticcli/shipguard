import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fsReader } from '../../../src/modules/agent-card/reader.js'
import * as reach from '../../../src/modules/agent-card/reach.js'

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
