/**
 * Consent scope `agent-reach-read` (the `agents` command): asked once, from a terminal, with no timeout.
 * Refused without a terminal, with --yes and with any environment variable.
 */
import { chmodSync, existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CONSENT_QUESTIONS, askOnTerminal, hasConsent, recordConsent } from '../../src/modules/consent.js'
import { agentReachConsent } from '../../src/modules/agent-card/cred-presence.js'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sg-consent-ar-'))
  chmodSync(dir, 0o700)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

const SCOPE = 'agent-reach-read'

describe('the question text', () => {
  it('is the accepted text, word for word', () => {
    expect(CONSENT_QUESTIONS[SCOPE]).toBe(
      "ShipGuard will now read your coding agents' settings files in your home folder (including the managed settings under /etc/codex), the names (not values) of key-like shell variables, " +
        'and the agent versions from their install links. It also opens your shell start-up files (~/.bashrc, ~/.bash_profile, ~/.profile, ~/.zshrc, ~/.zprofile, ~/.zshenv), ' +
        'your git settings (~/.gitconfig, ~/.config/git/config) and the scripts inside your home skill folders (for unpinned installs and risky shell), and checks export values for keys typed in. ' +
        'Values are checked in memory and never kept, shown or sent: only a yes or no comes out. ' +
        'It checks which files that usually hold keys exist, by name and permissions only, never inside. ' +
        'It starts nothing. Nothing it reads is sent. Full list: shipguard agents --what-it-reads. Allow? [y/N] ',
    )
  })
})

describe('what cannot answer for the person', () => {
  it('refused without a terminal', async () => {
    const ask = vi.fn().mockResolvedValue(true)
    expect(await recordConsent(SCOPE, { dir, isTerminal: () => false, ask })).toEqual({ ok: false, reason: 'NOT_A_TERMINAL' })
    expect(ask).not.toHaveBeenCalled()
    expect(hasConsent(SCOPE, { dir })).toBe(false)
    expect(existsSync(join(dir, 'consent.json'))).toBe(false)
  })
  it('the real terminal check refuses under vitest', async () => {
    expect(await agentReachConsent({ dir })).toEqual({ ok: false, reason: 'NOT_A_TERMINAL' })
  })
  it('refused with --yes', async () => {
    const prev = process.argv
    process.argv = [...prev, '--yes', '-y']
    try {
      expect(await agentReachConsent({ dir })).toEqual({ ok: false, reason: 'NOT_A_TERMINAL' })
      expect(hasConsent(SCOPE, { dir })).toBe(false)
    } finally {
      process.argv = prev
    }
  })
  it('refused with any environment variable', async () => {
    for (const n of ['SHIPGUARD_YES', 'SHIPGUARD_CONSENT', 'SHIPGUARD_CONSENT_AGENT_REACH_READ', 'SHIPGUARD_ASSUME_YES', 'YES', 'CI', 'SHIPGUARD_AGENT_REACH_READ']) vi.stubEnv(n, '1')
    expect(await agentReachConsent({ dir })).toEqual({ ok: false, reason: 'NOT_A_TERMINAL' })
    expect(hasConsent(SCOPE, { dir })).toBe(false)
  })
  it('on a terminal, environment variables and --yes do not change the question: it is still asked and a no stays a no', async () => {
    const prev = process.argv
    process.argv = [...prev, '--yes']
    for (const n of ['SHIPGUARD_YES', 'YES']) vi.stubEnv(n, '1')
    try {
      const ask = vi.fn().mockResolvedValue(false)
      expect(await agentReachConsent({ dir, isTerminal: () => true, ask })).toEqual({ ok: false, reason: 'DECLINED' })
      expect(ask).toHaveBeenCalledTimes(1)
      expect(hasConsent(SCOPE, { dir })).toBe(false)
    } finally {
      process.argv = prev
    }
  })
})

describe('asked once, a no is asked again', () => {
  it('a yes is stored and not asked again', async () => {
    const ask = vi.fn().mockResolvedValue(true)
    expect(await agentReachConsent({ dir, isTerminal: () => true, ask })).toEqual({ ok: true })
    expect(await agentReachConsent({ dir, isTerminal: () => true, ask })).toEqual({ ok: true })
    expect(ask).toHaveBeenCalledTimes(1)
  })
  it('a no is not remembered: the next run asks again', async () => {
    const ask = vi.fn().mockResolvedValue(false)
    await agentReachConsent({ dir, isTerminal: () => true, ask })
    await agentReachConsent({ dir, isTerminal: () => true, ask })
    expect(ask).toHaveBeenCalledTimes(2)
    expect(existsSync(join(dir, 'consent.json'))).toBe(false)
  })
})

describe('no timeout for the agents question', () => {
  it('waits past the 20 s limit and past any timeoutMs, then counts the answer', async () => {
    vi.useFakeTimers()
    const input = new PassThrough()
    const output = new PassThrough()
    const pending = recordConsent(SCOPE, { dir, isTerminal: () => true, timeoutMs: 30, io: { input, output } })
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    let settled = false
    void pending.then(() => { settled = true })
    await vi.advanceTimersByTimeAsync(0)
    expect(settled).toBe(false)
    input.write('y\n')
    await vi.advanceTimersByTimeAsync(0)
    expect(await pending).toEqual({ ok: true })
    expect(hasConsent(SCOPE, { dir })).toBe(true)
  })
  it('askOnTerminal with a null limit never times out', async () => {
    vi.useFakeTimers()
    const input = new PassThrough()
    const pending = askOnTerminal('Allow? [y/N] ', null, { input, output: new PassThrough() })
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    input.write('n\n')
    await vi.advanceTimersByTimeAsync(0)
    expect(await pending).toBe(false)
  })
  it('a closed input counts as no instead of hanging', async () => {
    const input = new PassThrough()
    const pending = askOnTerminal('Allow? [y/N] ', null, { input, output: new PassThrough() })
    input.end()
    expect(await pending).toBe(false)
  })
  it('the other scopes keep their 20 s limit', async () => {
    const output = new PassThrough()
    expect(await askOnTerminal('Allow it? [y/N] ', 30, { input: new PassThrough(), output })).toBeNull()
  })
})
