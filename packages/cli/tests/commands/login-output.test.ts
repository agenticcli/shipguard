/**
 * Purpose: the sign-in output a person reads is plain: through the real logger, no literal "\n", "\x" or "\u" sequence appears
 * (the logger escapes hidden characters, it does not touch normal text or the message's own layout).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/core/auth.js', () => ({ saveCredentials: vi.fn(), clearCredentials: vi.fn() }))
const planRead = vi.hoisted(() => vi.fn())
vi.mock('../../src/core/plan-client.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/plan-client.js')>()),
  readPlanFresh: planRead,
  lastScanHere: vi.fn().mockResolvedValue(null),
  forgetAccountState: vi.fn(),
}))
vi.mock('../../src/core/telemetry.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/telemetry.js')>()),
  sendLifecycleEvent: vi.fn().mockResolvedValue(undefined),
}))

const { loginCommand } = await import('../../src/commands/login.js')

const START = { ok: true, json: async () => ({ device_code: 'dc', user_code: 'ABCD-1234', verification_uri: 'https://agenticcli.dev/activate', expires_in: 300, interval: 1 }) }
const APPROVED = { ok: true, json: async () => ({ access_token: 'tok_xyz', refresh_token: 'ref_abc', expires_in: 900 }) }
const unavailable = { signIn: 'signed-in', plan: { status: 'unavailable', reason: 'NOT_FETCHED', command: 'shipguard upgrade', link: null, server: null }, acct: null, accountStatus: null, failure: null }

let lines: string[]
beforeEach(() => {
  vi.useFakeTimers()
  process.exitCode = undefined
  lines = []
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(' ')))
  vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(' ')))
  planRead.mockResolvedValue(unavailable)
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  process.exitCode = undefined
})

describe('login output through the real logger', () => {
  it('a normal sign-in prints no escape sequence as text', async () => {
    global.fetch = vi.fn().mockResolvedValueOnce(START).mockResolvedValueOnce(APPROVED) as unknown as typeof fetch
    const p = loginCommand().parseAsync(['node', 'login'])
    await vi.runAllTimersAsync()
    await p
    const text = lines.join('\n')
    expect(text.length).toBeGreaterThan(20)
    expect(text).toContain('ABCD-1234')
    expect(text).not.toMatch(/\\[nxu]/)
  })

  it('a refused sign-in prints its error without escape sequences as text', async () => {
    global.fetch = vi.fn().mockResolvedValueOnce(START).mockResolvedValueOnce({ ok: false, status: 400, json: async () => ({ error: 'access_denied' }) }) as unknown as typeof fetch
    const p = loginCommand().parseAsync(['node', 'login'])
    await vi.runAllTimersAsync()
    await p
    const text = lines.join('\n')
    expect(text).toContain('LOGIN_CONFIRM_FAILED')
    expect(text).not.toMatch(/\\[nxu]/)
  })
})
