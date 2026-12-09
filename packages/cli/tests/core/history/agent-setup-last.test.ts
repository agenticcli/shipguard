/**
 * The memory behind the change line (core/history/agent-setup-last.ts): the fact set of the last local scan, kept in
 * `.shipguard/agent-setup-last.json` of the REAL repo (for a hook run: the repo folder the gate handed its child, not the
 * temporary extraction). One small JSON file, so it works on every Node the package allows (no node:sqlite needed).
 */
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FactSet } from '../../../src/modules/agent-inventory/changes.js'
import { compareAndRecord, setupTarget, SETUP_FILE } from '../../../src/core/history/agent-setup-last.js'
import { extractCommit, removeExtraction } from '../../../src/core/gate-scan.js'
import { commitFile, cleanup, git, mkRepo } from '../../gate/gate-fixtures.js'

const dirs: string[] = []
const mk = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'sg-setup-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  cleanup()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const counts = { settings: 1, skills: 0, plugins: 0, mcpFiles: 0, instructions: 0 }
const TRUST = { key: 'finding|demo.setup.alpha-check|.claude/settings.json', text: 'Claude settings trust every tool (.claude/settings.json)' }
const SERVER = { key: 'mcp|.mcp.json|files', text: 'MCP server "files" (project, .mcp.json)' }
const one: FactSet = { counts, facts: [SERVER] }
const two: FactSet = { counts, facts: [SERVER, TRUST] }
const LINE = 'Agent setup changed since the last scan: new: Claude settings trust every tool (.claude/settings.json).'

describe('compareAndRecord', () => {
  it('the first scan has nothing to compare with: no change line, and it remembers its facts', () => {
    const root = mk()
    expect(compareAndRecord(root, 'c1', one)).toEqual({ change: null, basis: 'none' })
    expect(existsSync(join(root, SETUP_FILE))).toBe(true)
    expect(lstatSync(join(root, SETUP_FILE)).mode & 0o077).toBe(0)
    expect(readFileSync(join(root, '.shipguard', '.gitignore'), 'utf-8')).toBe('*\n')
  })

  it('a new state with one new fact prints exactly that change; the same state again prints the same line', () => {
    const root = mk()
    compareAndRecord(root, 'c1', one)
    expect(compareAndRecord(root, 'c2', two)).toEqual({ change: LINE, basis: 'last-scan' })
    expect(compareAndRecord(root, 'c2', two)).toEqual({ change: LINE, basis: 'last-scan' })
    expect(compareAndRecord(root, 'c2', two)).toEqual({ change: LINE, basis: 'last-scan' })
  })

  it('a memory written before instruction files were counted is still read: its missing count is 0, so a repo with none shows no change', () => {
    const root = mk()
    mkdirSync(join(root, '.shipguard'), { recursive: true })
    const old = { version: 1, current: { key: 'c1', set: { counts: { settings: 1, skills: 0, plugins: 0, mcpFiles: 0 }, facts: [SERVER] } }, previous: null }
    writeFileSync(join(root, SETUP_FILE), JSON.stringify(old))
    expect(compareAndRecord(root, 'c2', one)).toEqual({ change: null, basis: 'last-scan' })
  })

  it('a later state that changed nothing prints no line (the old change does not stay for ever)', () => {
    const root = mk()
    compareAndRecord(root, 'c1', one)
    compareAndRecord(root, 'c2', two)
    expect(compareAndRecord(root, 'c3', two)).toEqual({ change: null, basis: 'last-scan' })
    expect(compareAndRecord(root, 'c3', two)).toEqual({ change: null, basis: 'last-scan' })
  })

  it('a fix shows as gone', () => {
    const root = mk()
    compareAndRecord(root, 'c1', two)
    expect(compareAndRecord(root, 'c2', one).change).toBe('Agent setup changed since the last scan: gone: Claude settings trust every tool (.claude/settings.json).')
  })

  it('a state with no key (no git, no listing) is compared with the last one and then replaces it', () => {
    const root = mk()
    compareAndRecord(root, null, one)
    expect(compareAndRecord(root, null, two).change).toBe(LINE)
    expect(compareAndRecord(root, null, two).change).toBeNull()
  })

  it('works with node:sqlite missing (Node 20 simulation): the file is the whole memory', async () => {
    vi.resetModules()
    vi.doMock('node:sqlite', () => {
      throw new Error('No such built-in module: node:sqlite')
    })
    const fresh = await import('../../../src/core/history/agent-setup-last.js')
    const root = mk()
    fresh.compareAndRecord(root, 'c1', one)
    expect(fresh.compareAndRecord(root, 'c2', two).change).toBe(LINE)
    expect(fresh.compareAndRecord(root, 'c2', two).change).toBe(LINE)
    vi.doUnmock('node:sqlite')
  })
})

describe('the file is never trusted', () => {
  const put = (root: string, text: string): void => {
    mkdirSync(join(root, '.shipguard'), { recursive: true })
    writeFileSync(join(root, SETUP_FILE), text)
  }

  it.each([
    ['not JSON', '{nope'],
    ['wrong version', JSON.stringify({ version: 9, current: { key: 'c1', set: one }, previous: null })],
    ['wrong shape', JSON.stringify({ version: 1, current: 'x', previous: [] })],
    ['counts that are not numbers', JSON.stringify({ version: 1, current: { key: 'c1', set: { counts: { settings: 'a' }, facts: [] } }, previous: null })],
    ['a fact that is not text', JSON.stringify({ version: 1, current: { key: 'c1', set: { counts, facts: [{ key: 1, text: {} }] } }, previous: null })],
  ])('%s: ignored, the scan goes on with no baseline and the file is replaced', (_n, text) => {
    const root = mk()
    put(root, text)
    expect(compareAndRecord(root, 'c2', two)).toEqual({ change: null, basis: 'none' })
    expect(compareAndRecord(root, 'c3', one).basis).toBe('last-scan')
  })

  it('a file over the size cap is ignored', () => {
    const root = mk()
    put(root, ' '.repeat(300 * 1024))
    expect(compareAndRecord(root, 'c2', two).basis).toBe('none')
  })

  it('a .shipguard that is a symbolic link out of the project is refused: nothing is read or written there', () => {
    const root = mk()
    const elsewhere = mk()
    symlinkSync(elsewhere, join(root, '.shipguard'))
    expect(compareAndRecord(root, 'c1', one)).toEqual({ change: null, basis: 'none' })
    expect(existsSync(join(elsewhere, 'agent-setup-last.json'))).toBe(false)
  })

  it('an unwritable folder is not an error: the scan gets its answer, nothing is saved', () => {
    const root = mk()
    mkdirSync(join(root, '.shipguard'))
    chmodSync(join(root, '.shipguard'), 0o500)
    expect(() => compareAndRecord(root, 'c1', one)).not.toThrow()
    chmodSync(join(root, '.shipguard'), 0o700)
  })

  it('stores at most 500 facts', () => {
    const root = mk()
    const many: FactSet = { counts, facts: Array.from({ length: 700 }, (_, i) => ({ key: `mcp|f|s${String(i).padStart(3, '0')}`, text: `s${i}` })) }
    compareAndRecord(root, 'c1', many)
    const saved = JSON.parse(readFileSync(join(root, SETUP_FILE), 'utf-8')) as { current: { set: FactSet } }
    expect(saved.current.set.facts).toHaveLength(500)
  })
})

describe('setupTarget: where the memory lives and what identifies the state', () => {
  it('a plain scan: the folder scanned, keyed by its content identity; a changed file is a new key', () => {
    const repo = mkRepo()
    const a = setupTarget(repo, undefined)
    expect(a.root).toBe(repo)
    expect(a.key).toMatch(/^content:/)
    expect(setupTarget(repo, undefined).key).toBe(a.key)
    commitFile(repo, 'src/b.ts', 'export const b = 2\n')
    expect(setupTarget(repo, undefined).key).not.toBe(a.key)
  })

  it('a hook run: the real repo from the gate hand-over, keyed by the commit, whatever the temporary folder is', () => {
    const repo = mkRepo()
    const sha = git(repo, 'rev-parse', 'HEAD')
    const a = extractCommit(repo, sha)
    const b = extractCommit(repo, sha)
    try {
      expect(setupTarget(a, { dir: repo, commit: sha })).toEqual({ root: repo, key: `gate-commit:${sha}` })
      expect(setupTarget(b, { dir: repo, commit: sha })).toEqual({ root: repo, key: `gate-commit:${sha}` })
    } finally {
      removeExtraction(a)
      removeExtraction(b)
    }
  })
})
