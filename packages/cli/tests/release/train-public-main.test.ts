/**
 * Release train: scripts/check-public-main.mjs (the CI check for public main, plan MF5), keyed on the base and head
 * BRANCH, in throw-away git repos with a fake `npm` on PATH (no network). Covers: a PR to main that touches plugins /
 * README / pin lines fails unless it is a release PR (head next/<version> AND a version bump to it) or a pins PR (head
 * pins/<version>, a version npm has); PRs into next/<version> follow the stop rules; the plugin test constant counts as
 * a pin; CI runs the base branch's copy of the script.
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
const CONST = 'packages/cli/tests/plugins/agent-plugins.test.ts'
const CONST_TXT = (v: string) => `const PIN = '${PIN(v)}'\n`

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
      [CONST]: CONST_TXT('1.0.0'),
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
/** A PR with the given files, from head branch `head` into base branch `baseRef` (default main). */
const diff = (files: Files, head = 'feature/x', env: Record<string, string> = {}, baseRef = 'main') => {
  const { base, head: sha } = repo.pr(files)
  return run(['diff', '--base', base, '--head', sha, '--head-ref', head, '--base-ref', baseRef], env)
}
const BUMP = { 'packages/cli/package.json': '{"name":"@agenticcli/shipguard","version":"1.1.0"}\n' }
const ALL_PINS = (v: string): Files => ({
  'plugins/shipguard/hooks/shipguard-gate.sh': HOOK(v),
  'plugins/shipguard/skills/shipguard/SKILL.md': SKILL(v),
  'plugins/shipguard-cursor/README.md': `Install: npx ${PIN(v)} setup\n`,
  [CONST]: CONST_TXT(v),
})

describe('a PR to main that is not a release or pins PR', () => {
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
    ['the plugin test constant', { [CONST]: CONST_TXT('1.0.1') }, CONST],
  ])('fails when it touches %s', (_n, files, named) => {
    const r = diff(files as Files)
    expect(r.code, r.out).toBe(1)
    expect(r.out).toContain(named)
    expect(r.out).toMatch(/touches public-main files/)
  })
  it('fails from a head that is neither next/<version> nor pins/<version> even when the change looks like a pin bump', () => {
    const r = diff(ALL_PINS('1.0.1'), 'feature/x', { FAKE_NPM_HAVE: '1.0.1' })
    expect(r.code, r.out).toBe(1)
  })
  it('fails for a fork PR (empty head ref) and for look-alike branch names', () => {
    for (const head of ['', 'next/1.1', 'next/1.1.0-rc', 'xnext/1.1.0', 'pins/latest', 'next']) {
      expect(diff({ 'README.md': '# changed\n' }, head).code, head).toBe(1)
    }
  })
  it('fails a version bump from any head that is not next/<version> (README edit + bump, bump alone)', () => {
    const a = diff({ ...BUMP, 'README.md': '# ShipGuard 1.1\n' }, 'feature/x')
    expect(a.code, a.out).toBe(1)
    expect(a.out).toMatch(/only a release PR/)
    expect(diff(BUMP, 'feature/x').code).toBe(1)
    expect(diff(BUMP, '').code).toBe(1)
  })
})

describe('a pins PR (head pins/<version>)', () => {
  const PINS_README = { 'README.md': `# ShipGuard\n\nRun \`npx ${PIN('1.0.1')} scan\`.\n` }
  it('passes when npm has the version: plugin pins, test constant and README move together', () => {
    const r = diff({ ...ALL_PINS('1.0.1'), ...PINS_README }, 'pins/1.0.1', { FAKE_NPM_HAVE: '1.0.1' })
    expect(r.code, r.out).toBe(0)
    expect(r.out).toMatch(/pins PR/)
  })
  it('fails when npm does not have the version (fixture: pin ahead of npm)', () => {
    const r = diff(ALL_PINS('1.0.1'), 'pins/1.0.1', { FAKE_NPM_HAVE: '1.0.0' })
    expect(r.code, r.out).toBe(1)
    expect(r.out).toMatch(/1\.0\.1.*npm has no such version/)
  })
  it('fails closed when npm cannot be reached', () => {
    const r = diff(ALL_PINS('1.0.1'), 'pins/1.0.1', { FAKE_NPM_OFFLINE: '1', FAKE_NPM_HAVE: '1.0.1' })
    expect(r.code, r.out).toBe(1)
    expect(r.out).toMatch(/could not be reached/)
    expect(r.out).toMatch(/offline fails closed/)
  })
  it('fails when only some plugin pins move (the test constant is one of them)', () => {
    const r = diff({ 'plugins/shipguard/hooks/shipguard-gate.sh': HOOK('1.0.1') }, 'pins/1.0.1', { FAKE_NPM_HAVE: '1.0.1' })
    expect(r.code, r.out).toBe(1)
    expect(r.out).toMatch(/disagree/)
    const { ...partial } = ALL_PINS('1.0.1')
    delete partial[CONST]
    expect(diff(partial, 'pins/1.0.1', { FAKE_NPM_HAVE: '1.0.1' }).code).toBe(1)
  })
  it('fails when the pin is not the branch version, or the PR changes more than the version in pin lines', () => {
    expect(diff(ALL_PINS('1.0.2'), 'pins/1.0.1', { FAKE_NPM_HAVE: '1.0.1,1.0.2' }).code).toBe(1)
    expect(diff({ ...ALL_PINS('1.0.1'), 'src/a.ts': 'export const a = 3\n' }, 'pins/1.0.1', { FAKE_NPM_HAVE: '1.0.1' }).code).toBe(1)
    expect(diff({ 'docs/guide.md': 'Rebuild: `rebuild-verify.sh 1.0.1` and different words.\n' }, 'pins/1.0.1', { FAKE_NPM_HAVE: '1.0.1' }).code).toBe(1)
    expect(diff({ ...ALL_PINS('1.0.1'), ...BUMP }, 'pins/1.0.1', { FAKE_NPM_HAVE: '1.0.1' }).code).toBe(1)
  })
  it('a docs pin bump alone is checked against npm too', () => {
    expect(diff({ 'docs/guide.md': 'Rebuild: `rebuild-verify.sh 1.0.1` and more.\n' }, 'pins/1.0.1', { FAKE_NPM_HAVE: '1.0.1' }).code).toBe(0)
    expect(diff({ 'docs/guide.md': 'Rebuild: `rebuild-verify.sh 1.0.2` and more.\n' }, 'pins/1.0.2', { FAKE_NPM_HAVE: '1.0.1' }).code).toBe(1)
  })
})

describe('a release PR (head next/<version> that bumps the version to <version>)', () => {
  it('may change README, plugin prose and the docs pins with no plugin pin moved (npm need not have the version)', () => {
    const r = diff(
      {
        ...BUMP,
        'README.md': `# ShipGuard 1.1\n\nRun \`npx ${PIN('1.1.0')} scan\`.\n`,
        'plugins/shipguard/skills/shipguard/SKILL.md': SKILL('1.0.0') + 'New check text.\n',
        '.claude-plugin/marketplace.json': '{}\n',
      },
      'next/1.1.0',
    )
    expect(r.code, r.out).toBe(0)
    expect(r.out).toMatch(/release PR next\/1\.1\.0/)
  })
  it('fails when the head is not next/<version>: README edit + version bump (scratch case), fork, other names', () => {
    const files = { ...BUMP, 'README.md': '# ShipGuard 1.1\n' }
    for (const head of ['feature/x', 'release/1.1.0', 'pins/1.1.0', '']) expect(diff(files, head).code, head).toBe(1)
  })
  it('fails when the branch version and the bumped version differ, or there is no bump', () => {
    const a = diff({ ...BUMP, 'README.md': '# x\n' }, 'next/1.2.0')
    expect(a.code, a.out).toBe(1)
    expect(a.out).toMatch(/must bump .* to 1\.2\.0/)
    expect(diff({ 'README.md': '# x\n' }, 'next/1.1.0').code).toBe(1)
  })
  it('fails when it moves the hook PIN (plugins/shipguard/hooks/shipguard-gate.sh)', () => {
    const r = diff({ ...BUMP, 'plugins/shipguard/hooks/shipguard-gate.sh': HOOK('1.1.0') }, 'next/1.1.0', { FAKE_NPM_HAVE: '1.1.0' })
    expect(r.code, r.out).toBe(1)
    expect(r.out).toContain('plugins/shipguard/hooks/shipguard-gate.sh -> 1.1.0')
    expect(r.out).toMatch(/separate pins PR/)
  })
  it('fails when it moves a SKILL.md pin, the plugin test constant, or adds a new plugin file with a new pin', () => {
    expect(diff({ ...BUMP, ...ALL_PINS('1.1.0') }, 'next/1.1.0').code).toBe(1)
    const c = diff({ ...BUMP, [CONST]: CONST_TXT('1.1.0') }, 'next/1.1.0')
    expect(c.code, c.out).toBe(1)
    expect(c.out).toContain(CONST)
    expect(diff({ ...BUMP, 'plugins/shipguard-new/SKILL.md': SKILL('1.1.0') }, 'next/1.1.0').code).toBe(1)
  })
})

describe('a PR into a stop branch next/<version> (stop rules)', () => {
  it('may change plugin, README and listing files', () => {
    const r = diff({ 'README.md': '# new checks\n', 'plugins/shipguard/skills/shipguard/SKILL.md': SKILL('1.0.0') + 'More.\n', '.cursor-plugin/plugin.json': '{}\n' }, 'wp-36/early-catch', {}, 'next/1.1.0')
    expect(r.code, r.out).toBe(0)
    expect(r.out).toMatch(/stop rules/)
  })
  it('may not move a plugin pin or the test constant, or bump the version', () => {
    const a = diff(ALL_PINS('1.0.1'), 'wp-36/x', { FAKE_NPM_HAVE: '1.0.1' }, 'next/1.1.0')
    expect(a.code, a.out).toBe(1)
    expect(a.out).toMatch(/moves plugin pins/)
    expect(diff({ [CONST]: CONST_TXT('1.0.1') }, 'wp-36/x', {}, 'next/1.1.0').code).toBe(1)
    const b = diff(BUMP, 'wp-36/x', {}, 'next/1.1.0')
    expect(b.code, b.out).toBe(1)
    expect(b.out).toMatch(/version moves only in the release PR/)
  })
  it('a base that is neither main nor next/<version> is not guarded (NOTE, exit 0)', () => {
    const r = diff({ 'README.md': '# x\n' }, 'feature/x', {}, 'some-integration-branch')
    expect(r.code, r.out).toBe(0)
    expect(r.out).toMatch(/NOTE: base branch some-integration-branch is not guarded/)
  })
})

describe('check-public-main pins (release gate G14)', () => {
  it('passes when every plugin pin is one version, and with --require-npm when npm has it', () => {
    expect(run(['pins']).code).toBe(0)
    expect(run(['pins', '--require-npm'], { FAKE_NPM_HAVE: '1.0.0' }).code).toBe(0)
  })
  it('fails when the pins are not on npm', () => {
    const r = run(['pins', '--require-npm'], { FAKE_NPM_HAVE: '0.9.0' })
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/not on npm/)
  })
  it('exits 3 (not a pass) when npm cannot be reached', () => {
    expect(run(['pins', '--require-npm'], { FAKE_NPM_OFFLINE: '1' }).code).toBe(3)
  })
  it('fails when the plugin pins disagree, also when only the plugin test constant differs', () => {
    for (const files of [{ 'plugins/shipguard/hooks/shipguard-gate.sh': HOOK('0.9.0') }, { [CONST]: CONST_TXT('0.9.0') }]) {
      const r2 = new Repo()
      r2.write(files)
      const r = run(['pins'], {}, r2.dir)
      expect(r.code, r.out).toBe(1)
      expect(r.out).toMatch(/disagree/)
    }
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
  const raw = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf-8')
  const ci = parse(raw) as { on: Record<string, unknown>; permissions: Record<string, string>; jobs: Record<string, { if?: string; steps: Step[] }> }
  const j = ci.jobs['public-main']
  const step = j.steps.find((x) => x.run?.includes('check-public-main.mjs'))!
  it('ci.yml has a public-main job on non-draft pull requests, read-only, plain pull_request (never pull_request_target)', () => {
    expect(j.if).toMatch(/pull_request/)
    expect(j.if).toMatch(/draft == false/)
    expect(ci.permissions).toEqual({ contents: 'read' })
    expect(Object.keys(ci.on)).toEqual(['pull_request', 'push'])
    expect(raw.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n')).not.toMatch(/pull_request_target/)
    expect(j.steps.find((s) => (s.uses ?? '').startsWith('actions/checkout'))?.with?.['fetch-depth']).toBe(0)
    for (const st of j.steps) expect(st.run ?? '').not.toMatch(/\$\{\{/)
  })
  it('the job runs the BASE branch copy of the script, never the PR copy', () => {
    expect(step.run).toContain('git show "$BASE_SHA:scripts/check-public-main.mjs" > "$RUNNER_TEMP/check-public-main.mjs"')
    expect(step.run).toContain('node "$RUNNER_TEMP/check-public-main.mjs" diff --base "$BASE_SHA" --head "$HEAD_SHA" --head-ref "$HEAD_REF" --base-ref "$BASE_REF"')
    expect(step.run).not.toMatch(/node scripts\/check-public-main/)
    expect(Object.keys(step.env ?? {}).sort()).toEqual(['BASE_REF', 'BASE_SHA', 'HEAD_REF', 'HEAD_SHA'])
  })
  it('a fork PR gets an empty head ref, so it can never look like a release or pins PR', () => {
    expect(step.env!.HEAD_REF).toMatch(/head\.repo\.full_name == github\.repository && github\.event\.pull_request\.head\.ref \|\| ''/)
  })
  it('when the script is on neither base nor head the job fails (guard removed), when only the head has it it warns once', () => {
    expect(step.run).toMatch(/elif git cat-file -e "\$HEAD_SHA:scripts\/check-public-main\.mjs"[\s\S]*::warning::[\s\S]*else[\s\S]*::error::[\s\S]*exit 1/)
    expect(spawnSync('bash', ['-n'], { input: step.run!, encoding: 'utf-8' }).status).toBe(0)
  })
  it('the existing ci job is still there and still skips drafts', () => {
    expect(ci.jobs.ci.if).toMatch(/draft == false/)
  })
})
