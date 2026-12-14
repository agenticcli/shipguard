/**
 * `shipguard agents` across runs: the findings file of the last run is read (ids only), so each finding is new or still open
 * and the ones that are gone are counted as fixed. Every name here is made up.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { makeSandbox, removeSandboxes } from './helpers/agents-harness.js'
import { DEMO_ROWS, proPlanRead, runInProcess, servedRows } from './helpers/agents-inproc.js'

vi.mock('../../src/core/auth.js', async (orig) => ({ ...(await orig<object>()), getAuthToken: () => Promise.resolve('test-credential') }))
vi.setConfig({ testTimeout: 60_000 })
afterAll(() => removeSandboxes())
beforeAll(() => undefined)

const WIDE = { isTTY: true, columns: 100, rows: 30, color: false, unicode: true }
type Json = { report: { findings: Array<{ id: string; state: string; status: string }>; lastRun: { at: string; fixed: string[] } | null } }
const run = async (sb: ReturnType<typeof makeSandbox>): Promise<Json> => (await runInProcess(sb, { json: true })).json as Json
const FILE = '.shipguard/agents-report.json'

describe('findings across runs', () => {
  it('first run: all new and no earlier run; second: none new; after one fix: it is fixed and nothing is new', async () => {
    const sb = makeSandbox('demo')
    const first = await run(sb)
    expect(first.report.lastRun).toBeNull()
    const open = first.report.findings.filter((f) => f.status === 'not-followed')
    expect(open.length).toBeGreaterThan(0)
    expect(first.report.findings.every((f) => f.state === 'new')).toBe(true)

    const second = await run(sb)
    expect(second.report.lastRun).not.toBeNull()
    expect(second.report.lastRun!.fixed).toEqual([])
    expect(second.report.findings.filter((f) => f.state === 'new')).toEqual([])
    expect(second.report.findings.length).toBe(first.report.findings.length)

    // One bad setting is removed: that finding is fixed, nothing is new.
    writeFileSync(join(sb.project, '.claude', 'settings.json'), JSON.stringify({ permissions: { defaultMode: 'default' } }))
    const third = await run(sb)
    expect(third.report.lastRun!.fixed.length).toBeGreaterThan(0)
    expect(third.report.findings.filter((f) => f.state === 'new')).toEqual([])
    expect(third.report.findings.length).toBeLessThan(second.report.findings.length)
  })

  it('the screen has one movement line once there is an earlier run (inside 30 lines), none on a first run', async () => {
    const sb = makeSandbox('demo')
    const firstScreen = (await runInProcess(sb, { screen: WIDE })).lines
    expect(firstScreen.some((l) => l.includes('Since your last run'))).toBe(false)
    const secondScreen = (await runInProcess(sb, { screen: WIDE })).lines
    expect(secondScreen.filter((l) => l.includes('Since your last run'))).toHaveLength(1)
    expect(secondScreen.length).toBeLessThanOrEqual(30)
    expect(secondScreen.find((l) => l.includes('Since your last run'))).toMatch(/0 new, 0 fixed, \d+ still open/)
    // The plain block says it too.
    const plain = (await runInProcess(sb)).lines
    expect(plain.some((l) => l.startsWith('Since your last run: 0 new, 0 fixed'))).toBe(true)
  })

  it('served checks are compared too: ids and statuses only', async () => {
    const sb = makeSandbox('demo')
    const rows = { ...servedRows(DEMO_ROWS).deps, cachedPlan: async () => proPlanRead('10 of 1000 scans used this month') }
    const once = async (): Promise<Json> => (await runInProcess(sb, { json: true, rows })).json as Json
    const first = await once()
    const served = first.report.findings.filter((f) => f.status === 'not-followed')
    expect(served.length).toBeGreaterThan(0)
    const second = await once()
    expect(second.report.lastRun).not.toBeNull()
    expect(second.report.findings.filter((f) => f.state === 'new')).toEqual([])
    expect(second.report.lastRun!.fixed).toEqual([])
  })

  it('a findings file that cannot be used is ignored and said so: no earlier run to compare', async () => {
    const sb = makeSandbox('demo')
    mkdirSync(join(sb.project, '.shipguard'), { recursive: true })
    writeFileSync(join(sb.project, FILE), '{"report":{"version":2,"findings":[]}}')
    const r = await runInProcess(sb, { screen: WIDE })
    expect(r.lines.join('\n')).toContain('No earlier run to compare')
    const j = await run(sb)
    expect(j.report.lastRun).not.toBeNull()
  })
})
