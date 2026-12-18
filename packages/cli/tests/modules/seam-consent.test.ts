/**
 * Module seam: the consent store. Exactly four things cannot create a consent:
 * `--yes`, an environment variable, a run without a terminal, and a hand-written file. (A pseudo-terminal can; no test
 * or text claims otherwise.) The user-level reader of a module is not called without a consent.
 */
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { askOnTerminal, hasConsent, hasDeclined, recordConsent, revokeConsent } from '../../src/modules/consent.js'
import { planModules, settleModules, type ScanModule } from '../../src/modules/index.js'
import { makeVirtualFile } from '../../src/modules/virtual-path.js'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sg-consent-'))
  chmodSync(dir, 0o700)
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

const terminal = { isTerminal: () => true }

describe('consent is recorded only from a terminal, by an answer', () => {
  it('no consent by default', () => {
    expect(hasConsent('user-level-read', { dir })).toBe(false)
  })

  it('a terminal run that answers yes records a consent that hasConsent accepts', async () => {
    const ask = vi.fn().mockResolvedValue(true)
    expect(await recordConsent('user-level-read', { dir, ...terminal, ask })).toEqual({ ok: true })
    expect(ask).toHaveBeenCalledTimes(1)
    expect(hasConsent('user-level-read', { dir })).toBe(true)
  })

  it('a "no" records nothing', async () => {
    expect(await recordConsent('user-level-read', { dir, ...terminal, ask: async () => false })).toEqual({ ok: false, reason: 'DECLINED' })
    expect(hasConsent('user-level-read', { dir })).toBe(false)
  })

  it('a run without a terminal asks nothing and records nothing (non-TTY)', async () => {
    const ask = vi.fn().mockResolvedValue(true)
    expect(await recordConsent('user-level-read', { dir, isTerminal: () => false, ask })).toEqual({ ok: false, reason: 'NOT_A_TERMINAL' })
    expect(ask).not.toHaveBeenCalled()
    expect(hasConsent('user-level-read', { dir })).toBe(false)
    expect(existsSync(join(dir, 'consent.json'))).toBe(false)
  })

  it('the real terminal check refuses under vitest (no TTY) with no injected answer', async () => {
    expect(await recordConsent('user-level-read', { dir })).toEqual({ ok: false, reason: 'NOT_A_TERMINAL' })
  })

  it('--yes and environment variables do not answer for the person', async () => {
    const prevArgv = process.argv
    process.argv = [...prevArgv, '--yes']
    for (const name of ['SHIPGUARD_YES', 'SHIPGUARD_CONSENT', 'SHIPGUARD_ASSUME_YES', 'YES', 'CI', 'SHIPGUARD_CONSENT_USER_LEVEL_READ']) vi.stubEnv(name, '1')
    try {
      expect(await recordConsent('user-level-read', { dir })).toEqual({ ok: false, reason: 'NOT_A_TERMINAL' })
      expect(hasConsent('user-level-read', { dir })).toBe(false)
    } finally {
      process.argv = prevArgv
    }
  })

  it('a declined ask never writes a key', async () => {
    await recordConsent('user-level-read', { dir, ...terminal, ask: async () => false })
    expect(existsSync(join(dir, 'consent.key'))).toBe(false)
  })
})

describe('a hand-written file is not a consent', () => {
  const grant = (extra: object = {}) => JSON.stringify({ version: 1, grants: { 'user-level-read': { at: '2026-12-06T00:00:00.000Z', proof: 'x'.repeat(64), ...extra } } })

  it('a consent.json without a proof key is ignored', () => {
    writeFileSync(join(dir, 'consent.json'), grant(), { mode: 0o600 })
    expect(hasConsent('user-level-read', { dir })).toBe(false)
  })

  it('a consent.json with a made-up proof next to a well-formed key file is ignored (the proof does not match)', () => {
    writeFileSync(join(dir, 'consent.json'), grant(), { mode: 0o600 })
    writeFileSync(join(dir, 'consent.key'), 'a'.repeat(64) + '\n', { mode: 0o600 })
    expect(hasConsent('user-level-read', { dir })).toBe(false)
  })

  it('a recorded consent stops verifying when the key file is swapped for another key', async () => {
    await recordConsent('user-level-read', { dir, ...terminal, ask: async () => true })
    expect(hasConsent('user-level-read', { dir })).toBe(true)
    writeFileSync(join(dir, 'consent.key'), 'b'.repeat(64) + '\n', { mode: 0o600 })
    expect(hasConsent('user-level-read', { dir })).toBe(false)
  })

  it('a consent forged with the REAL key but a wrong scope or time does not verify (limit: whoever holds the key file can mint one; no text claims otherwise)', async () => {
    await recordConsent('user-level-read', { dir, ...terminal, ask: async () => true })
    const key = readFileSync(join(dir, 'consent.key'), 'utf8').trim()
    const real = JSON.parse(readFileSync(join(dir, 'consent.json'), 'utf8')).grants['user-level-read']
    writeFileSync(join(dir, 'consent.json'), JSON.stringify({ version: 1, grants: { 'user-level-read': { at: '2031-01-01T00:00:00.000Z', proof: real.proof } } }), { mode: 0o600 })
    expect(key).toMatch(/^[0-9a-f]{64}$/)
    expect(hasConsent('user-level-read', { dir })).toBe(false)
  })

  it('a recorded consent whose time was edited by hand no longer verifies', async () => {
    await recordConsent('user-level-read', { dir, ...terminal, ask: async () => true })
    const file = join(dir, 'consent.json')
    const edited = readFileSync(file, 'utf8').replace(/"at": "[^"]+"/, '"at": "2030-01-01T00:00:00.000Z"')
    writeFileSync(file, edited, { mode: 0o600 })
    expect(hasConsent('user-level-read', { dir })).toBe(false)
  })

  it('the key file and the consent file are private (0600), and a key file others can read is refused', async () => {
    await recordConsent('user-level-read', { dir, ...terminal, ask: async () => true })
    if (process.platform !== 'win32') {
      expect(statSync(join(dir, 'consent.key')).mode & 0o777).toBe(0o600)
      expect(statSync(join(dir, 'consent.json')).mode & 0o777).toBe(0o600)
    }
    expect(hasConsent('user-level-read', { dir })).toBe(true)
    chmodSync(join(dir, 'consent.key'), 0o644)
    expect(hasConsent('user-level-read', { dir })).toBe(false)
  })

  it('a world-readable consent file is refused', async () => {
    await recordConsent('user-level-read', { dir, ...terminal, ask: async () => true })
    chmodSync(join(dir, 'consent.json'), 0o644)
    expect(hasConsent('user-level-read', { dir })).toBe(false)
  })

  it('garbage in the file is ignored, not a crash', () => {
    writeFileSync(join(dir, 'consent.json'), '{not json', { mode: 0o600 })
    expect(hasConsent('user-level-read', { dir })).toBe(false)
  })
})

it('revokeConsent removes it', async () => {
  await recordConsent('user-level-read', { dir, ...terminal, ask: async () => true })
  expect(revokeConsent('user-level-read', { dir })).toBe(true)
  expect(hasConsent('user-level-read', { dir })).toBe(false)
})

describe('safe mode still removes a consent', () => {
  it('revoke with a recorded "no" removes the grant in safe mode and records no new "no"', async () => {
    await recordConsent('machine-settings-read', { dir, ...terminal, ask: async () => true })
    expect(hasConsent('machine-settings-read', { dir })).toBe(true)
    vi.stubEnv('SHIPGUARD_SAFE_MODE', '1')
    expect(revokeConsent('machine-settings-read', { dir, declined: true })).toBe(true)
    expect(hasConsent('machine-settings-read', { dir })).toBe(false)
    expect(hasDeclined('machine-settings-read', { dir })).toBe(false)
  })

  it('another consent stays when one is removed in safe mode', async () => {
    await recordConsent('machine-settings-read', { dir, ...terminal, ask: async () => true })
    await recordConsent('user-level-read', { dir, ...terminal, ask: async () => true })
    vi.stubEnv('SHIPGUARD_SAFE_MODE', '1')
    expect(revokeConsent('machine-settings-read', { dir, declined: true })).toBe(true)
    expect(hasConsent('machine-settings-read', { dir })).toBe(false)
    expect(hasConsent('user-level-read', { dir })).toBe(true)
  })

  it('safe mode still writes no new consent', async () => {
    vi.stubEnv('SHIPGUARD_SAFE_MODE', '1')
    expect(await recordConsent('machine-settings-read', { dir, ...terminal, ask: async () => true })).toEqual({ ok: false, reason: 'WRITE_FAILED' })
    expect(hasConsent('machine-settings-read', { dir })).toBe(false)
  })
})

describe('a question nobody answers is a "no"', () => {
  it('the terminal question returns null after the timeout and says so', async () => {
    const output = new PassThrough()
    let shown = ''
    output.on('data', (d: Buffer) => { shown += d.toString() })
    const answer = await askOnTerminal('Allow it? [y/N] ', 30, { input: new PassThrough(), output })
    expect(answer).toBeNull()
    expect(shown).toContain('counted as no')
  })

  it('a closed input (Ctrl-D, end of file) counts as no at once, also with a time limit', async () => {
    const input = new PassThrough()
    const pending = askOnTerminal('Allow it? [y/N] ', 60_000, { input, output: new PassThrough() })
    input.end()
    const started = Date.now()
    expect(await pending).toBe(false)
    expect(Date.now() - started).toBeLessThan(2000)
  }, 10_000)

  it('an answer given in time still counts', async () => {
    const input = new PassThrough()
    const pending = askOnTerminal('Allow it? [y/N] ', 5000, { input, output: new PassThrough() })
    input.write('y\n')
    expect(await pending).toBe(true)
  })

  it('a timed-out question stores nothing, not even a "no"', async () => {
    expect(await recordConsent('machine-settings-read', { dir, ...terminal, rememberDecline: true, ask: async () => null })).toEqual({ ok: false, reason: 'TIMED_OUT' })
    expect(existsSync(join(dir, 'consent.json'))).toBe(false)
    expect(hasDeclined('machine-settings-read', { dir })).toBe(false)
  })
})

describe('the seam never calls a user-level reader without a consent', () => {
  const make = (userRead: () => never[] | ReturnType<typeof makeVirtualFile>[]): ScanModule => ({
    id: 'agent-inventory', built: true, consent: 'user-level-read',
    collect: () => [makeVirtualFile('@plugin/repo/one', 'a')],
    collectUserLevel: userRead,
  })

  it('no consent: only the repo-level collector runs, one notice is written, the JSON says which module skipped', async () => {
    const userRead = vi.fn(() => [makeVirtualFile('@agent-home/claude/1', 'b')])
    const active = settleModules(planModules({ env: {}, registry: [make(userRead)] }), undefined, { hasConsent: () => false })
    const files = await active.collect({ root: '/x', mode: 'full', files: [] })
    expect(files.map((f) => f.relativePath)).toEqual(['@plugin/repo/one'])
    expect(userRead).not.toHaveBeenCalled()
    expect(active.notices).toHaveLength(1)
    expect(active.notices[0]).toContain('no consent is recorded')
    expect(active.report()).toEqual({ on: ['agent-inventory'], off: [], noConsent: ['agent-inventory'] })
  })

  it('with a consent the user-level reader runs and its files come back', async () => {
    const userRead = vi.fn(() => [makeVirtualFile('@agent-home/claude/1', 'b')])
    const active = settleModules(planModules({ env: {}, registry: [make(userRead)] }), undefined, { hasConsent: () => true })
    const files = await active.collect({ root: '/x', mode: 'full', files: [] })
    expect(files.map((f) => f.relativePath)).toEqual(['@plugin/repo/one', '@agent-home/claude/1'])
    expect(userRead).toHaveBeenCalledTimes(1)
    expect(active.notices).toEqual([])
  })

  it('a user-level reader on a module that names no consent scope is never called', async () => {
    const userRead = vi.fn(() => [makeVirtualFile('@agent-home/claude/1', 'b')])
    const m: ScanModule = { id: 'agent-inventory', built: true, collectUserLevel: userRead }
    const active = settleModules(planModules({ env: {}, registry: [m] }), undefined, { hasConsent: () => true })
    await active.collect({ root: '/x', mode: 'full', files: [] })
    expect(userRead).not.toHaveBeenCalled()
  })
})
