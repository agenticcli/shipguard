/**
 * A symlink whose target is inside the scan root and already scanned under its own path is not a hole
 * (plan v9 WP-10; judge F5: `AGENTS.md -> CLAUDE.md` degraded the whole scan and stopped a push for nothing).
 * Every other link stays a loud skip: links are never followed.
 *
 * Fail-before / pass-after: on 0.13.x every symlink was SYMLINK_SKIPPED (degraded).
 */
import { afterEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readFiles } from '../../src/utils/fs.js'

const dirs: string[] = []
const mk = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'sg-symlink-cov-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe.skipIf(process.platform === 'win32')('readFiles: symlinks inside the scan root', () => {
  it('AGENTS.md -> CLAUDE.md: covered, not a skip, left out of discovered; the target is scanned once', async () => {
    const dir = mk()
    writeFileSync(join(dir, 'CLAUDE.md'), '# rules\n')
    symlinkSync('CLAUDE.md', join(dir, 'AGENTS.md'))
    const r = await readFiles(dir, ['**/*'])
    expect(r.skippedSymlinks).toBe(0)
    expect(r.skippedSymlinkFiles).toEqual([])
    expect(r.symlinksCovered).toBe(1)
    expect(r.symlinksCoveredFiles).toEqual(['AGENTS.md'])
    expect(r.files.map((f) => f.relativePath)).toEqual(['CLAUDE.md'])
    expect(r.discovered).toBe(1)
  })

  it('a folder link to a folder in the tree whose files were scanned (.agents/skills -> .claude/skills)', async () => {
    const dir = mk()
    mkdirSync(join(dir, '.claude/skills'), { recursive: true })
    writeFileSync(join(dir, '.claude/skills/a.md'), 'skill a\n')
    mkdirSync(join(dir, '.agents'))
    symlinkSync('../.claude/skills', join(dir, '.agents/skills'))
    const r = await readFiles(dir, ['**/*'])
    expect(r.skippedSymlinks).toBe(0)
    expect(r.symlinksCovered).toBe(1)
    expect(r.files.map((f) => f.relativePath)).toEqual(['.claude/skills/a.md'])
  })

  it('a link to a link to a scanned file is covered', async () => {
    const dir = mk()
    writeFileSync(join(dir, 'real.ts'), 'export const a = 1\n')
    symlinkSync('real.ts', join(dir, 'one.ts'))
    symlinkSync('one.ts', join(dir, 'two.ts'))
    const r = await readFiles(dir, ['**/*'])
    expect(r.skippedSymlinks).toBe(0)
    expect(r.symlinksCovered).toBe(2)
  })

  it('the covered link is never followed: its content is not read under the link name', async () => {
    const dir = mk()
    writeFileSync(join(dir, 'real.ts'), "const k = 'marker-in-real'\n")
    symlinkSync('real.ts', join(dir, 'alias.ts'))
    const r = await readFiles(dir, ['**/*'])
    expect(r.files.filter((f) => f.content.includes('marker-in-real')).map((f) => f.relativePath)).toEqual(['real.ts'])
  })
})

describe.skipIf(process.platform === 'win32')('readFiles: symlinks that stay a loud skip', () => {
  it('a link out of the scan root', async () => {
    const dir = mk()
    const outside = mk()
    writeFileSync(join(outside, 'secret.ts'), 'const a = 1\n')
    symlinkSync(join(outside, 'secret.ts'), join(dir, 'out.ts'))
    symlinkSync(outside, join(dir, 'outdir'))
    writeFileSync(join(dir, 'a.ts'), 'const b = 2\n')
    const r = await readFiles(dir, ['**/*'])
    expect(r.skippedSymlinks).toBe(2)
    expect(r.skippedSymlinkFiles).toEqual(['out.ts', 'outdir'])
    expect(r.symlinksCovered).toBe(0)
  })

  it('a link to nothing (dangling) and a link loop', async () => {
    const dir = mk()
    symlinkSync('missing.ts', join(dir, 'dangling.ts'))
    symlinkSync('b.ts', join(dir, 'a.ts'))
    symlinkSync('a.ts', join(dir, 'b.ts'))
    const r = await readFiles(dir, ['**/*'])
    expect(r.skippedSymlinks).toBe(3)
    expect(r.symlinksCovered).toBe(0)
  })

  it('a link into a folder the scan ignores (node_modules), and a link to a folder with nothing scanned in it', async () => {
    const dir = mk()
    mkdirSync(join(dir, 'node_modules/pkg'), { recursive: true })
    writeFileSync(join(dir, 'node_modules/pkg/i.js'), 'x\n')
    symlinkSync('node_modules/pkg', join(dir, 'pkg'))
    mkdirSync(join(dir, 'emptydir'))
    symlinkSync('emptydir', join(dir, 'alias'))
    const r = await readFiles(dir, ['**/*'])
    expect(r.skippedSymlinkFiles.sort()).toEqual(['alias', 'pkg'])
    expect(r.symlinksCovered).toBe(0)
  })

  it('a link whose target was not reached because of the file cap stays a skip', async () => {
    const dir = mk()
    writeFileSync(join(dir, 'a.ts'), '1\n')
    writeFileSync(join(dir, 'z.ts'), '2\n')
    symlinkSync('z.ts', join(dir, 'link.ts'))
    const r = await readFiles(dir, ['**/*'], [], { maxFiles: 1 })
    expect(r.truncated).toBe(true)
    expect(r.skippedSymlinks).toBe(1)
  })

  it('a link that points at the scan root itself is not covered by pretending the root is one file', async () => {
    const dir = mk()
    writeFileSync(join(dir, 'a.ts'), '1\n')
    symlinkSync('.', join(dir, 'self'))
    const r = await readFiles(dir, ['**/*'])
    expect(r.skippedSymlinks).toBe(1)
  })
})
