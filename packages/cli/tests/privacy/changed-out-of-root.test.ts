/**
 * Privacy gate: `--changed` with a scan root below the repo root. Paths git reports as changed that lie outside the scan
 * root (a sibling app, a file at the repo root, an untracked sibling, a link inside the root that points outside it or
 * outside the repo) are never read and never printed: no seed from those files and no part of the outside folder's name
 * appears in any channel.
 */
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { cliPath } from '../helpers/cli-fixture.js'
import { cleanupPrivacyTrees, mkOutOfRootCase, type OutOfRootCase } from './project.js'
import { cleanupPrivacyHomes, filesBelow, leaksOfFiles, leaksOfRun, mkHome, runCli, type Ran } from './run.js'
import { formatLeaks } from './seeds.js'

vi.setConfig({ testTimeout: 120_000, hookTimeout: 240_000 })

const COMMANDS: Array<[string, string[]]> = [
  ['changed-screen', ['scan', '--changed']],
  ['changed-json', ['scan', '--changed', '--json']],
  ['changed-quiet', ['scan', '--changed', '--quiet']],
  ['changed-sarif', ['scan', '--changed', '--sarif']],
  ['changed-report', ['scan', '--changed', '--report']],
  ['changed-strict', ['scan', '--changed', '--strict']],
  ['full-json', ['scan', '--json']],
]

let c: OutOfRootCase
let home = ''
const ran = new Map<string, Ran>()

beforeAll(async () => {
  cliPath()
  c = mkOutOfRootCase()
  home = mkHome()
  for (const [name, args] of COMMANDS) ran.set(name, await runCli(args, { cwd: c.dir, home }))
  ran.set('repo-root-json', await runCli(['scan', '--json'], { cwd: c.repo, home: mkHome() }))
}, 240_000)
afterAll(() => { cleanupPrivacyTrees(); cleanupPrivacyHomes() })

describe('--changed with a scan root below the repo root', () => {
  it('control: the same files ARE found when the scan root is the repo root (so the gate below is not vacuous)', () => {
    const files = ((JSON.parse(ran.get('repo-root-json')?.stdout ?? '{}') as { findings?: Array<{ file: string }> }).findings ?? []).map((f) => f.file)
    expect(files).toEqual(expect.arrayContaining(['apps/api/src/secret-sibling.ts', 'root-note.ts', 'apps/api/src/new-sibling.ts']))
  })

  it('the links that point outside the root are named as not scanned, without their target', () => {
    const json = JSON.parse(ran.get('changed-json')?.stdout ?? '{}') as { coverage?: { notScanned?: Array<{ code: string }> } }
    expect((json.coverage?.notScanned ?? []).map((n) => n.code)).toEqual(['SYMLINK_OUTSIDE_ROOT', 'SYMLINK_OUTSIDE_ROOT'])
  })

  it('the scan ran inside the root and saw the changed file inside it', () => {
    const json = JSON.parse(ran.get('changed-json')?.stdout ?? '{}') as { filesScanned?: number; coverage?: { scanned?: number } }
    expect(json.coverage?.scanned ?? json.filesScanned).toBeGreaterThan(0)
  })

  it.each(COMMANDS.map(([n]) => n))('%s: no outside seed, no outside path, in stdout or stderr', (name) => {
    const r = ran.get(name)
    expect(r).toBeDefined()
    if (!r) return
    expect(formatLeaks(leaksOfRun(name, r, { extraForbidden: c.forbidden }))).toBe('')
  })

  it('no outside seed, no outside path, in any file the CLI wrote', () => {
    const files = [...filesBelow(join(c.dir, '.shipguard'), 'project'), ...filesBelow(join(home, '.config'), 'home-config'), ...filesBelow(join(home, '.shipguard'), 'home-shipguard')]
    expect(files.length).toBeGreaterThan(0)
    expect(formatLeaks(leaksOfFiles(files, { extraForbidden: c.forbidden }))).toBe('')
  })
})
