/**
 * "Pro rules did not run" reaches every channel an agent reads, not only the human screen:
 * the JSON `rules.proRules` block, the --quiet line, the gate/hook note, the SARIF run notification and the
 * `rules.fallback.message` text. The human screen prints the sentence for a signed-out Free scan only when Pro was
 * expected (a Pro login that cannot be used, or an earlier scan of this repo with Pro findings).
 */
import { afterEach, describe, expect, it } from 'vitest'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { proRulesStatus } from '../../src/core/rules-ran.js'
import { renderQuietLine } from '../../src/core/render.js'
import { toSarif } from '../../src/core/sarif.js'
import { fallbackMessage } from '../../src/core/plan-lines.js'
import { parseScanJson } from '../../src/core/gate-scan.js'
import { runGate } from '../../src/commands/gate.js'
import { openHistoryStore } from '../../src/core/history/store.js'
import { resolveRepoIdentity } from '../../src/core/history/index.js'
import { loadPolicy } from '../../src/core/policy.js'
import { CLI_VERSION } from '../../src/core/telemetry.js'
import { runRulebookStep, type FetchProRulesFn } from '../../src/core/rulebook-step.js'
import type { PlanEnv } from '../../src/core/plan-client.js'
import { cleanupTrees, mkTree, runCli, scanJson } from '../helpers/cli-fixture.js'
import { claudeInput, cleanup as cleanupGate, fakeScan, mkDeps, mkRepo } from '../gate/gate-fixtures.js'
import { result } from '../output/_fixtures.js'

const SENTENCE = 'Pro rules did not run'
const homes: string[] = []
afterEach(() => {
  cleanupTrees()
  cleanupGate()
  for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true })
})
const newHome = (): string => {
  const h = mkdtempSync(join(tmpdir(), 'sg-prostatus-'))
  homes.push(h)
  return h
}
const env = (home: string) => ({ HOME: home, SHIPGUARD_TELEMETRY: '0', DO_NOT_TRACK: '1' })
const proj = () => mkTree({ 'package.json': JSON.stringify({ name: 'a' }), 'index.js': 'console.log(1)\n' }, { git: true })

describe('proRulesStatus', () => {
  const base = { rulebookRan: false, fallbackCode: null, signedIn: false, general: false }
  it('a rulebook run that used the rulebook: ran, no reason, no message', () => {
    expect(proRulesStatus({ ...base, rulebookRan: true, signedIn: true })).toEqual({ ran: true, reason: null, message: null })
  })
  it('a partial rulebook still ran', () => {
    expect(proRulesStatus({ ...base, rulebookRan: true, signedIn: true, fallbackCode: 'RULEBOOK_PARTIAL' }).ran).toBe(true)
  })
  it('every other case did not run and says why in the one sentence', () => {
    const cases: Array<[Partial<typeof base>, string]> = [
      [{}, 'signed_out'],
      [{ general: true }, 'general_only'],
      [{ signedIn: true }, 'no_rulebook'],
      [{ signedIn: true, fallbackCode: 'RULEBOOK_UNREACHABLE' }, 'rulebook_unreachable'],
      [{ signedIn: true, fallbackCode: 'RULEBOOK_WITHHELD' }, 'withheld'],
      [{ signedIn: true, fallbackCode: 'PLAN_INACTIVE' }, 'plan_inactive'],
    ]
    for (const [over, reason] of cases) {
      const s = proRulesStatus({ ...base, ...over })
      expect(s.ran, reason).toBe(false)
      expect(s.reason).toBe(reason)
      expect(s.message).toContain(SENTENCE)
    }
  })
})

describe('the other agent channels', () => {
  it('--quiet line carries proRules=not_run(<reason>) and nothing when the Pro rules ran', () => {
    const notRun = proRulesStatus({ rulebookRan: false, fallbackCode: null, signedIn: false, general: false })
    expect(renderQuietLine({ result: result([]), proRules: notRun })).toContain(' proRules=not_run(signed_out)')
    const ran = proRulesStatus({ rulebookRan: true, fallbackCode: null, signedIn: true, general: false })
    expect(renderQuietLine({ result: result([]), proRules: ran })).not.toContain('proRules')
    expect(renderQuietLine({ result: result([]) })).not.toContain('proRules')
  })

  it('SARIF: a run that did not run the Pro rules says so in the run notifications; a normal run is as before', () => {
    const message = proRulesStatus({ rulebookRan: false, fallbackCode: null, signedIn: false, general: false }).message
    const log = toSarif(result([]), message)
    const run = log.runs[0] as unknown as { invocations?: Array<{ executionSuccessful: boolean; toolExecutionNotifications: Array<{ level: string; message: { text: string } }> }> }
    expect(run.invocations?.[0].executionSuccessful).toBe(true)
    expect(run.invocations?.[0].toolExecutionNotifications[0].message.text).toContain(SENTENCE)
    expect(JSON.stringify(toSarif(result([])))).not.toContain('invocations')
  })

  it('rules.fallback.message says it for every fallback except the partial rulebook', () => {
    for (const code of ['RULEBOOK_UNREACHABLE', 'RULEBOOK_WITHHELD', 'PLAN_INACTIVE'] as const) expect(fallbackMessage(code, null)).toContain(SENTENCE)
    expect(fallbackMessage('RULEBOOK_PARTIAL', null)).not.toContain(SENTENCE)
  })

  it('the gate reads rules.proRules from the scan JSON', () => {
    const j = { verdict: { value: 'SAFE_TO_SHIP' }, findings: [], coverage: { scanned: 1 }, rules: { corpus: 'general', proRules: { ran: false, reason: 'signed_out', message: 'x' } } }
    expect(parseScanJson(JSON.stringify(j), 1)?.summary.proRulesReason).toBe('signed_out')
    const ran = { ...j, rules: { corpus: 'rulebook', proRules: { ran: true, reason: null, message: null } } }
    expect(parseScanJson(JSON.stringify(ran), 1)?.summary.proRulesReason).toBeNull()
  })

  it('the hook text for a signed-out scan carries the note (pass and block); a Pro run does not', async () => {
    const main = mkRepo()
    const signedOut = { rules: { corpus: 'general', proRules: { ran: false, reason: 'signed_out', message: 'x' } } }
    const a = mkDeps(main, claudeInput('git push', main), { runScan: fakeScan({ extra: signedOut }) })
    await runGate({ host: 'claude' }, a.deps)
    const ctx = JSON.parse(a.out.stdout).hookSpecificOutput.additionalContext as string
    expect(ctx).toContain(`Rules: general only (not signed in; not a full rulebook scan). ${SENTENCE}.`)
    const ranOk = { rules: { corpus: 'rulebook', proRules: { ran: true, reason: null, message: null } } }
    const b = mkDeps(main, claudeInput('git push', main), { runScan: fakeScan({ extra: ranOk }) })
    await runGate({ host: 'claude' }, b.deps)
    expect(b.out.stdout).not.toContain(SENTENCE)
  })
})

describe('API-key mode with an unreachable rulebook reaches the same JSON block', () => {
  it('the step reports the fallback and the status says rulebook_unreachable', async () => {
    const home = newHome()
    const env0: PlanEnv = { configDir: join(home, '.config', 'shipguard'), now: Date.now(), safeMode: false, ci: true, terminal: false, apiKeyMode: true, trackingOff: false }
    const down: FetchProRulesFn = async () => { throw Object.assign(new Error('down'), { code: 'SERVER_ERROR' }) }
    const step = await runRulebookStep({ env: env0, explicitPro: false, general: false, allowDegraded: false, hookOrGate: false, apiUrl: 'https://agenticcli.dev', frameworks: ['generic'], categories: [], scanId: 's', fetchProRules: down })
    const s = proRulesStatus({ rulebookRan: step.rulebookRan, fallbackCode: step.fallback?.code ?? null, signedIn: step.signedIn, general: false })
    expect(s).toMatchObject({ ran: false, reason: 'rulebook_unreachable' })
    expect(s.message).toContain(SENTENCE)
  })
})

describe('a signed-out scan through the real CLI', () => {
  it('--json: rules.proRules says ran:false, signed_out, with the sentence; --general says general_only', async () => {
    const home = newHome()
    const run = await scanJson(proj(), [], { env: env(home) })
    expect(run.json?.rules.proRules).toMatchObject({ ran: false, reason: 'signed_out' })
    expect(run.json?.rules.proRules.message).toContain(SENTENCE)
    const g = await scanJson(proj(), ['--general'], { env: env(home) })
    expect(g.json?.rules.proRules).toMatchObject({ ran: false, reason: 'general_only' })
  })

  it('--quiet: the one line carries proRules=not_run(signed_out)', async () => {
    const r = await runCli(['scan', proj(), '--quiet'], { env: env(newHome()) })
    expect(r.stdout.trim().split('\n')).toHaveLength(1)
    expect(r.stdout).toContain('proRules=not_run(signed_out)')
  })

  it('--sarif: the run carries the notification', async () => {
    const r = await runCli(['scan', proj(), '--sarif'], { env: env(newHome()) })
    expect(r.stdout).toContain(SENTENCE)
  })

  it('human screen, a plain Free user (no login, no Pro history): today\'s screen, no sentence', async () => {
    const r = await runCli(['scan', proj()], { env: env(newHome()) })
    expect(r.stdout).not.toContain(SENTENCE)
  })

  it('human screen, a Pro login that cannot be used (unreadable credentials file): the sentence', async () => {
    const home = newHome()
    const dir = join(home, '.config', 'shipguard')
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    writeFileSync(join(dir, 'credentials.json'), '{ not json', { mode: 0o600 })
    chmodSync(join(dir, 'credentials.json'), 0o600)
    const r = await runCli(['scan', proj()], { env: env(home) })
    expect(r.stdout).toContain(SENTENCE)
  })

  it('human screen, an earlier scan of this repo with Pro findings in the local history: the sentence', async () => {
    const dir = proj()
    const policy = await loadPolicy(dir)
    const opened = await openHistoryStore(dir, policy, CLI_VERSION)
    if (!opened.ok) throw new Error(`history not available for the fixture: ${opened.reason}`)
    const identity = resolveRepoIdentity(dir)
    const written = opened.store.writeScan({
      scanId: 'prev-1', repoId: identity.repoId, repoIdKind: identity.repoIdKind, scopeFingerprint: 'sf', corpusVersion: 'c1', releaseId: 'r1', cliVersion: CLI_VERSION,
      timestamp: new Date(Date.now() - 3600_000).toISOString(), recommendation: 'DO_NOT_SHIP', blockingCount: 1, criticalCount: 0, highCount: 1, mediumCount: 0, lowCount: 0, infoCount: 0,
      rulesLabel: 'rulebook:120', target: '.', ruleOutcomes: [],
      findings: [{ ruleId: 'generic.auth.fake-two', findingKey: 'k1', blocking: true, active: true, ruleVersion: 'v', corpusVersion: 'c1', releaseId: 'r1' }],
    })
    opened.store.close()
    expect(written.ok).toBe(true)
    const r = await runCli(['scan', dir], { env: env(newHome()) })
    expect(r.stdout).toContain(SENTENCE)
  })
})
