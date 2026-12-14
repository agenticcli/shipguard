/**
 * The "checked" lines of a clean result: `checked: keys, env files, webhooks, routes, agent setup` and `N rules passed; ...`.
 * True on a clean, complete result only; one source (core/rules-ran.ts) for the screen, the JSON and the hook text.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { cleanChecked, type CleanCheckedInput } from '../../src/core/rules-ran.js'
import { renderScanScreen } from '../../src/core/render.js'
import { passText, type GateTextContext, type ScanSummary } from '../../src/core/gate-text.js'
import { parseScanJson } from '../../src/core/gate-scan.js'
import { ENV_KEY_LINE, cleanupTrees, mkTree, runCli } from '../helpers/cli-fixture.js'
import { finding, result } from './_fixtures.js'

afterAll(cleanupTrees)

const CLEAN: CleanCheckedInput = {
  findings: 0, suppressed: 0, complete: true, notScanned: 0, partial: false, moduleSwitchedOff: false,
  rulesRan: { kind: 'general' }, generalRuleCount: 33, agentSetupChecked: false,
}

describe('cleanChecked', () => {
  it('Free: the four groups and the general rule count; agent setup is not named', () => {
    expect(cleanChecked(CLEAN)).toEqual({ line: 'checked: keys, env files, webhooks, routes', passed: 33, passedLine: '33 rules passed; webhook and route checks found nothing' })
  })

  it('Pro: agent setup is named once its check ran, and the count is the rulebook count', () => {
    const c = cleanChecked({ ...CLEAN, rulesRan: { kind: 'rulebook', count: 41, proCount: 8 }, agentSetupChecked: true })
    expect(c).toEqual({ line: 'checked: keys, env files, webhooks, routes, agent setup', passed: 41, passedLine: '41 rules passed; webhook and route checks found nothing' })
  })

  it('is null the moment anything did not run or anything was found', () => {
    const not: Array<[string, Partial<CleanCheckedInput>]> = [
      ['a finding', { findings: 1 }],
      ['a finding hidden by an ignore comment', { suppressed: 1 }],
      ['an unfinished scan', { complete: false }],
      ['a file not scanned', { notScanned: 2 }],
      ['a partial scan (--changed or --category)', { partial: true }],
      ['a module switched off', { moduleSwitchedOff: true }],
      ['the rulebook did not run in full', { rulesRan: { kind: 'fallback', code: 'RULEBOOK_UNREACHABLE' } }],
      ['only part of the rulebook', { rulesRan: { kind: 'partial', count: 12 } }],
      ['a signed-out run of a Pro account', { rulesRan: { kind: 'general', signedOut: true } }],
      ['an unknown count', { generalRuleCount: null }],
      ['a zero count', { generalRuleCount: 0 }],
    ]
    for (const [why, over] of not) expect(cleanChecked({ ...CLEAN, ...over }), why).toBeNull()
  })
})

const base = { elapsedMs: 200, strict: false, generalRuleCount: 33 }
const checked = { line: 'checked: keys, env files, webhooks, routes, agent setup', passedLine: '41 rules passed; webhook and route checks found nothing' }

describe('the screen', () => {
  it('prints both lines under the verdict on a clean result', () => {
    const lines = renderScanScreen({ ...base, result: result([]), checked }).split('\n')
    expect(lines[0]).toMatch(/^SAFE TO SHIP/)
    expect(lines).toContain(checked.line)
    expect(lines[lines.indexOf(checked.line) + 1]).toBe(checked.passedLine)
  })

  it('prints nothing when there are findings, even if a caller hands the lines in', () => {
    const out = renderScanScreen({ ...base, result: result([finding({ blocking: false, severity: 'low' })]), checked })
    expect(out).not.toContain('rules passed')
    expect(out).not.toContain('checked:')
  })

  it('without the lines the screen is what it was', () => {
    expect(renderScanScreen({ ...base, result: result([]), checked: undefined })).not.toContain('checked:')
  })
})

describe('the hook text', () => {
  const ctx: GateTextContext = {
    kind: 'push', command: 'git push', checked: { dir: '/r', sha: 'a'.repeat(40), label: 'HEAD of main', workingTree: [] },
    warnings: [], reportPath: '.shipguard/reports/latest.md', rerun: 'shipguard scan --strict', rulesNote: null,
  }
  const scan = (over: Partial<ScanSummary> = {}): ScanSummary => ({
    verdict: 'SAFE_TO_SHIP', findings: [], filesScanned: 12, degraded: false, notScanned: [], filesTotal: 12,
    rulesApplied: 41, corpus: 'rulebook', runId: '4f2a91cc', seconds: 1.2, fallbackCode: null, ...over,
  })

  it('prints the same two lines on a clean pass, and nothing without them', () => {
    const text = passText({ ctx, scan: scan({ checked }), gapLine: null }).text.split('\n')
    expect(text).toContain(checked.line)
    expect(text[text.indexOf(checked.line) + 1]).toBe(checked.passedLine)
    expect(passText({ ctx, scan: scan(), gapLine: null }).text).not.toContain('rules passed')
  })

  it('never prints them beside a review verdict', () => {
    expect(passText({ ctx, scan: scan({ verdict: 'REVIEW_BEFORE_SHIP', checked }), gapLine: null }).text).not.toContain('rules passed')
  })

  it('reads them from the scan JSON `rules.checked`, cleaned', () => {
    const json = JSON.stringify({
      verdict: { value: 'SAFE_TO_SHIP', complete: true }, findings: [], coverage: {}, rules: { applied: 41, corpus: 'rulebook', checked: { ...checked, passed: 41 } },
    })
    expect(parseScanJson(json, 1)?.summary.checked).toEqual(checked)
    const bad = JSON.stringify({ verdict: { value: 'SAFE_TO_SHIP', complete: true }, findings: [], coverage: {}, rules: { checked: { line: 3 } } })
    expect(parseScanJson(bad, 1)?.summary.checked).toBeUndefined()
  })
})

describe('the built CLI, Free (screen, JSON and hook-style quiet use the same words)', () => {
  it('a clean repo: the JSON carries the two lines; the screen has no pass wording and shows the code card instead', async () => {
    const dir = mkTree({ 'package.json': '{"name":"x"}', 'src/a.ts': 'export const a = 1\n' })
    const json = (await runCli(['scan', '--json'], { cwd: dir })).json!
    const c = json.rules.checked as { line: string; passed: number; passedLine: string }
    expect(c.line).toBe('checked: keys, env files, webhooks, routes')
    expect(c.passedLine).toBe(`${c.passed} rules passed; webhook and route checks found nothing`)
    expect(c.passed).toBe(json.rules.applied)
    const screen = (await runCli(['scan'], { cwd: dir })).stdout.split('\n')
    expect(screen).not.toContain(c.line)
    expect(screen).not.toContain(c.passedLine)
    expect(screen.some((l) => l.startsWith('╭─ 1 · CODE'))).toBe(true)
  })

  it('a repo with a finding: no lines on the screen, none in the JSON', async () => {
    const dir = mkTree({ 'package.json': '{"name":"x"}', 'config.txt': ENV_KEY_LINE, 'src/a.ts': 'export const a = 1\n' })
    const run = await runCli(['scan', '--json'], { cwd: dir })
    expect(run.json!.findings.length).toBeGreaterThan(0)
    expect('checked' in run.json!.rules).toBe(false)
    expect((await runCli(['scan'], { cwd: dir })).stdout).not.toMatch(/rules passed|checked: /)
  })

  it('a category filter scans part of the rulebook: no lines', async () => {
    const dir = mkTree({ 'package.json': '{"name":"x"}', 'src/a.ts': 'export const a = 1\n' })
    const filtered = (await runCli(['scan', '--json', '--category', 'secrets'], { cwd: dir })).json!
    expect('checked' in filtered.rules).toBe(false)
  })

  it('SHIPGUARD_OFF names a module: the result says what it left out and prints no checked lines', async () => {
    const dir = mkTree({ 'package.json': '{"name":"x"}', 'src/a.ts': 'export const a = 1\n' })
    const off = (await runCli(['scan', '--json'], { cwd: dir, env: { SHIPGUARD_OFF: 'free-agent-checks' } })).json!
    expect('checked' in off.rules).toBe(false)
  })
})
