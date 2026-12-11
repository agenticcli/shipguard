/**
 * Release train: scripts/assemble-changelog.mjs (changelog from fragments) and scripts/rc-qa.sh (usage and
 * fail-closed paths only; the real pack-and-scan run is part of the release step, not of the fast suite).
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'

const ROOT = resolve(__dirname, '..', '..', '..', '..')
const SCRIPT = join(ROOT, 'scripts', 'assemble-changelog.mjs')
const RC_QA = join(ROOT, 'scripts', 'rc-qa.sh')
const made: string[] = []
afterAll(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })))

const OLD = '# @agenticcli/shipguard\n\n## 0.13.3 - 2026-12-03\n\n- Fixed: old thing.\n'
function tree(fragments: Record<string, string>, changelog = OLD) {
  const root = mkdtempSync(join(tmpdir(), 'asm-'))
  made.push(root)
  mkdirSync(join(root, 'packages/cli/changes'), { recursive: true })
  writeFileSync(join(root, 'packages/cli/CHANGELOG.md'), changelog)
  writeFileSync(join(root, 'packages/cli/changes/README.md'), '# how to add a fragment\n')
  for (const [n, c] of Object.entries(fragments)) writeFileSync(join(root, 'packages/cli/changes', n), c)
  return root
}
function run(root: string, args: string[]) {
  const r = spawnSync('node', [SCRIPT, '--root', root, ...args], { encoding: 'utf-8' })
  return { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '' }
}
const ARGS = ['--version', '0.14.0', '--date', '2026-12-06']

describe('assemble-changelog.mjs', () => {
  const frags = { 'f3.md': '- Changed: fewer false alarms on test paths.\n', 'keys.md': '- Fixed: look-alike keys are ignored.\n  Real keys still stop the push.\n\n- Added: keys in agent files.\n' }
  it('prints one entry: heading with version and date, then every fragment in file name order, README skipped', () => {
    const r = run(tree(frags), ARGS)
    expect(r.code).toBe(0)
    expect(r.out).toBe(
      '## 0.14.0 - 2026-12-06\n\n- Changed: fewer false alarms on test paths.\n- Fixed: look-alike keys are ignored.\n  Real keys still stop the push.\n- Added: keys in agent files.\n',
    )
  })
  it('is deterministic: the same fragments give the same bytes', () => {
    expect(run(tree(frags), ARGS).out).toBe(run(tree(frags), ARGS).out)
  })
  it('--write puts the entry above the top entry, and the result passes the release-facts heading shape', () => {
    const root = tree(frags)
    expect(run(root, [...ARGS, '--write']).code).toBe(0)
    const text = readFileSync(join(root, 'packages/cli/CHANGELOG.md'), 'utf-8')
    expect(text.startsWith('# @agenticcli/shipguard\n\n## 0.14.0 - 2026-12-06\n\n- Changed:')).toBe(true)
    expect(text).toContain('\n\n## 0.13.3 - 2026-12-03\n')
    expect(/^## 0\.14\.0 - \d{4}-\d{2}-\d{2}$/m.test(text)).toBe(true)
    expect(existsSync(join(root, 'packages/cli/changes/f3.md'))).toBe(true) // kept without --consume
  })
  it('--write --consume removes the fragments, and --check-consumed then passes', () => {
    const root = tree(frags)
    expect(run(root, ['--check-consumed']).code).toBe(1)
    expect(run(root, [...ARGS, '--write', '--consume']).code).toBe(0)
    expect(existsSync(join(root, 'packages/cli/changes/f3.md'))).toBe(false)
    expect(existsSync(join(root, 'packages/cli/changes/README.md'))).toBe(true)
    expect(run(root, ['--check-consumed']).code).toBe(0)
  })
  it('--check-consumed names the fragments left over', () => {
    const r = run(tree(frags), ['--check-consumed'])
    expect(r.code).toBe(1)
    expect(r.err).toMatch(/2 change fragment\(s\) not assembled.*f3\.md, keys\.md|keys\.md, f3\.md/)
  })
  it.each([
    ['no fragment at all', {}, ARGS, /no change fragment/],
    ['a line that is not a bullet', { 'a.md': '- ok\nplain text\n' }, ARGS, /a\.md:2 is not a bullet/],
    ['a fragment without a bullet', { 'a.md': '\n\n' }, ARGS, /a\.md has no bullet/],
    ['a bad fragment file name', { 'Bad Name.md': '- x\n' }, ARGS, /must be <module>\.md/],
    ['a bad version', { 'a.md': '- x\n' }, ['--version', 'v0.14', '--date', '2026-12-06'], /--version X\.Y\.Z/],
    ['a date that is not real', { 'a.md': '- x\n' }, ['--version', '0.14.0', '--date', '2026-02-30'], /not a real calendar date/],
    ['a date in the future', { 'a.md': '- x\n' }, ['--version', '0.14.0', '--date', '2999-01-01'], /in the future/],
    ['a version already in the CHANGELOG', { 'a.md': '- x\n' }, ['--version', '0.13.3', '--date', '2026-12-06', '--write'], /already has an entry for 0\.13\.3/],
    ['--consume without --write', { 'a.md': '- x\n' }, [...ARGS, '--consume'], /--consume needs --write/],
    ['an unknown argument', { 'a.md': '- x\n' }, [...ARGS, '--force'], /unknown argument/],
  ])('fails closed on %s', (_n, fr, args, msg) => {
    const root = tree(fr as Record<string, string>)
    const before = readFileSync(join(root, 'packages/cli/CHANGELOG.md'), 'utf-8')
    const r = run(root, args as string[])
    expect(r.code).not.toBe(0)
    expect(r.err).toMatch(msg as RegExp)
    expect(readFileSync(join(root, 'packages/cli/CHANGELOG.md'), 'utf-8')).toBe(before)
  })
  it('refuses a symlink as a fragment', () => {
    const root = tree({})
    writeFileSync(join(root, 'target.md'), '- x\n')
    symlinkSync(join(root, 'target.md'), join(root, 'packages/cli/changes/link.md'))
    const r = run(root, ARGS)
    expect(r.code).toBe(1)
    expect(r.err).toMatch(/not a plain file/)
  })
  it('a repo with no changes folder has nothing waiting', () => {
    const root = mkdtempSync(join(tmpdir(), 'asm-'))
    made.push(root)
    expect(run(root, ['--check-consumed']).code).toBe(0)
  })
  it('the live repo check runs: it names every waiting fragment (G13 fails until a release consumes them), and passes once none is left', () => {
    const r = spawnSync('node', [SCRIPT, '--check-consumed'], { cwd: ROOT, encoding: 'utf-8' })
    const dir = join(ROOT, 'packages/cli/changes')
    const waiting = existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith('.md') && n !== 'README.md') : []
    if (waiting.length > 0) {
      expect(r.status).toBe(1)
      for (const n of waiting) expect(r.stderr).toContain(n)
    } else {
      expect(r.status, r.stderr).toBe(0)
    }
  })
})

describe('rc-qa.sh', () => {
  function inRepo(args: string[]) {
    const dir = mkdtempSync(join(tmpdir(), 'rcqa-'))
    made.push(dir)
    spawnSync('git', ['init', '-q', dir])
    mkdirSync(join(dir, 'packages/cli'), { recursive: true })
    writeFileSync(join(dir, 'packages/cli/package.json'), '{"name":"x","version":"1.0.0"}\n')
    const r = spawnSync('bash', [RC_QA, ...args], { cwd: dir, encoding: 'utf-8' })
    return { code: r.status, out: (r.stdout ?? '') + (r.stderr ?? '') }
  }
  it('fails closed with a RC-QA|FAIL line when the build is missing, and writes no tarball', () => {
    const out = mkdtempSync(join(tmpdir(), 'rcqa-out-'))
    made.push(out)
    const r = inRepo(['--out', out])
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/RC-QA\|FAIL\|.*dist\/cli\.js missing/)
    expect(existsSync(join(out, 'agenticcli-shipguard-1.0.0.tgz'))).toBe(false)
  })
  it('rejects an unknown argument with exit 2', () => {
    expect(inRepo(['--publish']).code).toBe(2)
  })
  it('never publishes, never touches a dist-tag, prints the sha256 on its last line', () => {
    const text = readFileSync(RC_QA, 'utf-8').split('\n').filter((l) => !l.trim().startsWith('#')).join('\n')
    expect(text).not.toMatch(/npm (publish|dist-tag)|gh (release|workflow)/)
    expect(text).toMatch(/echo "RC-QA\|PASS\|\$VERSION\|sha256=\$SHA256\|\$TARBALL"/)
    expect(text).toMatch(/npm pack --ignore-scripts/)
  })
})
