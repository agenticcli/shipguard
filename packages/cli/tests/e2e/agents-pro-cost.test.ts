/**
 * What a signed-in `shipguard agents` run costs the person, as the command code does it (nothing is stubbed but the network):
 *   - one rulebook request per run, with a fresh scan id each time and the same id as the idempotency key;
 *   - the request asks for the rows token only; the stubbed server here does not count it (the number in `X-Credits-Remaining` is the
 *     same before and after), but the live server does: every Pro rulebook download uses one monthly scan. An older server that sends
 *     general rules too still works;
 *   - the one file written is the freshness floor in the person's own `.shipguard` folder;
 *   - signed out, or in safe mode, no request is made and nothing is written.
 * The stub is the server's contract, not a measurement of the live server. Every name and text here is made up.
 */
import { existsSync, readdirSync, rmSync } from 'node:fs'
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

/**
 * A server that sells 10 scans and answers with a really signed fake release. The default server knows the rows-only request
 * (no general rule set asked for): it does not count it and sends the row rules only. An older server (`older`) counts every
 * request as one scan and sends the general rules as well.
 */
function stubServer(older = false): Server {
  let left = 10
  const requests: Server['requests'] = []
  globalThis.fetch = (async (_url: unknown, init?: { headers?: Record<string, string>; body?: string }) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as { scanId: string; frameworks: string[] }
    requests.push({ scanId: body.scanId, idempotencyKey: init?.headers?.['Idempotency-Key'] ?? null, frameworks: body.frameworks })
    const rowsOnly = !older && !body.frameworks.includes('generic')
    if (!rowsOnly) left -= 1
    const f = await signedGuidanceRelease({
      rules: [
        { id: 'generic.fake.free-rule', title: 'Fake free rule', pattern: 'FAKE_VALUE', tier: 'free' },
        { id: switchRuleId(ROWS_TOKEN), title: 'rows switch', pattern: 'ON', framework: ROWS_TOKEN },
        ...DEMO_ROWS.map((r, i) => ({ id: `${ROW_RULE_PREFIX}zz${i}`, title: 'served row', pattern: entryOf(r), framework: ROWS_TOKEN })),
      ],
      scanId: body.scanId,
      frameworks: body.frameworks,
      deliver: (r) => !rowsOnly || r.framework === ROWS_TOKEN,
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
    expect(before - after).toBe(0) // a rows-only request is not counted as a scan
    expect(server.requests[0]!.idempotencyKey).toBe(server.requests[0]!.scanId)
    expect(server.requests[0]!.frameworks).toEqual([ROWS_TOKEN])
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
    expect(server.left()).toBe(10)
  })

  it('an older server still counts the request and sends general rules too: the report loads the rows all the same', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    rmSync(floorFile, { force: true }) // each fake release has a random sequence number: start without an earlier floor
    const server = stubServer(true)
    const run = await runInProcess(sb, { json: true, rows: { signedIn: () => true } })
    expect(server.requests[0]!.frameworks).toEqual([ROWS_TOKEN])
    expect(server.left()).toBe(9)
    expect((run.json as { paidRows: { state: string } }).paidRows.state).toBe('loaded')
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
