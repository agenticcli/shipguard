/**
 * request-timeouts.test.ts: every request the sign-in, plan and rulebook paths make stops after 20 seconds
 * and says so in plain words. The platform timer is replaced by an already-expired signal, so no test waits.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const TEST_HOME = join(tmpdir(), 'shipguard-request-timeouts-' + process.pid)

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, homedir: () => TEST_HOME }
})

const { saveCredentials, getAuthToken, RefreshUnavailableError } = await import('../../src/core/auth.js')
const { fetchProRules, ProFetchError } = await import('../../src/core/pro-scanner.js')
const { REQUEST_TIMEOUT_MS } = await import('../../src/core/request-timeout.js')

const API_URL = 'https://agenticcli.dev'
const realFetch = globalThis.fetch

/** A fetch that never answers: it rejects the way the platform does once the request's own signal has expired. */
function stalledFetch(): ReturnType<typeof vi.fn> {
  return vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
    const signal = init?.signal
    if (!signal) return // no limit set: the request would hang for ever (the test would time out)
    const fail = () => reject(signal.reason)
    if (signal.aborted) fail()
    else signal.addEventListener('abort', fail)
  }))
}

let timeoutSpy: ReturnType<typeof vi.spyOn>
let errSpy: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  mkdirSync(TEST_HOME, { recursive: true })
  delete process.env.SHIPGUARD_API_KEY
  // The 20 s limit has already run out when the request starts.
  timeoutSpy = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => AbortSignal.abort(new DOMException('The operation timed out.', 'TimeoutError')))
  errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  rmSync(TEST_HOME, { recursive: true, force: true })
  vi.restoreAllMocks()
  globalThis.fetch = realFetch
  delete process.env.SHIPGUARD_API_KEY
})

describe('request time-out: 20 seconds on every request', () => {
  it('the limit is 20 seconds', () => {
    expect(REQUEST_TIMEOUT_MS).toBe(20_000)
  })

  it('rulebook request: stops with a plain message, keeps the SERVER_ERROR class', async () => {
    const f = stalledFetch()
    globalThis.fetch = f as never
    await saveCredentials({ accessToken: 'tok', refreshToken: 'ref', expiresAt: Date.now() + 3_600_000, apiUrl: API_URL })
    const err = await fetchProRules(['generic'], undefined, API_URL, 'scan-1').catch((e) => e)
    expect(err).toBeInstanceOf(ProFetchError)
    expect((err as InstanceType<typeof ProFetchError>).code).toBe('SERVER_ERROR')
    expect((err as InstanceType<typeof ProFetchError>).timedOut).toBe(true)
    expect((err as Error).message).toBe('The rulebook service did not answer within 20 seconds.')
    expect(timeoutSpy).toHaveBeenCalledWith(20_000)
    expect(f).toHaveBeenCalledTimes(1)
  })

  it('API-key exchange: stops with a plain message', async () => {
    process.env.SHIPGUARD_API_KEY = 'sg_live_testkey'
    const f = stalledFetch()
    globalThis.fetch = f as never
    const err = await getAuthToken(API_URL).catch((e) => e)
    expect((err as Error).message).toBe('The sign-in service did not answer within 20 seconds.')
    expect((err as { timedOut?: boolean }).timedOut).toBe(true)
    expect((err as Error).message).not.toContain('sg_live_testkey')
    expect(f).toHaveBeenCalledTimes(1)
    expect(timeoutSpy).toHaveBeenCalledWith(20_000)
  })

  it('token refresh: one try, then a plain message and the login is kept', async () => {
    await saveCredentials({ accessToken: 'tok_old', refreshToken: 'ref_old', expiresAt: Date.now() - 3_600_000, apiUrl: API_URL })
    const f = stalledFetch()
    globalThis.fetch = f as never
    const err = await getAuthToken(API_URL).catch((e) => e)
    expect(err).toBeInstanceOf(RefreshUnavailableError)
    expect((err as Error).message).toBe('The sign-in service did not answer within 20 seconds. Your login is kept, try again.')
    expect((err as InstanceType<typeof RefreshUnavailableError>).timedOut).toBe(true)
    expect(f).toHaveBeenCalledTimes(1) // a time-out is not retried: the wait stays at 20 seconds
  })

  it('a refresh that times out reaches the rulebook caller as a time-out, not as "rate limited"', async () => {
    await saveCredentials({ accessToken: 'tok_old', refreshToken: 'ref_old', expiresAt: Date.now() - 3_600_000, apiUrl: API_URL })
    globalThis.fetch = stalledFetch() as never
    const err = await fetchProRules(['generic'], undefined, API_URL, 'scan-2').catch((e) => e)
    expect(err).toBeInstanceOf(ProFetchError)
    expect((err as InstanceType<typeof ProFetchError>).code).toBe('SERVER_ERROR')
    expect((err as InstanceType<typeof ProFetchError>).timedOut).toBe(true)
    expect((err as Error).message).toContain('did not answer within 20 seconds')
  })
})
