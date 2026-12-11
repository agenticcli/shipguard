/**
 * The same-result workflow: release-triggered only, Free rules only, no secrets, minutes estimate before any scan.
 * Also the script it runs: identical scans pass, a scan that differs fails, a bad repo list stops.
 * The workflow itself is never run here.
 */
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { parse } from 'yaml'

const ROOT = resolve(__dirname, '..', '..', '..', '..')
const SCRIPT = join(ROOT, 'scripts', 'same-result.mjs')
const workflowText = readFileSync(join(ROOT, '.github', 'workflows', 'same-result.yml'), 'utf8')
const wf = parse(workflowText) as {
  on: Record<string, unknown>
  permissions: Record<string, string>
  jobs: Record<string, { needs?: string; steps: Array<{ uses?: string; run?: string; env?: Record<string, string> }> }>
}

const dirs: string[] = []
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'same-result-test-'))
  dirs.push(d)
  return d
}
const node = (args: string[]) => spawnSync('node', [SCRIPT, ...args], { encoding: 'utf8' })

describe('same-result workflow file', () => {
  it('runs on a published release only', () => {
    expect(Object.keys(wf.on)).toEqual(['release'])
    expect(wf.on.release).toEqual({ types: ['published'] })
  })

  it('reads contents only and uses no secret, no token and no Pro key', () => {
    expect(wf.permissions).toEqual({ contents: 'read' })
    expect(workflowText).not.toMatch(/secrets\.|GITHUB_TOKEN|SHIPGUARD_API|--pro\b|id-token/)
  })

  it('every action is pinned to a full commit', () => {
    const uses = Object.values(wf.jobs).flatMap((j) => j.steps.map((s) => s.uses).filter(Boolean)) as string[]
    expect(uses.length).toBeGreaterThan(0)
    for (const u of uses) expect(u).toMatch(/@[0-9a-f]{40}$/)
  })

  it('the minutes estimate is printed by a job that every scan job waits for', () => {
    expect(wf.jobs['same-result'].needs).toBe('estimate')
    const estimate = wf.jobs.estimate.steps.map((s) => s.run ?? '').join('\n')
    expect(estimate).toMatch(/runner minutes/)
    expect(estimate).toMatch(/Estimated, not measured/)
    expect(estimate).toMatch(/same-result\.mjs count/)
  })

  it('scans 10 times per repo with the script, which uses the Free rules only', () => {
    const run = wf.jobs['same-result'].steps.map((s) => s.run ?? '').join('\n')
    expect(run).toMatch(/same-result\.mjs run .*--runs 10/)
    expect(readFileSync(SCRIPT, 'utf8')).toContain("'--general'")
  })
})

describe('scripts/same-result.mjs', () => {
  const fakeCli = (body: string): string => {
    const d = tmp()
    const p = join(d, 'cli.mjs')
    writeFileSync(p, body)
    chmodSync(p, 0o755)
    return p
  }
  const project = (): string => {
    const d = tmp()
    writeFileSync(join(d, 'package.json'), '{"name":"x"}')
    return d
  }

  it('identical findings pass even though time, run id and elapsed time differ', () => {
    const cli = fakeCli(`console.log(JSON.stringify({timestamp:String(Math.random()),runId:String(Math.random()),elapsedMs:Math.random(),findings:[{id:'made.up.rule',file:'a.ts'}],verdict:{value:'DO_NOT_SHIP'}}))`)
    const r = node(['run', '--dir', project(), '--cli', cli, '--runs', '4'])
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout).toMatch(/^SAME-RESULT\|PASS\|.*\|runs=4\|distinct=1\|/)
  })

  it('the once-per-machine upgrade line (plan.recommendation) may differ between runs; the rest of plan may not', () => {
    const cli = (field: string) =>
      fakeCli(`import { existsSync, writeFileSync } from 'node:fs'
const mark = process.env.HOME + '/seen'
const seen = existsSync(mark); if (!seen) writeFileSync(mark, '1')
console.log(JSON.stringify({ findings: [], plan: { ${field}: seen ? 'b' : 'a', other: 'same' } }))`)
    const shown = node(['run', '--dir', project(), '--cli', cli('recommendation'), '--runs', '3'])
    expect(shown.status, shown.stderr).toBe(0)
    const planChange = node(['run', '--dir', project(), '--cli', cli('tier'), '--runs', '3'])
    expect(planChange.status).toBe(1)
  })

  it('a finding that appears in only some runs fails', () => {
    const cli = fakeCli(`console.log(JSON.stringify({findings: Math.random() < 0.5 ? [] : [{id:'made.up.rule',file:'a.ts'}]}))`)
    const r = node(['run', '--dir', project(), '--cli', cli, '--runs', '30'])
    expect(r.status).toBe(1)
    expect(r.stdout).toMatch(/SAME-RESULT\|FAIL\|/)
  })

  it('a scan that fails is an error, never a pass', () => {
    const cli = fakeCli('process.exit(3)')
    const r = node(['run', '--dir', project(), '--cli', cli, '--runs', '2'])
    expect(r.status).toBe(2)
    expect(r.stderr).toMatch(/SAME-RESULT\|ERROR\|scan failed/)
  })

  it('count reads pinned lines only and refuses a branch name or a bad line', () => {
    const d = tmp()
    const good = join(d, 'good.txt')
    writeFileSync(good, `# comment\nhttps://example.com/org/one ${'a'.repeat(40)}\n\nhttps://example.com/org/two ${'b'.repeat(40)} # note\n`)
    expect(node(['count', '--repos', good]).stdout.trim()).toBe('2')
    const bad = join(d, 'bad.txt')
    writeFileSync(bad, 'https://example.com/org/one main\n')
    const r = node(['count', '--repos', bad])
    expect(r.status).toBe(2)
    expect(r.stderr).toMatch(/bad line/)
  })

  it('the shipped repo list is not read as a pass: fewer than 20 lines stops the estimate job', () => {
    const r = node(['count', '--repos', join(ROOT, 'scripts', 'same-result-repos.txt')])
    expect(r.status).toBe(0)
    const estimate = wf.jobs.estimate.steps.map((s) => s.run ?? '').join('\n')
    expect(estimate).toMatch(/-ne "\$WANT"/)
    expect(estimate).toMatch(/exit 1/)
  })
})
