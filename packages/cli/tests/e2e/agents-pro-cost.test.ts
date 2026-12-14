/**
 * What a signed-in `shipguard agents` run costs the person, as the command code does it (nothing is stubbed but the network):
 *   - one rulebook request per run, with a fresh scan id each time and the same id as the idempotency key;
 *   - the stubbed server counts each request as one scan and says what is left in `X-Credits-Remaining`, so the number read
 *     before and after one run differs by exactly one;
 *   - the one file written is the freshness floor in the person's own `.shipguard` folder;
 *   - signed out, or in safe mode, no request is made and nothing is written.
 * The stub is the server's contract, not a measurement of the live server. Every name and text here is made up.
 */
import { existsSync, readdirSync } from 'node:fs'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

// The default floor path is fixed when the Pro code loads: point the home folder at a throwaway one first.
const fakeHome = vi.hoisted(() => {
  const fs = process.getBuiltinModule('node:fs')
  const os = process.getBuiltinModule('node:os')
  const path = process.getBuiltinModule('node:path')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-cost-home-'))
  process.env['HOME'] = dir
  return dir
})

vi.mock('../../src/core/auth.js', async (orig) => ({ ...(await orig<object>()), getAuthToken: () => Promise.resolve('test-credential') }))
vi.setConfig({ testTimeout: 30_000 })

const { makeSandbox, removeSandboxes, saveConsent } = await import('./helpers/agents-harness.js')
const { runInProcess, DEMO_ROWS, entryOf } = await import('./helpers/agents-inproc.js')
const { signedGuidanceRelease } = await import('../helpers/signed-release.js')
const { ROWS_TOKEN } = await import('../../src/commands/agents-rows.js')
const { switchRuleId } = await import('../../src/modules/token.js')
const { ROW_RULE_PREFIX } = await import('../../src/modules/fact-rows/rows.js')

const realFetch = globalThis.fetch
const cleanups: Array<() => void> = []
const floorFile = `${fakeHome}/.shipguard/release-floor.json`

interface Server { requests: Array<{ scanId: string; idempotencyKey: string | null; frameworks: string[] }>; left: () => number }

/** A server that sells 10 scans, counts each rulebook request as one, and answers with a really signed fake release. */
function stubServer(): Server {
  let left = 10
  const requests: Server['requests'] = []
  globalThis.fetch = (async (_url: unknown, init?: { headers?: Record<string, string>; body?: string }) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as { scanId: string; frameworks: string[] }
    requests.push({ scanId: body.scanId, idempotencyKey: init?.headers?.['Idempotency-Key'] ?? null, frameworks: body.frameworks })
    left -= 1
    const f = await signedGuidanceRelease({
      rules: [
        { id: 'generic.fake.free-rule', title: 'Fake free rule', pattern: 'FAKE_VALUE', tier: 'free' },
        { id: switchRuleId(ROWS_TOKEN), title: 'rows switch', pattern: 'ON' },
        ...DEMO_ROWS.map((r, i) => ({ id: `${ROW_RULE_PREFIX}zz${i}`, title: 'served row', pattern: entryOf(r) })),
      ],
      scanId: body.scanId,
      frameworks: body.frameworks,
    })
    cleanups.push(f.cleanup)
    const text = JSON.stringify(f.response)
    return { ok: true, status: 200, headers: { get: (k: string) => (k.toLowerCase() === 'x-credits-remaining' ? String(left) : null) }, text: () => Promise.resolve(text), json: () => Promise.resolve(JSON.parse(text)) }
  }) as unknown as typeof fetch
  return { requests, left: () => left }
}

beforeAll(() => { expect(process.env['HOME']).toBe(fakeHome) })
afterEach(() => { globalThis.fetch = realFetch; delete process.env['SHIPGUARD_SAFE_MODE']; for (const c of cleanups.splice(0)) c() })
afterAll(() => removeSandboxes())

describe('what a Pro agents run costs', () => {
  it('makes one rulebook request per run, uses one scan, and writes only the freshness floor', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const server = stubServer()
    expect(existsSync(floorFile)).toBe(false)

    const before = server.left()
    const run = await runInProcess(sb, { json: true, rows: { signedIn: () => true } })
    const after = server.left()

    expect(server.requests).toHaveLength(1)
    expect(before - after).toBe(1)
    expect(server.requests[0]!.idempotencyKey).toBe(server.requests[0]!.scanId)
    expect(server.requests[0]!.frameworks).toContain(ROWS_TOKEN)
    expect((run.json as { paidRows: { state: string } }).paidRows.state).toBe('loaded')
    expect(existsSync(floorFile)).toBe(true)
    expect(readdirSync(`${fakeHome}/.shipguard`)).toEqual(['release-floor.json'])
  })

  it('a second run is a second request with a new scan id', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const server = stubServer()
    await runInProcess(sb, { json: true, rows: { signedIn: () => true } })
    await runInProcess(sb, { json: true, rows: { signedIn: () => true } })
    expect(server.requests).toHaveLength(2)
    expect(server.requests[0]!.scanId).not.toBe(server.requests[1]!.scanId)
    expect(server.left()).toBe(8)
  })

  it('signed out, no request is made', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const server = stubServer()
    await runInProcess(sb, { json: true, rows: { signedIn: () => false } })
    expect(server.requests).toHaveLength(0)
    expect(server.left()).toBe(10)
  })

  it('in safe mode, no request is made', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    process.env['SHIPGUARD_SAFE_MODE'] = '1'
    const server = stubServer()
    await runInProcess(sb, { json: true, rows: { signedIn: () => true } })
    expect(server.requests).toHaveLength(0)
  })
})
