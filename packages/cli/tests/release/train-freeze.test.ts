/**
 * Release train: merge freeze from the rc cut to the tag (scripts/check-preflight.sh --require-main-head, a fake `gh`
 * on PATH, no network) and the stop checks added to scripts/release-gate.sh (G13, G14).
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
const TARBALL_BYTES = 'preflight-tarball-bytes'
const TARBALL_SHA = createHash('sha256').update(TARBALL_BYTES).digest('hex')
/** Fake gh: `run download` writes `artifact` as the one .tgz into --dir (null = the download fails, 2 = two files). */
function fakeGh(main: string | null, artifact: string | null | 2 = TARBALL_BYTES): string {
  const d = mkdtempSync(join(tmpdir(), 'fz-'))
  made.push(d)
  writeFileSync(join(d, 'runs.json'), GREEN)
  writeFileSync(
    join(d, 'gh'),
    `#!/bin/sh
echo "$@" >> "${d}/calls"
case "$*" in
  *git/ref/heads/main*) ${main === null ? 'echo boom >&2; exit 1' : `echo "${main}"`} ;;
  "run download"*)
    ${artifact === null ? 'echo nope >&2; exit 1' : `while [ $# -gt 0 ]; do [ "$1" = "--dir" ] && out="$2"; shift; done
    printf '%s' '${artifact === 2 ? TARBALL_BYTES : artifact}' > "$out/a.tgz"${artifact === 2 ? `; printf x > "$out/b.tgz"` : ''}`} ;;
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

describe('the approval binds to the build: check-preflight.sh --expect-sha256', () => {
  const ARGS = [SHA, '--require-main-head', '--expect-sha256']
  it('passes when the approval names the sha256 of the tarball the green preflight run uploaded', () => {
    const bin = fakeGh(SHA)
    const r = run([...ARGS, TARBALL_SHA], bin)
    expect(r.code, r.out).toBe(0)
    expect(r.out).toMatch(/tarball sha256 equals the approved sha256/)
    expect(readFileSync(join(bin, 'calls'), 'utf-8')).toContain('run download 1 --repo o/r --name release-preflight-tarball')
  })
  it('refuses when the approval names a different sha256 (fixture: the approval is for another build)', () => {
    const other = createHash('sha256').update('another build').digest('hex')
    const r = run([...ARGS, other], fakeGh(SHA))
    expect(r.code, r.out).toBe(1)
    expect(r.out).toMatch(/the approved tarball sha256 is/)
    expect(r.out).toContain(other)
    expect(r.out).toContain(TARBALL_SHA)
  })
  it('hashes the downloaded tarball itself: a swapped artifact is refused', () => {
    expect(run([...ARGS, TARBALL_SHA], fakeGh(SHA, 'swapped bytes')).code).toBe(1)
  })
  it('fails closed when the artifact cannot be downloaded or is not exactly one tarball', () => {
    expect(run([...ARGS, TARBALL_SHA], fakeGh(SHA, null)).code).toBe(1)
    const r = run([...ARGS, TARBALL_SHA], fakeGh(SHA, 2))
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/exactly one \.tgz/)
  })
  it('still refuses a moved main even when the sha256 matches, and with no green run', () => {
    expect(run([...ARGS, TARBALL_SHA], fakeGh(MOVED)).code).toBe(1)
    const bin = fakeGh(SHA)
    writeFileSync(join(bin, 'runs.json'), JSON.stringify({ workflow_runs: [] }))
    expect(run([...ARGS, TARBALL_SHA], bin).code).toBe(1)
  })
  it('rejects a malformed or EMPTY sha256 with exit 2 and makes no call (an empty sha256 is never "no binding")', () => {
    const bin = fakeGh(SHA)
    for (const bad of ['', 'abc', 'A'.repeat(64), `${TARBALL_SHA}0`]) expect(run([...ARGS, bad], bin).code, `'${bad}'`).toBe(2)
    expect(existsSync(join(bin, 'calls'))).toBe(false)
  })
  it('a trailing --expect-sha256 with no value also fails', () => {
    expect(run([SHA, '--expect-sha256'], fakeGh(SHA)).code).not.toBe(0)
  })
  it('release-tag.yml refuses an empty or malformed tarball_sha256 before it calls the script', () => {
    const w = parse(read('.github/workflows/release-tag.yml')) as { jobs: { tag: { steps: { name?: string; run?: string; env?: Record<string, string> }[] } } }
    const steps = w.jobs.tag.steps
    const v = steps.findIndex((s) => s.env?.APPROVED_SHA256 && !s.run?.includes('check-preflight'))
    const c = steps.findIndex((s) => s.run?.includes('check-preflight'))
    expect(v).toBeGreaterThanOrEqual(0)
    expect(v).toBeLessThan(c)
    for (const [input, ok] of [['', false], ['abc', false], ['A'.repeat(64), false], [TARBALL_SHA, true]] as const) {
      const r = spawnSync('bash', ['-c', steps[v].run!], { env: { ...process.env, APPROVED_SHA256: input }, encoding: 'utf-8' })
      expect(r.status === 0, `'${input}'`).toBe(ok)
    }
  })
  it('without the flag no artifact is downloaded (release.yml)', () => {
    const bin = fakeGh(SHA)
    expect(run([SHA], bin).code).toBe(0)
    expect(readFileSync(join(bin, 'calls'), 'utf-8')).not.toContain('run download')
  })
  it('release-tag.yml has a required tarball_sha256 input and passes it, through env, to the check', () => {
    const w = parse(read('.github/workflows/release-tag.yml')) as {
      on: { workflow_dispatch: { inputs: Record<string, { required: boolean; type: string }> } }
      jobs: { tag: { steps: { run?: string; env?: Record<string, string> }[] } }
    }
    expect(w.on.workflow_dispatch.inputs.tarball_sha256).toMatchObject({ required: true, type: 'string' })
    const s = w.jobs.tag.steps.find((x) => x.run?.includes('check-preflight.sh'))!
    expect(s.env?.APPROVED_SHA256).toBe('${{ inputs.tarball_sha256 }}')
    expect(s.run).toBe('bash scripts/check-preflight.sh "$GITHUB_SHA" --require-main-head --expect-sha256 "$APPROVED_SHA256"')
  })
  it('release-preflight.yml uploads the tarball (not only its sha) as release-preflight-tarball for 30 days', () => {
    const w = parse(read('.github/workflows/release-preflight.yml')) as { jobs: { preflight: { steps: { uses?: string; with?: Record<string, unknown> }[] } } }
    const up = w.jobs.preflight.steps.find((x) => (x.uses ?? '').startsWith('actions/upload-artifact@'))!
    expect(up.with).toMatchObject({ name: 'release-preflight-tarball', path: '${{ steps.gate.outputs.pack-dir }}/', 'if-no-files-found': 'error', 'retention-days': 30 })
    expect(up.uses).toMatch(/^actions\/upload-artifact@[0-9a-f]{40}$/)
  })
  it('RELEASING.md carries the one-time ARM-vs-hosted compare command', () => {
    const t = read('RELEASING.md')
    expect(t).toContain('gh run download')
    expect(t).toContain('release-preflight-tarball')
    expect(t).toMatch(/sha256sum .*hosted.*arm|sha256sum .*arm.*hosted/s)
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

describe('release.yml publishes only the tarball the approval names', () => {
  type Step = { name?: string; run?: string; env?: Record<string, string> }
  const w = parse(read('.github/workflows/release.yml')) as {
    on: { workflow_dispatch: { inputs: Record<string, { type: string }> } }
    jobs: { publish: { steps: Step[] }; 'verify-preflight': { steps: Step[] } }
  }
  const pub = w.jobs.publish.steps
  const step = pub.find((s) => s.name === 'Tarball must equal the approved sha256')!
  const tryStep = (goSha: string, bytes: string): number => {
    const d = mkdtempSync(join(tmpdir(), 'rp-'))
    made.push(d)
    writeFileSync(join(d, 'pkg.tgz'), bytes)
    return spawnSync('bash', ['-c', step.run!], { cwd: d, env: { ...process.env, TARBALL: 'pkg.tgz', APPROVED_SHA256: goSha }, encoding: 'utf-8' }).status ?? -1
  }
  it('takes the approved sha256 as a dispatch input and checks it before the publish step', () => {
    expect(w.on.workflow_dispatch.inputs.tarball_sha256.type).toBe('string')
    expect(step.env?.APPROVED_SHA256).toBe('${{ inputs.tarball_sha256 }}')
    const at = pub.indexOf(step)
    expect(at).toBeGreaterThan(-1)
    expect(at).toBeLessThan(pub.findIndex((s) => s.name === 'Publish to npm with provenance'))
  })
  it('a tarball with a different sha256 is refused, an empty or malformed sha256 is refused, the named one passes', () => {
    const good = createHash('sha256').update('bytes').digest('hex')
    expect(tryStep(good, 'other bytes')).not.toBe(0)
    expect(tryStep('', 'bytes')).not.toBe(0)
    expect(tryStep('A'.repeat(64), 'bytes')).not.toBe(0)
    expect(tryStep(good, 'bytes')).toBe(0)
  })
  it('verify-preflight also binds the preflight tarball to the approved sha256, and release-tag.yml passes it on', () => {
    const s = w.jobs['verify-preflight'].steps.find((x) => x.run?.includes('--expect-sha256'))!
    expect(s.env?.APPROVED_SHA256).toBe('${{ inputs.tarball_sha256 }}')
    expect(read('.github/workflows/release-tag.yml')).toContain('release.yml --repo "$GITHUB_REPOSITORY" --ref "v$VERSION" -f tarball_sha256="$APPROVED_SHA256"')
  })
})
