/**
 * A scanned folder's own .git/config is untrusted. A `core.fsmonitor` command set there must never run
 * when ShipGuard asks git about the folder, and every git call in src/ must carry the safe flags.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { getChangedFilesDetailed, isGitRepo, SAFE_GIT_FLAGS } from '../../src/core/git.js'
import { git, repoTopLevel, stagedTree, uncommittedFiles } from '../../src/core/gate-scan.js'
import { resolveListingIdentity, resolveRepoIdentity } from '../../src/core/history/identity.js'

const roots: string[] = []
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true })
})

/** A repo whose config would run `touch <marker>` on any git command that consults the fsmonitor. */
function hostileRepo(): { dir: string; marker: string } {
  const root = mkdtempSync(join(tmpdir(), 'sg-fsmon-'))
  roots.push(root)
  const dir = join(root, 'repo')
  const marker = join(root, 'marker')
  const sh = (...a: string[]): void => void execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { stdio: 'ignore' })
  execFileSync('git', ['init', '-q', dir], { stdio: 'ignore' })
  writeFileSync(join(dir, 'a.txt'), 'one\n')
  sh('add', '.')
  sh('commit', '-q', '-m', 'init')
  writeFileSync(join(dir, 'b.txt'), 'two\n')
  // Set AFTER the commit: the setup itself must not trip it.
  sh('config', 'core.fsmonitor', `touch '${marker}'; true`)
  return { dir, marker }
}

describe.skipIf(process.platform === 'win32')('git runs with the safe flags inside a scanned folder', () => {
  it('the flag set is exactly fsmonitor off and hooks path off', () => {
    expect([...SAFE_GIT_FLAGS]).toEqual(['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null'])
  })

  it('control: plain git DOES run the planted fsmonitor command (the fixture is live)', () => {
    const { dir, marker } = hostileRepo()
    execFileSync('git', ['-C', dir, 'status', '--porcelain'], { stdio: 'ignore' })
    expect(existsSync(marker)).toBe(true)
  })

  it('scanning paths never run it', () => {
    const { dir, marker } = hostileRepo()
    expect(isGitRepo(dir)).toBe(true)
    expect(getChangedFilesDetailed(dir).paths).toContain('b.txt')
    expect(repoTopLevel(dir)).not.toBeNull()
    expect(git(dir, ['rev-parse', 'HEAD'])).not.toBeNull()
    expect(uncommittedFiles(dir, { untracked: true })).toContain('b.txt')
    expect(stagedTree(dir)).not.toBeNull()
    resolveRepoIdentity(dir)
    resolveListingIdentity(dir)
    expect(existsSync(marker)).toBe(false)
  })
})

describe('every git call in src/ passes the safe flags', () => {
  const walk = (d: string): string[] =>
    readdirSync(d).flatMap((n) => {
      const p = join(d, n)
      return statSync(p).isDirectory() ? walk(p) : p.endsWith('.ts') ? [p] : []
    })
  const src = join(__dirname, '../../src')
  // setup.ts and uninstall.ts read the hooks folder (core.hooksPath), so they turn off fsmonitor only. setup.ts also runs git only inside its own throw-away sandbox with a scrubbed environment (no scanned folder).
  const SANDBOX = /join\(bin, 'git'\)/

  it('no execFileSync("git", ...) without SAFE_GIT_FLAGS', () => {
    const bad: string[] = []
    for (const f of walk(src)) {
      readFileSync(f, 'utf-8')
        .split('\n')
        .forEach((line, i) => {
          if (/execFileSync\(\s*'git'/.test(line) && !line.includes('SAFE_GIT_FLAGS') && !line.includes("'core.fsmonitor=false'") && !SANDBOX.test(line)) bad.push(`${relative(src, f)}:${i + 1}`)
        })
    }
    expect(bad).toEqual([])
  })
})
