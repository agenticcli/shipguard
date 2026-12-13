/**
 * scan --write-baseline <file> and scan --baseline <file>: a committed list of fingerprints, so a PR can say
 * "fixed since main" and a second agent can verify a fix on a clean clone. Same format as .shipguard/tracked.json.
 * Spawns the built CLI.
 */
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { cleanupTrees, mkTree, runCli, ENV_KEY_LINE, TEST_ONLY_FAKE_AWS_KEY_CLI } from '../helpers/cli-fixture.js'
import { readBaseline } from '../../src/core/tracking.js'

vi.setConfig({ testTimeout: 60_000 })
const env = { SHIPGUARD_TELEMETRY: '0', DO_NOT_TRACK: '1' }
afterAll(cleanupTrees)

/** Run the scan from inside the project, the way an agent does: relative paths are relative to the folder it is run from. */
const scanIn = (dir: string, extra: string[] = [], mode = '--json') => runCli(['scan', mode, ...extra], { cwd: dir, env })

const project = (extra: Record<string, string> = {}): string =>
  mkTree({ 'package.json': '{"name":"p"}', '.env': ENV_KEY_LINE, 'index.js': 'console.log(1)\n', ...extra }, { git: true })

describe('--write-baseline', () => {
  it('writes the tracking state (fingerprints only) to the named file', async () => {
    const dir = project()
    const run = await scanIn(dir, ['--write-baseline', 'baseline.json'])
    expect(run.code).toBe(0)
    const stored = JSON.parse(readFileSync(join(dir, 'baseline.json'), 'utf-8')) as Record<string, any>
    expect(stored.version).toBe(1)
    expect(Object.keys(stored).sort()).toEqual(['findings', 'runId', 'scope', 'version', 'warnings'])
    expect(stored.findings.length).toBeGreaterThan(0)
    for (const f of [...stored.findings, ...stored.warnings]) expect(Object.keys(f).sort()).toEqual(['file', 'hash', 'rule'])
  })

  it('privacy: no title, explanation, fix text, evidence or matched value is stored', async () => {
    const dir = project()
    const run = await scanIn(dir, ['--write-baseline', 'baseline.json'])
    const raw = readFileSync(join(dir, 'baseline.json'), 'utf-8')
    const found = run.json?.findings as Array<Record<string, unknown>>
    expect(found.length).toBeGreaterThan(0)
    for (const f of found) {
      for (const k of ['title', 'explanation', 'fix', 'evidence', 'recommendation']) {
        if (typeof f[k] === 'string' && (f[k] as string).length > 8) expect(raw, `${k} of ${f.id}`).not.toContain(f[k] as string)
      }
    }
    expect(raw).not.toContain(TEST_ONLY_FAKE_AWS_KEY_CLI)
    expect(raw).not.toContain(TEST_ONLY_FAKE_AWS_KEY_CLI.slice(0, 8))
    // Not even the words of a rule: only the stored keys, rule ids, repo-relative names and 16-hex hashes.
    const stored = JSON.parse(raw) as { findings: Array<{ hash: string }> }
    for (const f of stored.findings) expect(f.hash).toMatch(/^[0-9a-f]{16}$/)
  })

  it('refuses a path outside the project and writes nothing there', async () => {
    const dir = project()
    const run = await scanIn(dir, ['--write-baseline', '../escaped-baseline.json'])
    expect(run.code).toBe(0)
    expect(run.stderr).toMatch(/Not saving the baseline/)
    expect(existsSync(join(dir, '..', 'escaped-baseline.json'))).toBe(false)
  })

  it('refuses a symbolic link as the baseline file', async () => {
    const dir = project()
    const outside = project()
    writeFileSync(join(outside, 'target.json'), 'keep')
    symlinkSync(join(outside, 'target.json'), join(dir, 'baseline.json'))
    const run = await scanIn(dir, ['--write-baseline', 'baseline.json'])
    expect(run.stderr).toMatch(/Not saving the baseline/)
    expect(readFileSync(join(outside, 'target.json'), 'utf-8')).toBe('keep')
  })

  it('a partial (--changed) scan never writes a baseline: a blocker outside the changed files would look fixed', async () => {
    const dir = project()
    const run = await scanIn(dir, ['--changed', '--write-baseline', 'baseline.json'])
    expect(run.stderr).toMatch(/changed files only/)
    expect(existsSync(join(dir, 'baseline.json'))).toBe(false)
  })
})

describe('paths', () => {
  it('relative paths are relative to the folder the command is run from; an absolute path inside the project works with a scan path', async () => {
    const dir = project()
    const run = await runCli(['scan', dir, '--json', '--write-baseline', join(dir, 'out', 'b.json')], { env })
    expect(run.code).toBe(0)
    expect(existsSync(join(dir, 'out', 'b.json'))).toBe(true)
  })
})

describe('--baseline', () => {
  it('compares with the file, not with the last local scan: fixed since the committed baseline', async () => {
    const dir = project()
    const first = await scanIn(dir, ['--write-baseline', 'baseline.json'])
    const blocking = (first.json?.findings as Array<{ id: string; file: string; blocking: boolean }>).filter((f) => f.blocking)
    writeFileSync(join(dir, '.env'), 'AWS_REGION=us-east-1\n')
    // A plain scan in between moves the local state on to the fixed tree.
    await scanIn(dir, [])
    const second = await scanIn(dir, ['--baseline', 'baseline.json'])
    const v = second.json?.verified
    expect(v.compared).toBe(true)
    expect(v.fixed.length).toBe(blocking.length)
    expect(v.fixed[0]).toEqual({ rule: blocking[0].id, file: blocking[0].file, how: 'gone' })
    expect(v.line).toBe(`Verified by rescan: ${blocking.length} of ${blocking.length} fixed, 0 new, 0 ignored`)
  })

  it('a second agent on a clean clone (no local state) can verify against the committed file', async () => {
    const dir = project()
    await scanIn(dir, ['--write-baseline', 'baseline.json'])
    const clone = project({ '.env': 'AWS_REGION=us-east-1\n' })
    writeFileSync(join(clone, 'baseline.json'), readFileSync(join(dir, 'baseline.json')))
    const run = await scanIn(clone, ['--baseline', 'baseline.json'])
    expect(run.json?.verified.compared).toBe(true)
    expect(run.json?.verified.fixed.length).toBeGreaterThan(0)
    expect(run.json?.verified.new).toEqual([])
  })

  it('a baseline with SARIF output marks the fixed finding absent', async () => {
    const dir = project()
    await scanIn(dir, ['--write-baseline', 'baseline.json'])
    writeFileSync(join(dir, '.env'), 'AWS_REGION=us-east-1\n')
    const run = await scanIn(dir, ['--baseline', 'baseline.json'], '--sarif')
    const results = JSON.parse(run.stdout).runs[0].results as Array<{ baselineState?: string }>
    expect(results.some((r) => r.baselineState === 'absent')).toBe(true)
  })

  it('a file that is missing or not a baseline is said out loud, and the scan still runs and is not compared', async () => {
    const dir = project()
    writeFileSync(join(dir, 'bad.json'), '{"nope":true}')
    for (const name of ['missing.json', 'bad.json']) {
      const run = await scanIn(dir, ['--baseline', name])
      expect(run.code).toBe(0)
      expect(run.stderr).toMatch(/Could not read the baseline/)
      expect(run.json?.verified.compared).toBe(false)
      expect(run.json?.verified.note).toMatch(/baseline/)
    }
  })

  it('a baseline with a broken entry does not crash the scan, is not compared and does not read as all clean', async () => {
    const dir = project()
    await scanIn(dir, ['--write-baseline', 'good.json'])
    const good = JSON.parse(readFileSync(join(dir, 'good.json'), 'utf-8')) as Record<string, unknown>
    const body = (extra: Record<string, unknown>) => JSON.stringify({ ...good, ...extra })
    for (const [name, extra] of [['null-finding.json', { findings: [null] }], ['null-warning.json', { warnings: [null, 3] }]] as const) {
      writeFileSync(join(dir, name), body(extra))
      const run = await scanIn(dir, ['--baseline', name])
      expect(run.code, name).toBe(0)
      expect(run.stderr).toMatch(/Could not read the baseline/)
      expect(run.stderr).not.toMatch(/Unhandled|TypeError/)
      expect(run.json?.verified.compared).toBe(false)
      expect(run.json?.verified.fixed).toEqual([])
    }
  })

  it('a baseline from other rules is not compared', async () => {
    const dir = project()
    mkdirSync(join(dir, 'sub'))
    writeFileSync(join(dir, 'b.json'), JSON.stringify({ version: 1, runId: 'r', scope: 'rulebook:other|', findings: [{ rule: 'made_up_rule', file: 'x.ts', hash: '0123456789abcdef' }] }))
    const run = await scanIn(dir, ['--baseline', 'b.json'])
    expect(run.json?.verified.compared).toBe(false)
    expect(run.json?.verified.note).toMatch(/rules differ/)
  })
})

describe('readBaseline', () => {
  it('returns null and warns for a file of the wrong shape', () => {
    const dir = project({ 'b.json': '[1,2]' })
    const warnings: string[] = []
    expect(readBaseline(join(dir, 'b.json'), (m) => warnings.push(m))).toBeNull()
    expect(warnings[0]).toMatch(/Could not read the baseline/)
  })
})
