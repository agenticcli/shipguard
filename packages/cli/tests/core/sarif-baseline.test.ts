/**
 * SARIF baselineState: findings that are new or unchanged since the last scan carry that state; a finding
 * that was fixed comes back as an "absent" result with no rule content in it.
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Finding, ScanResult } from '@agenticcli/shared'
import { toSarif } from '../../src/core/sarif.js'
import { computeVerified, notCompared, stateFrom } from '../../src/core/tracking.js'
import { cleanupTrees, mkTree, runCli, ENV_KEY_LINE } from '../helpers/cli-fixture.js'

vi.setConfig({ testTimeout: 60_000 })
afterAll(cleanupTrees)

const STATES = ['new', 'unchanged', 'updated', 'absent']

const finding = (id: string, file: string, line: number, blocking: boolean): Finding => ({
  id,
  title: `Title of ${id}`,
  severity: blocking ? 'high' : 'medium',
  category: 'secrets',
  file,
  line,
  explanation: `Explanation of ${id} that must not appear on a fixed result.`,
  recommendation: 'Do the thing.',
  fix: `Fix text of ${id} that must not appear on a fixed result.`,
  blocking,
})

const resultOf = (findings: Finding[]): ScanResult =>
  ({ findings, riskScore: {}, filesScanned: 1, timestamp: '2026-01-01T00:00:00.000Z', policyUsed: 'p' }) as unknown as ScanResult

const never = (): boolean => false

describe('SARIF baselineState', () => {
  const before = [finding('made_up_rule_a', 'a.ts', 1, true), finding('made_up_rule_b', 'b.ts', 2, true), finding('made_up_rule_w', 'w.ts', 3, false)]
  const prev = stateFrom('run-1', 'general|', before)
  // rule_a fixed, rule_b still there, rule_n new, rule_w (warning) fixed
  const after = [finding('made_up_rule_b', 'b.ts', 2, true), finding('made_up_rule_n', 'n.ts', 5, true)]
  const verified = computeVerified(prev, 'general|', after, never)
  const log = toSarif(resultOf(after), null, undefined, verified)
  const results = log.runs[0].results as Array<Record<string, any>>

  it('marks new and unchanged findings, and fixed ones as absent', () => {
    const byRule = Object.fromEntries(results.map((r) => [r.ruleId, r.baselineState]))
    expect(byRule).toEqual({
      made_up_rule_b: 'unchanged',
      made_up_rule_n: 'new',
      made_up_rule_a: 'absent',
      made_up_rule_w: 'absent',
    })
  })

  it('every result is well formed SARIF: a message, a known baselineState, a location', () => {
    for (const r of results) {
      expect(typeof r.ruleId).toBe('string')
      expect(typeof r.message?.text).toBe('string')
      expect(STATES).toContain(r.baselineState)
      expect(r.locations?.[0]?.physicalLocation?.artifactLocation?.uri).toEqual(expect.any(String))
      expect(r.partialFingerprints?.occurrence).toEqual(expect.any(String))
    }
  })

  it('an absent result holds no rule content: no title, explanation, fix text or rule entry', () => {
    const absent = results.filter((r) => r.baselineState === 'absent')
    expect(absent.length).toBe(2)
    const text = JSON.stringify(absent)
    expect(text).not.toMatch(/Title of|Explanation of|Fix text of/)
    expect(Object.keys(absent[0]).sort()).toEqual(['baselineState', 'level', 'locations', 'message', 'partialFingerprints', 'ruleId'])
    const ruleIds = (log.runs[0].tool.driver.rules as Array<{ id: string }>).map((r) => r.id)
    expect(ruleIds).not.toContain('made_up_rule_a')
    expect(ruleIds).not.toContain('made_up_rule_w')
  })

  it('an absent result can never become a Code Scanning alert (level none)', () => {
    for (const r of results.filter((x) => x.baselineState === 'absent')) expect(r.level).toBe('none')
  })

  it('a suppressed or out-of-scope earlier finding is not reported as absent (it is not fixed)', () => {
    const v = computeVerified(prev, 'general|', [], (file) => file === 'a.ts')
    const l = toSarif(resultOf([]), null, undefined, v)
    const absent = (l.runs[0].results as Array<Record<string, any>>).map((r) => r.ruleId)
    expect(absent).not.toContain('made_up_rule_a')
    expect(absent).toContain('made_up_rule_b')
  })

  it('with nothing to compare against, no baselineState is written at all', () => {
    const l = toSarif(resultOf(after), null, undefined, notCompared('first run, nothing to compare'))
    for (const r of l.runs[0].results as Array<Record<string, unknown>>) expect(r).not.toHaveProperty('baselineState')
    const plain = toSarif(resultOf(after))
    expect(JSON.stringify(plain)).not.toContain('baselineState')
  })

  it('warnings are not given a state when the earlier run did not track warnings', () => {
    const old = { ...prev, warnings: undefined }
    const v = computeVerified(old, 'general|', [finding('made_up_rule_w', 'w.ts', 3, false)], never)
    const r = (toSarif(resultOf([finding('made_up_rule_w', 'w.ts', 3, false)]), null, undefined, v).runs[0].results as Array<Record<string, unknown>>)[0]
    expect(r).not.toHaveProperty('baselineState')
  })
})

describe('shipguard scan --sarif (end to end)', () => {
  it('the second scan reports the fixed blocker as absent and carries no rule content on it', async () => {
    const dir = mkTree({ 'package.json': '{"name":"p"}', '.env': ENV_KEY_LINE, 'index.js': 'console.log(1)\n' }, { git: true })
    const env = { SHIPGUARD_TELEMETRY: '0', DO_NOT_TRACK: '1' }
    const first = await runCli(['scan', dir, '--sarif', '--general'], { env })
    const firstResults = JSON.parse(first.stdout).runs[0].results as Array<Record<string, unknown>>
    expect(firstResults.length).toBeGreaterThan(0)
    for (const r of firstResults) expect(r).not.toHaveProperty('baselineState')

    writeFileSync(join(dir, '.env'), 'AWS_REGION=us-east-1\n')
    const second = await runCli(['scan', dir, '--sarif', '--general'], { env })
    const results = JSON.parse(second.stdout).runs[0].results as Array<Record<string, any>>
    const absent = results.filter((r) => r.baselineState === 'absent')
    expect(absent.length).toBeGreaterThan(0)
    for (const r of absent) expect(Object.keys(r).sort()).toEqual(['baselineState', 'level', 'locations', 'message', 'partialFingerprints', 'ruleId'])
  })
})
