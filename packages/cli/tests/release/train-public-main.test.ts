/**
 * Release train: scripts/check-public-main.mjs (the CI check for public main, plan MF5) in throw-away git repos with a
 * fake `npm` on PATH (no network). Covers: non-release PRs may not touch plugins / README / pin lines, a release PR may
 * not move a plugin pin, and a pins PR may only move a pin to a version npm has (offline fails closed).
 */
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { parse } from 'yaml'

const ROOT = resolve(__dirname, '..', '..', '..', '..')
const SCRIPT = join(ROOT, 'scripts', 'check-public-main.mjs')
const made: string[] = []
afterAll(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })))

const PIN = (v: string) => `@agenticcli/shipguard@${v}`
const HOOK = (v: string) => `#!/usr/bin/env bash\nPIN='${PIN(v)}'   # bump together\n`
const SKILL = (v: string) => `Run \`npx --yes ${PIN(v)} scan --strict\` first.\n`

/** Fake npm: `npm view @agenticcli/shipguard@X version` answers by FAKE_NPM_HAVE (comma list) or FAKE_NPM_OFFLINE=1. */
function fakeNpm(): string {
  const d = mkdtempSync(join(tmpdir(), 'npm-'))
  made.push(d)
  writeFileSync(
    join(d, 'npm'),
    `#!/bin/sh
[ -n "$FAKE_NPM_OFFLINE" ] && { echo "npm error code ENOTFOUND" >&2; exit 1; }
v="\${2#@agenticcli/shipguard@}"
case ",$FAKE_NPM_HAVE," in *",$v,"*) echo "$v"; exit 0 ;; esac
echo "npm error code E404" >&2; echo "npm error 404 No match found for version $v" >&2; exit 1
`,
  )
  chmodSync(join(d, 'npm'), 0o755)
  return d
}
const NPM = fakeNpm()

type Files = Record<string, string | null> // null = delete
class Repo {
  dir = mkdtempSync(join(tmpdir(), 'pm-'))
  constructor() {
    made.push(this.dir)
    this.git('init', '-q', '-b', 'main')
    this.write({
      'packages/cli/package.json': '{"name":"@agenticcli/shipguard","version":"1.0.0"}\n',
      'packages/cli/CHANGELOG.md': '# changelog\n\n## 1.0.0 - 2026-01-01\n\n- first\n',
      'plugins/shipguard/hooks/shipguard-gate.sh': HOOK('1.0.0'),
      'plugins/shipguard/skills/shipguard/SKILL.md': SKILL('1.0.0'),
      'plugins/shipguard-cursor/README.md': `Install: npx ${PIN('1.0.0')} setup\n`,
      'README.md': `# ShipGuard\n\nRun \`npx ${PIN('1.0.0')} scan\`.\n`,
      'docs/guide.md': 'Rebuild: `rebuild-verify.sh 1.0.0` and more.\n',
      'src/a.ts': 'export const a = 1\n',
    })
    this.commit('base')
  }
  git(...args: string[]) {
    const r = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: this.dir, encoding: 'utf-8' })
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
    return r.stdout.trim()
  }
  write(files: Files) {
    for (const [f, c] of Object.entries(files)) {
      const p = join(this.dir, f)
      if (c === null) rmSync(p, { force: true })
      else {
        mkdirSync(dirname(p), { recursive: true })
        writeFileSync(p, c)
      }
    }
  }
  commit(msg: string) {
    this.git('add', '-A')
    this.git('commit', '-q', '-m', msg)
    return this.git('rev-parse', 'HEAD')
  }
  /** Apply a change on top of the base commit and return {base, head}. */
  pr(files: Files) {
    const base = this.git('rev-parse', 'main')
    this.git('checkout', '-q', '-b', `pr-${Math.random().toString(36).slice(2)}`, base)
    this.write(files)
    const head = this.commit('change')
    this.git('checkout', '-q', 'main')
    return { base, head }
  }
}
const repo = new Repo()

function run(args: string[], env: Record<string, string> = {}, cwd = repo.dir) {
  const r = spawnSync('node', [SCRIPT, ...args], {
    cwd,
    encoding: 'utf-8',
    env: { ...process.env, PATH: `${NPM}:${process.env.PATH}`, GITHUB_ACTIONS: '', FAKE_NPM_HAVE: '', FAKE_NPM_OFFLINE: '', ...env },
  })
  return { code: r.status, out: (r.stdout ?? '') + (r.stderr ?? '') }
}
const diff = (files: Files, env: Record<string, string> = {}) => {
  const { base, head } = repo.pr(files)
  return run(['diff', '--base', base, '--head', head], env)
}
const BUMP = { 'packages/cli/package.json': '{"name":"@agenticcli/shipguard","version":"1.1.0"}\n' }
const ALL_PINS = (v: string): Files => ({
  'plugins/shipguard/hooks/shipguard-gate.sh': HOOK(v),
  'plugins/shipguard/skills/shipguard/SKILL.md': SKILL(v),
  'plugins/shipguard-cursor/README.md': `Install: npx ${PIN(v)} setup\n`,
})

describe('check-public-main diff: a PR that is not a release PR', () => {
  it('passes when it touches no public-main file and no pin line', () => {
    const r = diff({ 'src/a.ts': 'export const a = 2\n', 'packages/cli/changes/f3.md': '- Fixed: something, see npx @agenticcli/shipguard@9.9.9\n' })
    expect(r.code, r.out).toBe(0)
    expect(r.out).toMatch(/no public-main file/)
  })
  it.each([
    ['the root README.md', { 'README.md': '# ShipGuard changed\n' }, 'README.md'],
    ['a plugin file', { 'plugins/shipguard/skills/shipguard/SKILL.md': 'New prose only.\n' }, 'SKILL.md'],
    ['a new .claude-plugin file', { '.claude-plugin/marketplace.json': '{}\n' }, '.claude-plugin/marketplace.json'],
    ['a new .cursor-plugin file', { '.cursor-plugin/plugin.json': '{}\n' }, '.cursor-plugin/plugin.json'],
    ['a plugin file deleted', { 'plugins/shipguard-cursor/README.md': null }, 'plugins/shipguard-cursor/README.md'],
  ])('fails when it touches %s', (_n, files, named) => {
    const r = diff(files as Files)
    expect(r.code, r.out).toBe(1)
    expect(r.out).toContain(named)
    expect(r.out).toMatch(/not a release PR/)
  })
  it('fails when a pin line also carries other changed words', () => {
    const r = diff({ 'docs/guide.md': 'Rebuild: `rebuild-verify.sh 1.0.1` and different words.\n' }, { FAKE_NPM_HAVE: '1.0.1' })
    expect(r.code, r.out).toBe(1)
  })
  it('fails when a pin line is added with a pin of another shape', () => {
    const r = diff({ 'docs/guide.md': 'Rebuild: `rebuild-verify.sh 1.0.0` and more.\nExtra: `rebuild-verify.sh 1.0.0`\n' })
    expect(r.code, r.out).toBe(1)
  })
})

describe('check-public-main diff: a pins PR (only pin lines change, only the version differs)', () => {
  it('passes when npm has the new version, plugin pins and README together', () => {
    const r = diff({ ...ALL_PINS('1.0.1'), 'README.md': `# ShipGuard\n\nRun \`npx ${PIN('1.0.1')} scan\`.\n` }, { FAKE_NPM_HAVE: '1.0.1' })
    expect(r.code, r.out).toBe(0)
    expect(r.out).toMatch(/pins PR/)
  })
  it('fails when npm does not have the version', () => {
    const r = diff(ALL_PINS('1.0.1'), { FAKE_NPM_HAVE: '1.0.0' })
    expect(r.code, r.out).toBe(1)
    expect(r.out).toMatch(/1\.0\.1.*npm has no such version/)
  })
  it('fails closed when npm cannot be reached', () => {
    const r = diff(ALL_PINS('1.0.1'), { FAKE_NPM_OFFLINE: '1', FAKE_NPM_HAVE: '1.0.1' })
    expect(r.code, r.out).toBe(1)
    expect(r.out).toMatch(/could not be reached/)
    expect(r.out).toMatch(/offline fails closed/)
  })
  it('fails when only some plugin pins move (they must agree)', () => {
    const r = diff({ 'plugins/shipguard/hooks/shipguard-gate.sh': HOOK('1.0.1') }, { FAKE_NPM_HAVE: '1.0.1' })
    expect(r.code, r.out).toBe(1)
    expect(r.out).toMatch(/disagree/)
  })
  it('a pin bump of a docs file alone is checked against npm too', () => {
    expect(diff({ 'docs/guide.md': 'Rebuild: `rebuild-verify.sh 1.0.1` and more.\n' }, { FAKE_NPM_HAVE: '1.0.1' }).code).toBe(0)
    expect(diff({ 'docs/guide.md': 'Rebuild: `rebuild-verify.sh 1.0.2` and more.\n' }, { FAKE_NPM_HAVE: '1.0.1' }).code).toBe(1)
  })
})

describe('check-public-main diff: a release PR (version bump in packages/cli/package.json)', () => {
  it('may change README and plugin prose and the docs pins, with no plugin pin moved (npm need not have the version)', () => {
    const r = diff({
      ...BUMP,
      'README.md': `# ShipGuard 1.1\n\nRun \`npx ${PIN('1.1.0')} scan\`.\n`,
      'plugins/shipguard/skills/shipguard/SKILL.md': SKILL('1.0.0') + 'New check text.\n',
      '.claude-plugin/marketplace.json': '{}\n',
    })
    expect(r.code, r.out).toBe(0)
    expect(r.out).toMatch(/release PR/)
  })
  it('fails when it moves the hook PIN (plugins/shipguard/hooks/shipguard-gate.sh)', () => {
    const r = diff({ ...BUMP, 'plugins/shipguard/hooks/shipguard-gate.sh': HOOK('1.1.0') }, { FAKE_NPM_HAVE: '1.1.0' })
    expect(r.code, r.out).toBe(1)
    expect(r.out).toContain('plugins/shipguard/hooks/shipguard-gate.sh -> 1.1.0')
    expect(r.out).toMatch(/separate pins PR/)
  })
  it('fails when it moves a SKILL.md pin or adds a new plugin file with a new pin', () => {
    expect(diff({ ...BUMP, ...ALL_PINS('1.1.0') }).code).toBe(1)
    expect(diff({ ...BUMP, 'plugins/shipguard-new/SKILL.md': SKILL('1.1.0') }).code).toBe(1)
  })
})

describe('check-public-main pins (release gate G14)', () => {
  it('passes when every plugin pin is one version, and with --require-npm when npm has it', () => {
    expect(run(['pins']).code).toBe(0)
    expect(run(['pins', '--require-npm'], { FAKE_NPM_HAVE: '1.0.0' }).code).toBe(0)
  })
  it('fails when the pins are not on npm', () => {
    const r = run(['pins', '--require-npm'], { FAKE_NPM_HAVE: '0.9.0' })
    expect(r.code, r.out).toBe(1)
    expect(r.out).toMatch(/not on npm/)
  })
  it('exits 3 (not a pass) when npm cannot be reached', () => {
    expect(run(['pins', '--require-npm'], { FAKE_NPM_OFFLINE: '1' }).code).toBe(3)
  })
  it('fails when the plugin pins disagree', () => {
    const r2 = new Repo()
    r2.write({ 'plugins/shipguard/hooks/shipguard-gate.sh': HOOK('0.9.0') })
    const r = run(['pins'], {}, r2.dir)
    expect(r.code, r.out).toBe(1)
    expect(r.out).toMatch(/disagree/)
  })
})

describe('check-public-main usage and the CI job', () => {
  it('rejects bad arguments with exit 2', () => {
    expect(run([]).code).toBe(2)
    expect(run(['nope']).code).toBe(2)
    expect(run(['diff', '--base', 'main', '--head', 'main']).code).toBe(2)
  })
  it('real main: the plugin pins of this checkout agree (the release gate G14 input)', () => {
    const r = spawnSync('node', [SCRIPT, 'pins'], { cwd: ROOT, encoding: 'utf-8' })
    expect(r.status, r.stderr).toBe(0)
  })
  type Step = { name?: string; uses?: string; run?: string; env?: Record<string, string>; with?: Record<string, unknown> }
  const ci = parse(readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf-8')) as { permissions: Record<string, string>; jobs: Record<string, { if?: string; steps: Step[] }> }
  it('ci.yml has a public-main job on non-draft pull requests that runs the script with sha env vars, read-only', () => {
    const j = ci.jobs['public-main']
    expect(j.if).toMatch(/pull_request/)
    expect(j.if).toMatch(/draft == false/)
    expect(ci.permissions).toEqual({ contents: 'read' })
    expect(j.steps.find((s) => (s.uses ?? '').startsWith('actions/checkout'))?.with?.['fetch-depth']).toBe(0)
    const s = j.steps.find((x) => x.run?.includes('check-public-main.mjs'))!
    expect(s.run).toBe('node scripts/check-public-main.mjs diff --base "$BASE_SHA" --head "$HEAD_SHA"')
    expect(Object.keys(s.env ?? {}).sort()).toEqual(['BASE_SHA', 'HEAD_SHA'])
    for (const st of j.steps) expect(st.run ?? '').not.toMatch(/\$\{\{/)
  })
  it('the existing ci job is still there and still skips drafts', () => {
    expect(ci.jobs.ci.if).toMatch(/draft == false/)
  })
})
