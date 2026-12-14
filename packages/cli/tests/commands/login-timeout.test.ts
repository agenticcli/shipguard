/**
 * Purpose: both sign-in requests (start and approval check) carry the 20 second limit, and a stalled one is reported in plain
 * words, not as a raw network error. The platform timer is replaced by an already-expired signal.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/core/auth.js', () => ({ saveCredentials: vi.fn(), clearCredentials: vi.fn() }))
vi.mock('../../src/core/telemetry.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/telemetry.js')>()),
  sendLifecycleEvent: vi.fn().mockResolvedValue(undefined),
}))

const { loginCommand } = await import('../../src/commands/login.js')

const START = { ok: true, json: async () => ({ device_code: 'dc', user_code: 'ABCD-1234', verification_uri: 'https://agenticcli.dev/activate', expires_in: 300, interval: 1 }) }
const expired = (): AbortSignal => AbortSignal.abort(new DOMException('The operation timed out.', 'TimeoutError'))

/** A request that never answers: it rejects with the signal's reason once the signal has run out. */
const stalled = (_url: string, init?: RequestInit): Promise<Response> => new Promise((_ok, reject) => {
  const s = init?.signal
  if (!s) return
  if (s.aborted) reject(s.reason)
  else s.addEventListener('abort', () => reject(s.reason))
})

let lines: string[]
beforeEach(() => {
  vi.useFakeTimers()
  process.exitCode = undefined
  lines = []
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(' ')))
  vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(' ')))
  vi.spyOn(AbortSignal, 'timeout').mockImplementation(expired)
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  process.exitCode = undefined
})

describe('sign-in requests stop after 20 seconds', () => {
  it('the start request: plain message, no raw network error', async () => {
    global.fetch = vi.fn(stalled) as unknown as typeof fetch
    const p = loginCommand().parseAsync(['node', 'login'])
    await vi.runAllTimersAsync()
    await p
    const text = lines.join('\n')
    expect(text).toContain('LOGIN_START_FAILED')
    expect(text).toContain('The account service did not answer within 20 seconds.')
    expect(AbortSignal.timeout).toHaveBeenCalledWith(20_000)
  })

  it('the approval check: plain message', async () => {
    global.fetch = vi.fn().mockResolvedValueOnce(START).mockImplementation(stalled) as unknown as typeof fetch
    const p = loginCommand().parseAsync(['node', 'login'])
    await vi.runAllTimersAsync()
    await p
    const text = lines.join('\n')
    expect(text).toContain('LOGIN_CONFIRM_FAILED')
    expect(text).toContain('The account service did not answer within 20 seconds.')
  })
})
