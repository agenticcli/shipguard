/**
 * Release train: merge freeze from the rc cut to the tag (scripts/check-preflight.sh --require-main-head, a fake `gh`
 * on PATH, no network) and the stop checks added to scripts/release-gate.sh (G13, G14).
 */
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { parse } from 'yaml'

const ROOT = resolve(__dirname, '..', '..', '..', '..')
const SCRIPT = join(ROOT, 'scripts', 'check-preflight.sh')
const SHA = 'a'.repeat(40)
const MOVED = 'b'.repeat(40)
const made: string[] = []
afterAll(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })))
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf-8')
const code = (s: string) => s.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n')

const GREEN = JSON.stringify({
  total_count: 1,
  workflow_runs: [{ id: 1, html_url: 'https://github.com/o/r/actions/runs/1', head_sha: SHA, head_branch: 'main', event: 'push', status: 'completed', conclusion: 'success' }],
})
/** Fake gh: the main-ref call answers MAIN (or fails when MAIN is null); every other call answers the runs list. */
function fakeGh(main: string | null): string {
  const d = mkdtempSync(join(tmpdir(), 'fz-'))
  made.push(d)
  writeFileSync(join(d, 'runs.json'), GREEN)
  writeFileSync(
    join(d, 'gh'),
    `#!/bin/sh
echo "$@" >> "${d}/calls"
case "$*" in
  *git/ref/heads/main*) ${main === null ? 'echo boom >&2; exit 1' : `echo "${main}"`} ;;
  *) cat "${d}/runs.json" ;;
esac
`,
  )
  chmodSync(join(d, 'gh'), 0o755)
  return d
}
function run(args: string[], bin: string) {
  const r = spawnSync('bash', [SCRIPT, ...args], {
    encoding: 'utf-8',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, GITHUB_REPOSITORY: 'o/r', GITHUB_ACTIONS: '' },
  })
  return { code: r.status, out: (r.stdout ?? '') + (r.stderr ?? '') }
}

describe('merge freeze: check-preflight.sh --require-main-head', () => {
  it('passes when main HEAD is still the sha the green preflight checked', () => {
    const bin = fakeGh(SHA)
    const r = run([SHA, '--require-main-head'], bin)
    expect(r.code).toBe(0)
    expect(readFileSync(join(bin, 'calls'), 'utf-8')).toContain('repos/o/r/git/ref/heads/main')
  })
  it('refuses when main moved after the preflight, and says the freeze is broken', () => {
    const r = run([SHA, '--require-main-head'], fakeGh(MOVED))
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/merge freeze broken/)
    expect(r.out).toContain(SHA)
    expect(r.out).toContain(MOVED)
  })
  it('fails closed when main HEAD cannot be read or is not a sha', () => {
    expect(run([SHA, '--require-main-head'], fakeGh(null)).code).toBe(1)
    const r = run([SHA, '--require-main-head'], fakeGh('not-a-sha'))
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/not a 40-hex sha/)
  })
  it('still needs the green preflight run: main HEAD alone is not enough', () => {
    const bin = fakeGh(SHA)
    writeFileSync(join(bin, 'runs.json'), JSON.stringify({ workflow_runs: [] }))
    const r = run([SHA, '--require-main-head'], bin)
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/no green release-preflight\.yml run/)
  })
  it('without the flag main may have moved on (release.yml runs after the tag exists): no main call at all', () => {
    const bin = fakeGh(MOVED)
    expect(run([SHA], bin).code).toBe(0)
    expect(readFileSync(join(bin, 'calls'), 'utf-8')).not.toContain('git/ref/heads/main')
  })
  it('release-tag.yml passes the flag before it creates the tag; release.yml does not', () => {
    const tag = code(read('.github/workflows/release-tag.yml'))
    expect(tag).toContain('bash scripts/check-preflight.sh "$GITHUB_SHA" --require-main-head')
    expect(tag.indexOf('--require-main-head')).toBeLessThan(tag.indexOf('git/tags'))
    expect(code(read('.github/workflows/release.yml'))).not.toContain('--require-main-head')
  })
  it('release-tag.yml still parses and checks version and main HEAD', () => {
    const w = parse(read('.github/workflows/release-tag.yml')) as { jobs: { tag: { steps: { name?: string }[] } } }
    const names = w.jobs.tag.steps.map((s) => s.name)
    expect(names).toContain('Dispatched commit must still be main HEAD')
    expect(names).toContain('Preflight must have passed for this exact SHA')
  })
})

describe('release-gate.sh stop checks', () => {
  const gate = code(read('scripts/release-gate.sh'))
  it('parses as bash', () => {
    expect(spawnSync('bash', ['-n', join(ROOT, 'scripts/release-gate.sh')]).status).toBe(0)
  })
  it('G13 runs the fragment check and fails the gate when fragments are waiting', () => {
    expect(gate).toMatch(/assemble-changelog\.mjs" --check-consumed/)
    expect(gate).toMatch(/FAIL \[G13\]/)
  })
  it('G14 asks npm for the plugin pins: a real release fails when npm is unreachable (exit 3), a dry run only skips', () => {
    expect(gate).toMatch(/check-public-main\.mjs" pins --require-npm/)
    expect(gate).toMatch(/PINS_RC" -eq 3 && "\$DRY_RUN" == "1"\s*\]\]/)
    expect(gate).toMatch(/SKIP \[G14\] dry run/)
    expect(gate).toMatch(/FAIL \[G14\]/)
  })
  it('both new gates sit before the dry-run summary and the sentinel', () => {
    const at = (s: string) => gate.indexOf(s)
    expect(at('FAIL [G13]')).toBeGreaterThan(at('FAIL [G12]'))
    expect(at('FAIL [G14]')).toBeGreaterThan(at('FAIL [G13]'))
    expect(at('FAIL [G14]')).toBeLessThan(at('=== DRY RUN'))
    expect(at('FAIL [G14]')).toBeLessThan(at('SENTINEL='))
  })
})
