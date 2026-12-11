// Fake test keys below: assembled at runtime from parts, never valid (rules: tests/helpers/fake-keys.ts).
/**
 * "Verified by rescan": earlier blocking findings tracked across runs, fixed[] with rule, file and how.
 * Spawns the built CLI. The state file holds fingerprints only.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { cleanupTrees, mkTree, runCli, scanJson, ENV_KEY_LINE, TEST_ONLY_FAKE_AWS_KEY_CLI } from '../helpers/cli-fixture.js'
import { computeVerified, stateFrom, verifiedLine, allFixedLine } from '../../src/core/tracking.js'
import type { Finding } from '@agenticcli/shared'

vi.setConfig({ testTimeout: 60_000 })
const env = { SHIPGUARD_TELEMETRY: '0', DO_NOT_TRACK: '1' }

beforeAll(() => {
  // The built CLI must exist (cliPath throws otherwise).
})
afterAll(cleanupTrees)

const project = (extra: Record<string, string> = {}): string =>
  mkTree({ 'package.json': '{"name":"p"}', '.env': ENV_KEY_LINE, 'index.js': 'console.log(1)\n', ...extra }, { git: true })

describe('verified by rescan (end to end)', () => {
  it('first run compares nothing, a rerun after the fix says fixed with rule, file and how', async () => {
    const dir = project()
    const first = await scanJson(dir, [], { env })
    expect(first.json?.verified.compared).toBe(false)
    expect(first.json?.verified.line).toMatch(/^Verified by rescan: 0 of 0 fixed, 0 new, 0 ignored/)
    const blocking = (first.json?.findings as Array<{ id: string; file: string; blocking: boolean }>).filter((f) => f.blocking)
    expect(blocking.length).toBeGreaterThan(0)

    writeFileSync(join(dir, '.env'), 'AWS_REGION=us-east-1\n')
    const second = await scanJson(dir, [], { env })
    const v = second.json?.verified
    expect(v.compared).toBe(true)
    expect(v.fixed.length).toBe(blocking.length)
    expect(v.fixed[0]).toEqual({ rule: blocking[0].id, file: blocking[0].file, how: 'gone' })
    expect(v.new).toEqual([])
    expect(v.line).toBe(`Verified by rescan: ${blocking.length} of ${blocking.length} fixed, 0 new, 0 ignored`)
  })

  it('a deleted file is out of scope, not fixed', async () => {
    const dir = project()
    await scanJson(dir, [], { env })
    rmSync(join(dir, '.env'))
    const second = await scanJson(dir, [], { env })
    const v = second.json?.verified
    expect(v.fixed).toEqual([])
    expect(v.ignored.map((e: { how: string }) => e.how)).toEqual(expect.arrayContaining(['out of scope']))
    expect(v.line).toMatch(/^Verified by rescan: 0 of 0 fixed, 0 new, [1-9]\d* ignored$/)
  })

  it('a new blocking finding is counted as new', async () => {
    const dir = project({ '.env': 'A=1\n' })
    await scanJson(dir, [], { env })
    writeFileSync(join(dir, '.env'), ENV_KEY_LINE)
    const second = await scanJson(dir, [], { env })
    expect(second.json?.verified.new.length).toBeGreaterThan(0)
    expect(second.json?.verified.line).toMatch(/, [1-9]\d* new, 0 ignored$/)
  })

  it('the stored file holds fingerprints only: no value, no title, no explanation, no fix text', async () => {
    const dir = project()
    const run = await scanJson(dir, [], { env })
    const raw = readFileSync(join(dir, '.shipguard/tracked.json'), 'utf-8')
    const stored = JSON.parse(raw) as { findings: Array<Record<string, unknown>> }
    expect(stored.findings.length).toBeGreaterThan(0)
    for (const f of stored.findings) expect(Object.keys(f).sort()).toEqual(['file', 'hash', 'rule'])
    expect(raw).not.toContain(TEST_ONLY_FAKE_AWS_KEY_CLI)
    expect(raw).not.toContain(TEST_ONLY_FAKE_AWS_KEY_CLI.slice(0, 8))
    for (const f of run.json?.findings as Array<{ title: string; explanation: string; fix: string; why: string }>) {
      for (const text of [f.title, f.explanation, f.fix, f.why]) if (text && text.length > 12) expect(raw).not.toContain(text)
    }
    expect(existsSync(join(dir, '.shipguard/tracked.json'))).toBe(true)
  })

  it('a changed-files scan neither compares nor rewrites the state', async () => {
    const dir = project()
    await scanJson(dir, [], { env })
    const before = readFileSync(join(dir, '.shipguard/tracked.json'), 'utf-8')
    const partial = await scanJson(dir, ['--changed'], { env })
    expect(partial.json?.verified.compared).toBe(false)
    expect(partial.json?.verified.line).toMatch(/changed files only/)
    expect(readFileSync(join(dir, '.shipguard/tracked.json'), 'utf-8')).toBe(before)
  })
})

describe('computeVerified (unit)', () => {
  const f = (id: string, file: string, line: number, extra: Partial<Finding> = {}): Finding => ({
    id, title: 'made-up title', severity: 'high', category: 'secrets', file, line,
    explanation: 'made-up explanation', recommendation: 'made-up fix', blocking: true, ...extra,
  })
  const never = (): boolean => false

  it('gone, suppressed and out of scope are told apart; only gone counts as fixed', () => {
    const prev = stateFrom('r1', 's', [f('rule.a', 'a.ts', 1), f('rule.b', 'b.ts', 1), f('rule.c', 'c.ts', 1)])
    const now = [f('rule.b', 'b.ts', 1, { suppressed: true, blocking: false })]
    const v = computeVerified(prev, 's', now, (file) => file === 'c.ts')
    expect(v.fixed).toEqual([{ rule: 'rule.a', file: 'a.ts', how: 'gone' }])
    expect(v.ignored).toEqual([
      { rule: 'rule.b', file: 'b.ts', how: 'suppressed' },
      { rule: 'rule.c', file: 'c.ts', how: 'out of scope' },
    ])
    expect(verifiedLine(v)).toBe('Verified by rescan: 1 of 1 fixed, 0 new, 2 ignored')
  })

  it('moving a finding to another line keeps its identity', () => {
    const prev = stateFrom('r1', 's', [f('rule.a', 'a.ts', 3)])
    const v = computeVerified(prev, 's', [f('rule.a', 'a.ts', 40)], never)
    expect(v.fixed).toEqual([])
    expect(v.new).toEqual([])
    expect(v.open).toBe(1)
  })

  it('a different rule scope is never compared', () => {
    const prev = stateFrom('r1', 'general|', [f('rule.a', 'a.ts', 1)])
    const v = computeVerified(prev, 'rulebook:9|', [], never)
    expect(v.compared).toBe(false)
    expect(v.fixed).toEqual([])
  })

  it('all fixed prints the fixed line only when nothing blocks', () => {
    const prev = stateFrom('r1', 's', [f('rule.a', 'a.ts', 1)])
    const v = computeVerified(prev, 's', [], never)
    expect(allFixedLine(v, 0)).toBe('Fixed: all 1 earlier blocking findings are gone.')
    expect(allFixedLine(v, 2)).toBeNull()
  })

  it('the state never carries content fields', () => {
    const state = stateFrom('r1', 's', [f('rule.a', 'a.ts', 1, { evidence: 'SECRET-MATCH-TEXT', fix: 'PRO-FIX-TEXT', why: 'PRO-WHY-TEXT', matcherType: 'pattern' })])
    const raw = JSON.stringify(state)
    for (const banned of ['SECRET-MATCH-TEXT', 'PRO-FIX-TEXT', 'PRO-WHY-TEXT', 'made-up explanation', 'made-up title', 'pattern']) expect(raw).not.toContain(banned)
  })
})
