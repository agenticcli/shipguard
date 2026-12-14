/**
 * The agent setup report asks for its fact rows ONLY (the rows token, no general rule set), so the request is not counted
 * against the scan allowance. The answer is verified against the row rules alone; an older server that answers with the general
 * rules too is still verified in full and then cut down. A refusal for volume or a time-out never fails the report: it prints
 * as a Free report with one plain line. Runs the command code in this process with a real signed fake release. Fake data only.
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import { makeSandbox, removeSandboxes, saveConsent } from './helpers/agents-harness.js'
import { DEMO_ROWS, runInProcess, servedRows } from './helpers/agents-inproc.js'
import { ROWS_TOKEN, loadPaidRows, type RowsDeps } from '../../src/commands/agents-rows.js'
import { ProFetchError } from '../../src/core/pro-scanner.js'

vi.mock('../../src/core/auth.js', async (orig) => ({ ...(await orig<object>()), getAuthToken: () => Promise.resolve('test-credential') }))
vi.setConfig({ testTimeout: 60_000 })

afterAll(() => removeSandboxes())

const WIDE = { isTTY: true, columns: 100, rows: 30, color: false, unicode: true } as const
const accountLines = (lines: string[]): string[] => lines.filter((l) => l.startsWith(' ') && /not signed in|Signed in|Sign-in|Pro plan|Pro checks|Try Pro/.test(l))

describe('rows-only request', () => {
  it('the request carries the rows token and nothing else (no general set, no categories)', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const served = servedRows(DEMO_ROWS)
    await runInProcess(sb, { rows: served.deps })
    expect(served.asked()).toBe(1)
    expect(served.sent()).toEqual([[ROWS_TOKEN]])
  })

  it('a server that knows the request sends the row rules only: the verifier accepts it and the rows load', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const { json } = await runInProcess(sb, { json: true, rows: servedRows(DEMO_ROWS).deps })
    expect((json as { account: { plan: string } }).account.plan).toBe('pro')
  })

  it('an older server sends the general rules as well: verified in full, cut down, the rows still load', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const older = servedRows(DEMO_ROWS, [], false, true, undefined, 'older')
    const { json } = await runInProcess(sb, { json: true, rows: older.deps })
    expect(older.sent()).toEqual([[ROWS_TOKEN]])
    expect((json as { account: { plan: string } }).account.plan).toBe('pro')
  })

  it('what the verifier hands on is the row rules only, from either server', async () => {
    const idsOf = async (server: 'rows-only' | 'older') => {
      const rules = await servedRows(DEMO_ROWS, [], false, true, undefined, server).deps.fetchRules!([ROWS_TOKEN], 'https://agenticcli.dev', 'scan-ids')
      return rules.map((r) => r.id)
    }
    const fresh = await idsOf('rows-only')
    const older = await idsOf('older')
    expect(fresh).not.toContain('generic.fake.free-rule')
    expect(older).toEqual(fresh)
    expect(fresh.length).toBe(DEMO_ROWS.length + 1) // the rows and the module switch
  })

  it('the same rows come out of both answers', async () => {
    const sbA = makeSandbox('demo')
    const sbB = makeSandbox('demo')
    await saveConsent(sbA)
    await saveConsent(sbB)
    const a = (await runInProcess(sbA, { json: true, rows: servedRows(DEMO_ROWS).deps })).json as { paidRows: unknown; report: unknown }
    const b = (await runInProcess(sbB, { json: true, rows: servedRows(DEMO_ROWS, [], false, true, undefined, 'older').deps })).json as { paidRows: unknown; report: unknown }
    expect(a.paidRows).toMatchObject({ state: 'loaded' })
    expect(b.paidRows).toEqual(a.paidRows)
    expect(b.report).toEqual(a.report)
  })

  it('an answer that is neither the row rules nor the usual set is refused, never half-used', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    // One delivered rule removed from the signed list: the set no longer matches either expectation.
    const tampered = servedRows(DEMO_ROWS, [], false, true, (response) => {
      const list = response['selectedRules'] as unknown[]
      list.pop()
    })
    const { lines } = await runInProcess(sb, { screen: WIDE, rows: tampered.deps })
    expect(lines.join('\n')).not.toContain('agent setup report · Pro')
    expect(lines.join('\n')).toContain('agent setup report · Free')
  })
})

describe('refusal for volume and time-out: the report still prints, as a Free report, with one plain line', () => {
  it('429: plain message, Free report, exit-0 style output (no throw)', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const rows: RowsDeps = { signedIn: () => true, fetchRules: async () => { throw new ProFetchError('RATE_LIMITED', 'Rate limited', { retryAfterSeconds: 30 }) } }
    const { lines } = await runInProcess(sb, { screen: WIDE, rows })
    expect(accountLines(lines)).toEqual([' Sign-in not verified (too many requests, try later): this is a Free report.'])
    expect(lines.join('\n')).toContain(' ShipGuard · agent setup report · Free')
  })

  it('429: JSON still has the whole report and the plain reason', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const rows: RowsDeps = { signedIn: () => true, fetchRules: async () => { throw new ProFetchError('RATE_LIMITED', 'Rate limited') } }
    const { json } = await runInProcess(sb, { json: true, rows })
    expect((json as { account: { plan: unknown } }).account.plan).toBeNull()
    expect(json).toHaveProperty('report')
    expect(json).toHaveProperty('agentReach')
  })

  it('time-out: plain message naming the 20 seconds, Free report still prints', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const rows: RowsDeps = { signedIn: () => true, fetchRules: async () => { throw new ProFetchError('SERVER_ERROR', 'The rulebook service did not answer within 20 seconds.', { timedOut: true }) } }
    const { lines } = await runInProcess(sb, { screen: WIDE, rows })
    expect(accountLines(lines)).toEqual([' Sign-in not verified (no answer in 20 s): this is a Free report.'])
    expect(lines.join('\n')).toContain(' ShipGuard · agent setup report · Free')
  })

  it('time-out of the rows request: the reason is the plain 20 seconds sentence', async () => {
    const sink = {}
    const view = await loadPaidRows(
      { } as never,
      { signedIn: () => true, sink, fetchRules: async () => { throw new ProFetchError('SERVER_ERROR', 'x', { timedOut: true }) } },
    )
    expect(view).toEqual({ state: 'not-loaded', reason: 'the service did not answer within 20 seconds' })
    expect(sink).toEqual({ errorCode: 'SERVER_ERROR', timedOut: true })
  })
})
