/**
 * A symlink is never followed. The full scan reports SYMLINK_SKIPPED; `--changed` must report the
 * same code (it used to report UNREADABLE_FILE or follow the link inside the root).
 *
 * WP-10 (judge F5): a link whose target is inside the project and scanned under its own path
 * (`AGENTS.md -> CLAUDE.md`) hides nothing, so it is no skip and no degraded scan. A link out of the
 * project, dangling, or into an ignored folder is still SYMLINK_SKIPPED, on both paths.
 */
import { execSync } from 'node:child_process'
import { symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { cleanupTrees, degradeCodes, mkTree, noteCodes, scanJson } from '../helpers/cli-fixture.js'

vi.setConfig({ testTimeout: 60_000 })
afterAll(cleanupTrees)

describe.skipIf(process.platform === 'win32')('symlinks on both scan paths', () => {
  for (const mode of ['full', 'changed'] as const) {
    const args = mode === 'changed' ? ['--strict', '--changed'] : ['--strict']

    it(`${mode}: a symlink to an in-tree file is covered: not SYMLINK_SKIPPED, not degraded, --strict exit 0`, async () => {
      const dir = mkTree({ 'real.js': 'const a = 1\n' }, { git: mode === 'changed' })
      symlinkSync('real.js', join(dir, 'link.js'))
      const r = await scanJson(dir, args)
      expect(degradeCodes(r.json)).toEqual([])
      expect(r.json!.coverage.skipped.symlink).toBe(0)
      expect(r.code).toBe(0)
    })

    it(`${mode}: a symlink to a file outside the project is SYMLINK_OUTSIDE_ROOT, degraded, --strict exit 1`, async () => {
      const outside = mkTree({ 'x.js': 'const b = 2\n' })
      const dir = mkTree({ 'real.js': 'const a = 1\n' }, { git: mode === 'changed' })
      symlinkSync(join(outside, 'x.js'), join(dir, 'link.js'))
      const r = await scanJson(dir, args)
      expect(degradeCodes(r.json)).toEqual(['SYMLINK_OUTSIDE_ROOT'])
      expect(noteCodes(r.json)).toEqual([])
      expect(r.json!.recommendation).toBe('DO_NOT_SHIP')
      expect(r.json!.coverage.skipped.symlink).toBe(1)
      expect(r.code).toBe(1)
    })

    it(`${mode}: a symlink into an ignored folder inside the project is a listed note: REVIEW_BEFORE_SHIP, not degraded, --strict exit 0`, async () => {
      const dir = mkTree({ 'real.js': 'const a = 1\n', 'node_modules/p/i.js': 'x\n' }, { git: mode === 'changed' })
      symlinkSync('node_modules/p', join(dir, 'p'))
      const r = await scanJson(dir, args)
      expect(degradeCodes(r.json)).toEqual([])
      expect(noteCodes(r.json)).toEqual(['SYMLINK_SKIPPED'])
      expect(r.json!.degraded).toBe(false)
      expect(r.json!.recommendation).toBe('REVIEW_BEFORE_SHIP')
      expect(r.code).toBe(0)
    })

    it(`${mode}: a dangling symlink that points outside the project stops; one that points inside is a note`, async () => {
      const dir = mkTree({ 'real.js': 'const a = 1\n' }, { git: mode === 'changed' })
      symlinkSync('gone.js', join(dir, 'inside.js'))
      let r = await scanJson(dir, args)
      expect(degradeCodes(r.json)).toEqual([])
      expect(noteCodes(r.json)).toEqual(['SYMLINK_SKIPPED'])
      symlinkSync('/nonexistent-shipguard-test-target/x.js', join(dir, 'outside.js'))
      r = await scanJson(dir, args)
      expect(degradeCodes(r.json)).toEqual(['SYMLINK_OUTSIDE_ROOT'])
      expect(r.code).toBe(1)
    })
  }

  it('changed: a link to a tracked file this push did NOT change is not covered (the target was not scanned): SYMLINK_SKIPPED note', async () => {
    const dir = mkTree({ 'real.js': 'const a = 1\n' }, { git: true })
    execSync('git add real.js && git commit -q -m base', { cwd: dir })
    symlinkSync('real.js', join(dir, 'link.js'))
    const r = await scanJson(dir, ['--strict', '--changed'])
    // nothing else changed, so nothing was scanned (a stop); the link itself is a listed note
    expect(degradeCodes(r.json)).toEqual(['NO_FILES_SCANNED'])
    expect(noteCodes(r.json)).toContain('SYMLINK_SKIPPED')
    expect(r.json!.coverage.skipped.symlink).toBe(1)
  })
})
