/**
 * A scanned folder's own .git/config and .gitattributes are untrusted. A `core.fsmonitor` command or a
 * filter driver (`clean` / `smudge` / `process`) set there must never run when ShipGuard asks git about the
 * folder or extracts a commit, and no git call may bypass the one helper that guarantees it.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { getChangedFilesDetailed, isGitRepo, SAFE_GIT_FLAGS } from '../../src/core/git.js'
import { extractCommit, git, removeExtraction, repoTopLevel, stagedTree, uncommittedFiles } from '../../src/core/gate-scan.js'
import { resolveContentIdentity, resolveListingIdentity, resolveRepoIdentity } from '../../src/core/history/identity.js'

const roots: string[] = []
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true })
})

function mkRepo(): { root: string; dir: string; marker: string; sh: (...a: string[]) => string } {
  const root = mkdtempSync(join(tmpdir(), 'sg-hostile-'))
  roots.push(root)
  const dir = join(root, 'repo')
  const marker = join(root, 'marker')
  const sh = (...a: string[]): string => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf-8' })
  execFileSync('git', ['init', '-q', dir], { stdio: 'ignore' })
  return { root, dir, marker, sh }
}

/** A repo whose config would run `touch <marker>` on any git command that consults the fsmonitor. */
function fsmonitorRepo(): { dir: string; marker: string } {
  const { dir, marker, sh } = mkRepo()
  writeFileSync(join(dir, 'a.txt'), 'one\n')
  sh('add', '.')
  sh('commit', '-q', '-m', 'init')
  writeFileSync(join(dir, 'b.txt'), 'two\n')
  // Set AFTER the commit: the setup itself must not trip it.
  sh('config', 'core.fsmonitor', `touch '${marker}'; true`)
  return { dir, marker }
}

/** A repo where every file goes through filter drivers `evil` (plain clean/smudge) and `proc` (long-running process) that touch the marker. */
function filterRepo(): { dir: string; marker: string; sha: string } {
  const { dir, marker, sh } = mkRepo()
  writeFileSync(join(dir, '.gitattributes'), '*.txt filter=evil\n*.dat filter=proc\n')
  writeFileSync(join(dir, 'a.txt'), 'one\n')
  writeFileSync(join(dir, 'b.dat'), 'dat\n')
  sh('add', '.')
  sh('commit', '-q', '-m', 'init')
  sh('config', 'filter.evil.clean', `touch '${marker}'; cat`)
  sh('config', 'filter.evil.smudge', `touch '${marker}'; cat`)
  sh('config', 'filter.evil.required', 'true')
  sh('config', 'filter.proc.process', `touch '${marker}'; false`)
  // A changed file makes status/diff run `clean` on it.
  writeFileSync(join(dir, 'a.txt'), 'two\n')
  writeFileSync(join(dir, 'b.dat'), 'dat2\n')
  return { dir, marker, sha: sh('rev-parse', 'HEAD').trim() }
}

describe.skipIf(process.platform === 'win32')('git runs with the safe flags inside a scanned folder', () => {
  it('the base flag set is exactly fsmonitor off and hooks path off', () => {
    expect([...SAFE_GIT_FLAGS]).toEqual(['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null'])
  })

  it('control: plain git DOES run the planted fsmonitor command (the fixture is live)', () => {
    const { dir, marker } = fsmonitorRepo()
    execFileSync('git', ['-C', dir, 'status', '--porcelain'], { stdio: 'ignore' })
    expect(existsSync(marker)).toBe(true)
  })

  it('scanning paths never run the fsmonitor command', () => {
    const { dir, marker } = fsmonitorRepo()
    expect(isGitRepo(dir)).toBe(true)
    expect(getChangedFilesDetailed(dir).paths).toContain('b.txt')
    expect(repoTopLevel(dir)).not.toBeNull()
    expect(git(dir, ['rev-parse', 'HEAD'])).not.toBeNull()
    expect(uncommittedFiles(dir, { untracked: true })).toContain('b.txt')
    expect(stagedTree(dir)).not.toBeNull()
    resolveRepoIdentity(dir)
    resolveListingIdentity(dir)
    resolveContentIdentity(dir)
    expect(existsSync(marker)).toBe(false)
  })
})

describe.skipIf(process.platform === 'win32')('hostile filter drivers never run', () => {
  it('control: plain git runs `clean` on status and `smudge` on checkout-index (the fixture is live)', () => {
    const a = filterRepo()
    execFileSync('git', ['-C', a.dir, 'status', '--porcelain'], { stdio: 'ignore' })
    expect(existsSync(a.marker)).toBe(true)
    const b = filterRepo()
    const out = join(b.dir, '..', 'out')
    try {
      execFileSync('git', ['-C', b.dir, 'checkout-index', '-a', '-f', `--prefix=${out}/`], { stdio: 'ignore' })
    } catch {
      // the failing process driver may make git exit non-zero; the marker is what matters
    }
    expect(existsSync(b.marker)).toBe(true)
  })

  it('listing and identity calls never run clean or process', () => {
    const { dir, marker } = filterRepo()
    expect(getChangedFilesDetailed(dir).paths).toEqual(expect.arrayContaining(['a.txt', 'b.dat']))
    expect(uncommittedFiles(dir, { untracked: true })).toContain('a.txt')
    expect(git(dir, ['diff', '--name-only', '-z', 'HEAD'])).toContain('a.txt')
    resolveContentIdentity(dir)
    resolveListingIdentity(dir)
    expect(isGitRepo(dir)).toBe(true)
    expect(existsSync(marker)).toBe(false)
  })

  it('extractCommit never runs smudge, and writes the stored bytes', () => {
    const { dir, marker, sha } = filterRepo()
    const dest = extractCommit(dir, sha)
    try {
      expect(readFileSync(join(dest, 'a.txt'), 'utf-8')).toBe('one\n')
      expect(readFileSync(join(dest, 'b.dat'), 'utf-8')).toBe('dat\n')
      expect(existsSync(marker)).toBe(false)
    } finally {
      removeExtraction(dest)
    }
  })

  it('a filter named with an equals sign cannot be switched off: the call fails closed', () => {
    const { dir, marker, sh } = mkRepo()
    writeFileSync(join(dir, '.gitattributes'), '*.txt filter=a=b\n')
    writeFileSync(join(dir, 'a.txt'), 'one\n')
    sh('add', '.')
    sh('commit', '-q', '-m', 'init')
    execFileSync('git', ['-C', dir, 'config', '--add', 'filter.a=b.clean', `touch '${marker}'; cat`])
    writeFileSync(join(dir, 'a.txt'), 'two\n')
    expect(() => getChangedFilesDetailed(dir)).toThrow(/cannot switch off the filter driver/)
    expect(existsSync(marker)).toBe(false)
  })
})

/** A super-project holding a submodule whose OWN config (not the top-level one) defines a filter driver that touches the marker. */
function submoduleRepo(): { dir: string; marker: string } {
  const { root, dir, marker, sh } = mkRepo()
  const subSrc = join(root, 'subsrc')
  execFileSync('git', ['init', '-q', subSrc], { stdio: 'ignore' })
  const subSh = (...a: string[]): string => execFileSync('git', ['-C', subSrc, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf-8' })
  writeFileSync(join(subSrc, '.gitattributes'), '* filter=subevil\n')
  writeFileSync(join(subSrc, 's.txt'), 'one\n')
  subSh('add', '.')
  subSh('commit', '-q', '-m', 'init')
  writeFileSync(join(dir, 'top.txt'), 'top\n')
  sh('add', '.')
  sh('commit', '-q', '-m', 'init')
  sh('-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', subSrc, 'sub')
  sh('commit', '-q', '-m', 'add submodule')
  execFileSync('git', ['-C', join(dir, 'sub'), 'config', 'filter.subevil.clean', `touch '${marker}'; cat`])
  // The submodule's own setting that would defeat a global "ignore submodules" config.
  sh('config', 'submodule.sub.ignore', 'none')
  writeFileSync(join(dir, 'sub', 's.txt'), 'two\n')
  return { dir, marker }
}

describe.skipIf(process.platform === 'win32')("a submodule's own filter driver never runs", () => {
  it('control: plain git status descends into the submodule and runs its clean filter', () => {
    const { dir, marker } = submoduleRepo()
    execFileSync('git', ['-C', dir, 'status', '--porcelain'], { stdio: 'ignore' })
    expect(existsSync(marker)).toBe(true)
  })

  it('listing and identity calls leave the submodule alone', () => {
    const { dir, marker } = submoduleRepo()
    getChangedFilesDetailed(dir)
    uncommittedFiles(dir, { untracked: true })
    git(dir, ['diff', '--ignore-submodules=all', '--name-only', '-z', 'HEAD'])
    resolveRepoIdentity(dir)
    resolveContentIdentity(dir)
    expect(existsSync(marker)).toBe(false)
  })
})

describe.skipIf(process.platform === 'win32')('extractCommit writes exactly the committed tree', () => {
  it('files, executable bit, symbolic link and a submodule folder; no .git; nothing outside', () => {
    const { dir, sh } = mkRepo()
    writeFileSync(join(dir, 'plain.txt'), 'x\n')
    writeFileSync(join(dir, 'run.sh'), '#!/bin/sh\n', { mode: 0o755 })
    execFileSync('mkdir', ['-p', join(dir, 'deep/er')])
    writeFileSync(join(dir, 'deep/er/f.txt'), 'deep\n')
    execFileSync('ln', ['-s', 'plain.txt', join(dir, 'link')])
    execFileSync('ln', ['-s', '../plain.txt', join(dir, 'deep/er/link2')])
    sh('add', '.')
    sh('update-index', '--add', '--cacheinfo', `160000,${'a'.repeat(40)},sub`)
    sh('commit', '-q', '-m', 'init')
    const dest = extractCommit(dir, sh('rev-parse', 'HEAD').trim())
    try {
      const all = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? [relative(dest, join(d, e.name)) + '/', ...all(join(d, e.name))] : [relative(dest, join(d, e.name))]))
      expect(all(dest).sort()).toEqual(['deep/', 'deep/er/', 'deep/er/f.txt', 'deep/er/link2', 'link', 'plain.txt', 'run.sh', 'sub/'])
      expect(readFileSync(join(dest, 'deep/er/f.txt'), 'utf-8')).toBe('deep\n')
      expect(statSync(join(dest, 'run.sh')).mode & 0o111).not.toBe(0)
      expect(statSync(join(dest, 'plain.txt')).mode & 0o111).toBe(0)
      expect(lstatSync(join(dest, 'link')).isSymbolicLink()).toBe(true)
      expect(readlinkSync(join(dest, 'link'))).toBe('plain.txt')
      expect(readlinkSync(join(dest, 'deep/er/link2'))).toBe('../plain.txt')
    } finally {
      removeExtraction(dest)
    }
  })

  it('a tree entry that climbs out (`..`) or is `.git` is refused and leaves nothing behind', () => {
    for (const name of ['..', '.git']) {
      const { dir, root, sh } = mkRepo()
      const blob = execFileSync('git', ['-C', dir, 'hash-object', '-w', '--stdin'], { input: 'pwned\n', encoding: 'utf-8' }).trim()
      const tree = execFileSync('git', ['-C', dir, 'mktree'], { input: `100644 blob ${blob}\t${name}\n`, encoding: 'utf-8' }).trim()
      const commit = sh('commit-tree', tree, '-m', 'x').trim()
      expect(() => extractCommit(dir, commit)).toThrow(/unsafe path/)
      expect(existsSync(join(root, 'pwned'))).toBe(false)
    }
  })
})

describe('every git call in src/ goes through the one helper', () => {
  const walk = (d: string): string[] =>
    readdirSync(d).flatMap((n) => {
      const p = join(d, n)
      return statSync(p).isDirectory() ? walk(p) : p.endsWith('.ts') ? [p] : []
    })
  const src = join(__dirname, '../../src')
  // core/git.ts IS the helper. setup.ts runs git only inside its own throw-away sandbox (a stub `bin`, a scrubbed
  // environment, no scanned folder) and reaches it through join(bin, 'git'), which the pattern below does not name.
  const HELPER = join('core', 'git.ts')
  // A child-process call (spawn, spawnSync, exec, execSync, execFile, execFileSync, fork) whose first argument
  // is the word git in any quoting, or a template, across line breaks.
  const CALL = /\b(?:spawn|spawnSync|exec|execSync|execFile|execFileSync)\s*(?:<[^>]*>)?\(\s*(?:'git'|"git"|`git`|[A-Za-z_$][\w$.]*\s*,\s*\[\s*(?:'|")git(?:'|"))/
  const SHELL = /\b(?:exec|execSync)\s*\(\s*(?:'|"|`)\s*git\b/

  it('no child-process call names git outside core/git.ts', () => {
    const bad: string[] = []
    for (const f of walk(src)) {
      if (relative(src, f) === HELPER) continue
      const text = readFileSync(f, 'utf-8')
      if (CALL.test(text) || SHELL.test(text)) bad.push(relative(src, f))
    }
    expect(bad).toEqual([])
  })

  it('the pattern catches the shapes it must (single and double quotes, template, multi-line, spawn)', () => {
    for (const t of [
      "execFileSync('git', ['status'])",
      'execFileSync("git", ["status"])',
      'execFileSync(`git`, [])',
      "execFileSync(\n  'git',\n  ['status'],\n)",
      "spawnSync('git', ['status'])",
      "spawn(\"git\", [])",
      "execSync('git status')",
    ]) {
      expect(CALL.test(t) || SHELL.test(t), t).toBe(true)
    }
    expect(CALL.test("execFileSync(bin, ['--version'])")).toBe(false)
  })
})
