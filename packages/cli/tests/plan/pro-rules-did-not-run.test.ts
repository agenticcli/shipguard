/**
 * A re-run that never loaded the Pro rules must say so ("Pro rules did not run"), never look like a fix:
 * signed out, and API-key mode with an unreachable rulebook (which used to be silent).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runRulebookStep, type FetchProRulesFn } from '../../src/core/rulebook-step.js'
import { rulesRanLines } from '../../src/core/rules-ran.js'
import { fallbackPhrase, rulesNoteLine } from '../../src/core/gate-text.js'
import type { PlanEnv } from '../../src/core/plan-client.js'
import { cleanupTrees, mkTree, runCli } from '../helpers/cli-fixture.js'

const SENTENCE = 'Pro rules did not run'

describe('the sentence in the Rules ran block', () => {
  it('signed out: said, and it says a Pro finding cannot show as fixed by this run', () => {
    const out = rulesRanLines({ kind: 'general', signedOut: true }, 36, false)
    expect(out.runSentence).toContain(SENTENCE)
    expect(out.runSentence).not.toMatch(/\bfixed\b.*\bis fixed\b/)
    expect(out.line).toBe('Rules ran: 36 general rules (Free).')
  })
  it('a plain general run that chose --general (no signedOut flag) is as before: no sentence', () => {
    expect(rulesRanLines({ kind: 'general' }, 36, true).runSentence).toBeNull()
  })
  it('every rulebook fallback says it, on a terminal and off one', () => {
    for (const code of ['RULEBOOK_UNREACHABLE', 'RULEBOOK_WITHHELD'] as const) {
      expect(rulesRanLines({ kind: 'fallback', code }, 36, false).runSentence).toContain(SENTENCE)
    }
    expect(rulesRanLines({ kind: 'fallback', code: 'PLAN_INACTIVE' }, 36, true).runSentence).toContain(SENTENCE)
  })
  it('the gate note line says it too', () => {
    expect(rulesNoteLine(fallbackPhrase('RULEBOOK_UNREACHABLE'))).toContain(SENTENCE)
  })
})

describe('API-key mode with an unreachable rulebook', () => {
  let home: string
  beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'sg-apikey-')); vi.stubEnv('HOME', home); vi.stubEnv('SHIPGUARD_API_KEY', '') })
  afterEach(() => { vi.unstubAllEnvs(); rmSync(home, { recursive: true, force: true }) })

  const env = (): PlanEnv => ({ configDir: join(home, '.config', 'shipguard'), now: Date.now(), safeMode: false, ci: true, terminal: false, apiKeyMode: true, trackingOff: false })
  const down: FetchProRulesFn = async () => { throw Object.assign(new Error('Network error contacting pro rules API: down'), { code: 'SERVER_ERROR' }) }
  const input = (apiKeyMode: boolean) => ({
    env: { ...env(), apiKeyMode }, explicitPro: false, general: false, allowDegraded: false, hookOrGate: false, apiUrl: 'https://agenticcli.dev',
    frameworks: ['generic'], categories: [], scanId: 's1', fetchProRules: down,
  })

  it('reports the fallback (before: null, so nothing was said)', async () => {
    const r = await runRulebookStep(input(true))
    expect(r.error).toBeNull()
    expect(r.fallback).toMatchObject({ code: 'RULEBOOK_UNREACHABLE' })
    const sentence = rulesRanLines({ kind: 'fallback', code: r.fallback!.code, serverText: r.fallback!.serverText }, 36, false).runSentence
    expect(sentence).toContain(SENTENCE)
  })
})

describe('a signed-out scan through the real CLI', () => {
  it('the screen says the Pro rules did not run', async () => {
    const home = mkdtempSync(join(tmpdir(), 'sg-signedout-'))
    try {
      const dir = mkTree({ 'package.json': JSON.stringify({ name: 'a' }), 'index.js': 'console.log(1)\n' }, { git: true })
      const r = await runCli(['scan', dir], { env: { HOME: home, SHIPGUARD_TELEMETRY: '0', DO_NOT_TRACK: '1' } })
      expect(r.stdout).toContain(SENTENCE)
      const general = await runCli(['scan', dir, '--general'], { env: { HOME: home, SHIPGUARD_TELEMETRY: '0', DO_NOT_TRACK: '1' } })
      expect(general.stdout).not.toContain(SENTENCE)
    } finally {
      cleanupTrees()
      rmSync(home, { recursive: true, force: true })
    }
  }, 120_000)
})
