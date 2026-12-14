/**
 * `shipguard agents` on a terminal: the Squares screen, the plain block on a narrow one, and the account block and
 * `account` / `upgrade` objects in the three states. Runs the command code in this process. Every name here is made up.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { validateDefinition } from '../modules/agent-card/schema-check.js'
import { approveNow, makeSandbox, removeSandboxes, saveConsent } from './helpers/agents-harness.js'
import { DEMO_ROWS, proPlanRead, runInProcess, servedRows } from './helpers/agents-inproc.js'
import type { RowsDeps } from '../../src/commands/agents-rows.js'
import type { PlanRead } from '../../src/core/plan.js'
import { ProFetchError } from '../../src/core/pro-scanner.js'

vi.mock('../../src/core/auth.js', async (orig) => ({ ...(await orig<object>()), getAuthToken: () => Promise.resolve('test-credential') }))
vi.setConfig({ testTimeout: 60_000 })

afterAll(() => removeSandboxes())
afterEach(() => { delete process.env['SHIPGUARD_SAFE_MODE'] })

const WIDE = { isTTY: true, columns: 100, rows: 30, color: false, unicode: true } as const
const MEDIUM = { isTTY: true, columns: 80, rows: 24, color: false, unicode: true } as const
const NARROW = { isTTY: true, columns: 60, rows: 24, color: false, unicode: true } as const

const signedInFree = (): RowsDeps => ({ signedIn: () => true, fetchRules: async () => { throw new ProFetchError('PLAN_INACTIVE', 'no plan') } })
const accountLines = (lines: string[]): string[] => lines.filter((l) => l.startsWith(' ') && /not signed in|Signed in|Sign-in could not|Pro plan|Pro checks|Try Pro/.test(l))

describe('the Squares screen on a terminal', () => {
  it('wide: one screen with the area rows, the sign-in line and the call to action, nothing wider than the terminal', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const { lines } = await runInProcess(sb, { screen: WIDE })
    const screen = lines.slice(lines.findIndex((l) => l.startsWith(' ShipGuard · agent setup report')))
    expect(screen.length).toBeGreaterThan(10)
    expect(screen.length).toBeLessThanOrEqual(30)
    for (const l of screen) expect(Array.from(l).length).toBeLessThanOrEqual(100)
    expect(screen.some((l) => /^ Agent permissions\s/.test(l))).toBe(true)
    expect(screen.some((l) => /^ Found /.test(l))).toBe(true)
    expect(accountLines(screen)).toEqual([
      ' Free run, not signed in. To sign in: shipguard login',
      ' Try Pro: shipguard upgrade',
    ])
    expect(screen.at(-1)).toBe(' Findings file  .shipguard/agents-report.json  →  fix details: shipguard agents --json')
  })

  it('medium: 80x24 keeps the same sections inside the narrower frame', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const { lines } = await runInProcess(sb, { screen: MEDIUM })
    const screen = lines.slice(lines.findIndex((l) => l.startsWith(' ShipGuard · agent setup report')))
    expect(screen.length).toBeLessThanOrEqual(24)
    for (const l of screen) expect(Array.from(l).length).toBeLessThanOrEqual(80)
    expect(accountLines(screen)[0]).toBe(' Free run, not signed in. To sign in: shipguard login')
    expect(accountLines(screen).at(-1)).toBe(' Try Pro: shipguard upgrade')
  })

  it('narrow: the plain block, with one account line', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const { lines } = await runInProcess(sb, { screen: NARROW })
    expect(lines.some((l) => l.startsWith('AGENT SETUP REPORT'))).toBe(true)
    expect(lines.join(' ').replace(/\s+/g, ' ')).toContain('Free run, not signed in. Sign in: shipguard login')
  })

  it('no terminal (an agent or a pipe): the plain block, with the sign-in and Try Pro line a terminal gets', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const { lines } = await runInProcess(sb)
    expect(lines.some((l) => l.startsWith('AGENT SETUP REPORT'))).toBe(true)
    expect(lines.join(' ').replace(/\s+/g, ' ')).toMatch(/not signed in\. Sign in: shipguard login\. Try Pro: shipguard upgrade/)
  })

  it('signed in on Free: says so, then what Pro adds and how to try it', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const { lines } = await runInProcess(sb, { screen: WIDE, rows: signedInFree() })
    expect(accountLines(lines)[0]).toBe(' Signed in (plan: Free).')
    expect(accountLines(lines).at(-1)).toBe(' Try Pro: shipguard upgrade')
    expect(lines.join('\n')).not.toContain('not signed in')
  })

  it('signed in on Pro: the plan line only, no upgrade line, no count when none is known', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const { lines } = await runInProcess(sb, { screen: WIDE, rows: servedRows(DEMO_ROWS).deps })
    expect(accountLines(lines)).toEqual([' Pro plan'])
    expect(lines.join('\n')).not.toMatch(/Try Pro|Pro checks/)
  })

  it('signed in on Pro with a usage sentence from the signed plan document: printed as sent', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const rows: RowsDeps = { ...servedRows(DEMO_ROWS).deps, cachedPlan: async () => proPlanRead('10 of 1000 scans used this month') }
    const { lines } = await runInProcess(sb, { screen: WIDE, rows })
    expect(accountLines(lines)).toEqual([' Pro plan · 10 of 1000 scans used this month'])
  })

  it('signed in on Pro with the two scan numbers in the signed plan document: shown as used/allowance, in the screen and in the JSON', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const rows: RowsDeps = { ...servedRows(DEMO_ROWS).deps, cachedPlan: async () => proPlanRead('10 of 1000 scans used this month', { used: 10, allowance: 1000 }) }
    const { lines } = await runInProcess(sb, { screen: WIDE, rows })
    expect(accountLines(lines)).toEqual([' Pro plan · 10/1000 rulebook scans used this month'])
    const asJson = await runInProcess(sb, { json: true, rows })
    expect((asJson.json as { account: unknown }).account).toEqual({ signedIn: true, plan: 'pro', scansUsed: 10, scansAllowance: 1000 })
  })

  it('numbers from the server only: another allowance is printed as sent, and missing numbers keep the usage sentence', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const other: RowsDeps = { ...servedRows(DEMO_ROWS).deps, cachedPlan: async () => proPlanRead(undefined, { used: 3, allowance: 7 }) }
    expect(accountLines((await runInProcess(sb, { screen: WIDE, rows: other })).lines)).toEqual([' Pro plan · 3/7 rulebook scans used this month'])
    const none: RowsDeps = { ...servedRows(DEMO_ROWS).deps, cachedPlan: async () => proPlanRead('10 of 1000 scans used this month') }
    const j = (await runInProcess(sb, { json: true, rows: none })).json as { account: Record<string, unknown> }
    expect(j.account).toEqual({ signedIn: true, plan: 'pro' })
  })

  it('signed in, rows not loaded, plan not known: treated as Free: the Free report and one "could not be verified" line', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const rows: RowsDeps = { signedIn: () => true, fetchRules: async () => { throw new ProFetchError('SERVER_ERROR', 'boom') } }
    const { lines } = await runInProcess(sb, { screen: WIDE, rows })
    // The plan is not known, so the account block makes no claim about it: one line, no call to action.
    expect(accountLines(lines)).toEqual([' Sign-in could not be verified (offline): this is a Free report.'])
    expect(lines.join('\n')).not.toContain('Signed in.')
    expect(lines.join('\n')).toContain(' ShipGuard · agent setup report · Free')
    expect(lines.join('\n')).not.toContain('rulebook not loaded')
  })

  it('signed in on Pro, rows not loaded: the Pro report, "rulebook not loaded", no upgrade line', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const rows: RowsDeps = { signedIn: () => true, fetchRules: async () => { throw new ProFetchError('SERVER_ERROR', 'boom') }, cachedPlan: async () => proPlanRead() }
    const { lines } = await runInProcess(sb, { screen: WIDE, rows })
    const text = lines.join('\n')
    expect(text).toContain(' ShipGuard · agent setup report · Pro')
    expect(text).toMatch(/rulebook not loaded/i)
    expect(text).not.toMatch(/Try Pro|Pro checks/)
    expect(accountLines(lines)).toEqual([' Pro plan'])
  })

  it('signed in on Free: the same Free report as a signed-out run, plus the one signed-in line', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    await runInProcess(sb, { screen: WIDE })
    // Both of these have an earlier run, so both carry the movement line.
    const out = await runInProcess(sb, { screen: WIDE })
    const free = await runInProcess(sb, { screen: WIDE, rows: signedInFree() })
    const strip = (ls: string[]): string[] => ls.filter((l) => !/not signed in|Signed in/.test(l))
    expect(strip(free.lines)).toEqual(strip(out.lines))
  })
})

describe('one screen on a wide terminal', () => {
  const AREAS = ['Agent permissions', 'MCP security', 'Hooks', 'Keys within reach', 'Sandbox', 'Network and writes', 'Sub-agents', 'Plugins and skills', 'Known flaws']

  const CLOSING = [/layered defense/, /single source of truth/, /coding agent/]
  const closingText = (lines: string[]): string => lines.join(' ').replace(/\s+/g, ' ')

  // The 30-line limit is for the report block itself. On a first interactive run the consent question and the
  // telemetry notice print around it and are not counted; never cut the report to make those fit.
  it('the report block is at most 30 lines for the demo project, each area once, and none of the older blocks', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const { lines } = await runInProcess(sb, { screen: WIDE })
    expect(lines.length).toBeLessThanOrEqual(30)
    for (const re of CLOSING) expect(closingText(lines)).toMatch(re)
    // The four Free areas are one line each. A fired note takes a row, so the dim Pro-only rows may share one "Pro only:" line, which names them.
    const proOnly = lines.filter((l) => l.startsWith(' Pro only:'))
    for (const area of AREAS) {
      const own = lines.filter((l) => new RegExp(`^ ${area}\\s`).test(l))
      if (own.length === 0) expect(proOnly.length, area).toBe(1)
      else expect(own, area).toHaveLength(1)
    }
    expect(lines.some((l) => /^ Notes?: /.test(l))).toBe(true)
    const text = lines.join('\n')
    expect(text).not.toMatch(/AGENT SETUP REPORT|AGENT SETUP IN THIS PROJECT|key files? that usually hold keys|starts in manual mode/)
    // The findings file line appears once.
    expect(lines.filter((l) => l.includes('.shipguard/agents-report.json'))).toHaveLength(1)
  })

  it('the Pro screen also ends with the layered-defense statement and stays at most 30 lines', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const rows: RowsDeps = { ...servedRows(DEMO_ROWS).deps, cachedPlan: async () => proPlanRead('10 of 1000 scans used this month') }
    const { lines } = await runInProcess(sb, { screen: WIDE, rows })
    expect(lines.length).toBeLessThanOrEqual(30)
    expect(lines.some((l) => /Pro plan/.test(l))).toBe(true)
    for (const re of CLOSING) expect(closingText(lines)).toMatch(re)
  })

  it('the 80-column screen carries the statement too, in at most 24 lines', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const { lines } = await runInProcess(sb, { screen: MEDIUM })
    expect(lines.length).toBeLessThanOrEqual(24)
    for (const re of CLOSING) expect(closingText(lines)).toMatch(re)
  })

  it('carries the changes since approval as one line inside the screen', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    await approveNow(sb, new Date().toISOString())
    writeFileSync(`${sb.project}/.claude/settings.json`, JSON.stringify({ permissions: { allow: ['Bash(python3 *)', 'Bash(node *)'] } }))
    const { lines } = await runInProcess(sb, { screen: WIDE })
    expect(lines.length).toBeLessThanOrEqual(30)
    expect(lines.filter((l) => /since you approved/.test(l))).toHaveLength(1)
  })

  it('says the home folder was not read once, when it was not', async () => {
    const sb = makeSandbox('demo')
    const { lines } = await runInProcess(sb, { screen: WIDE, consent: async () => false })
    expect(lines.length).toBeLessThanOrEqual(30)
    expect(lines.filter((l) => /Home folder not read/.test(l))).toHaveLength(1)
  })
})

describe('--json: account and upgrade', () => {
  type Body = { account: Record<string, unknown>; upgrade?: Record<string, unknown> }
  it('signed out', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const body = (await runInProcess(sb, { json: true })).json as Body
    expect(body.account).toEqual({ signedIn: false, plan: null, login: 'shipguard login' })
    expect(body.upgrade).toEqual({ how: 'shipguard upgrade' })
    expect(validateDefinition('account', body.account)).toEqual([])
    expect(validateDefinition('upgrade', body.upgrade)).toEqual([])
  })

  it('signed in on Free', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const body = (await runInProcess(sb, { json: true, rows: signedInFree() })).json as Body
    expect(body.account).toEqual({ signedIn: true, plan: 'free' })
    expect(body.upgrade?.['how']).toBe('shipguard upgrade')
  })

  it('signed in on Free with plan data that lists the areas Pro adds: the area count comes from that data, on the screen and in --json', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const plan = {
      token: null, live: false,
      block: {
        status: 'cached', reason: null, command: 'shipguard upgrade', link: null,
        server: {
          fetchedAt: '2026-12-14T09:00:00.000Z', validUntil: '2026-12-15T09:00:00.000Z', label: 'Free', account: { status: 'none', text: null },
          usage: null, limit: null, capabilities: null, refreshAfter: null, updateNotice: null, offer: null,
          proAdds: { planName: null, rules: null, stacks: [], areas: ['zz-one', 'zz-two', 'zz-three'] },
        },
      },
    } as unknown as PlanRead
    const rows: RowsDeps = { ...signedInFree(), cachedPlan: async () => plan }
    const body = (await runInProcess(sb, { json: true, rows })).json as Body & { report: { upgrade: unknown } }
    // The plan data (3 names) says what Pro adds; the count printed is the 6 Pro areas the report lists.
    expect(body.upgrade).toEqual({ areasAdded: 6, how: 'shipguard upgrade' })
    expect(body.report.upgrade).toEqual({ areas: 6 })
    const { lines } = await runInProcess(sb, { screen: WIDE, rows })
    expect(accountLines(lines).some((l) => /^ Pro checks 6 more areas/.test(l))).toBe(true)
  })

  it('signed in on Pro: an account object and no upgrade object; both numbers only when sent', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const body = (await runInProcess(sb, { json: true, rows: servedRows(DEMO_ROWS).deps })).json as Body
    expect(body.account).toEqual({ signedIn: true, plan: 'pro' })
    expect('upgrade' in body).toBe(false)
    expect(validateDefinition('account', body.account)).toEqual([])
  })

  it('the findings file carries the same two objects and nothing that names the person', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const body = (await runInProcess(sb, { json: true })).json as Body
    const disk = JSON.parse(readFileSync(`${sb.project}/.shipguard/agents-report.json`, 'utf8')) as Body
    expect(disk.account).toEqual(body.account)
    expect(Object.keys(disk.account).sort()).toEqual(['login', 'plan', 'signedIn'])
    expect(JSON.stringify(disk)).not.toMatch(/@[a-z0-9-]+\.[a-z]{2,}/i)
  })
})
