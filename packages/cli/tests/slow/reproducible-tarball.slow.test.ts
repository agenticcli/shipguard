/**
 * Slow lane: two clean from-scratch builds of the CLI (build + build:publish + pnpm pack, the release-build
 * steps) must pack to the same sha256, so the tarball audited locally is the tarball the release publishes.
 * Runs in a throwaway copy of the working tree (node_modules symlinks kept relative), so the real dist/ is untouched.
 */
import { describe, it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..')

describe('release tarball is reproducible', () => {
  it('two clean builds of the same commit pack to the same sha256', () => {
    const work = mkdtempSync(join(tmpdir(), 'sg-repro-'))
    try {
      const copy = join(work, 'tree')
      // Whole tree (incl. node_modules symlinks), minus git history and the packages' dist folders.
      execFileSync('rsync', ['-a', '--exclude=/.git', '--exclude=/packages/*/dist', '--exclude=/worktrees', `${root}/`, `${copy}/`], { stdio: 'pipe' })
      const epoch = execFileSync('git', ['log', '-1', '--format=%ct'], { cwd: root, encoding: 'utf-8' }).trim()
      // The test worker points HOME at a throwaway dir; the build needs the real one (package-manager cache).
      const env = { ...process.env, HOME: userInfo().homedir, SOURCE_DATE_EPOCH: epoch, CI: '' }
      const sh = (cmd: string, cwd: string) => execFileSync('bash', ['-c', cmd], { cwd, env, stdio: 'pipe', maxBuffer: 64 << 20 })
      const shas: string[] = []
      for (const n of ['a', 'b']) {
        sh('rm -rf packages/*/dist', copy)
        sh('pnpm run build && pnpm --filter @agenticcli/shipguard run build:publish', copy)
        const out = join(work, `pack-${n}`)
        mkdirSync(out)
        sh(`pnpm pack --pack-destination "${out}"`, join(copy, 'packages', 'cli'))
        const tgz = readdirSync(out).filter((f) => f.endsWith('.tgz'))
        expect(tgz).toHaveLength(1)
        shas.push(createHash('sha256').update(readFileSync(join(out, tgz[0]))).digest('hex'))
      }
      expect(shas[1]).toBe(shas[0])
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  }, 600_000)
})
