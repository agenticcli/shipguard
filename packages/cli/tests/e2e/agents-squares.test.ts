/**
 * `shipguard scan agents` on a terminal: the wide and the narrow screen, the plan words and the last line, and the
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

const WIDE = { isTTY: true, columns: 120, rows: 30, color: false, unicode: true } as const
const AT_100 = { isTTY: true, columns: 100, rows: 30, color: false, unicode: true } as const
const MEDIUM = { isTTY: true, columns: 80, rows: 24, color: false, unicode: true } as const
const NARROW = { isTTY: true, columns: 60, rows: 24, color: false, unicode: true } as const

const signedInFree = (): RowsDeps => ({ signedIn: () => true, fetchRules: async () => { throw new ProFetchError('PLAN_INACTIVE', 'no plan') } })
/** The plan words at the top and the last line of the screen. */
const planLines = (lines: string[]): string[] => lines.filter((l) => /^(ShipGuard|Free plan|Pro plan|Signed in|see what Pro adds)/.test(l))
const lastLine = (lines: string[]): string => lines.at(-1)!

describe('the agents screen on a terminal', () => {
  it('wide: cards with the area rows, top findings, one summary line and one last line, nothing wider than the screen', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const { lines } = await runInProcess(sb, { screen: WIDE })
    expect(lines.length).toBeGreaterThan(10)
    for (const l of lines) expect(Array.from(l).length).toBeLessThanOrEqual(100)
    expect(lines[0]).toBe('ShipGuard · scan agents   Free plan · signed out')
    expect(lines.some((l) => /^│ Agent permissions\s/.test(l))).toBe(true)
    expect(lines.some((l) => /^Top findings\s+\d+ of \d+ · all in \.shipguard\/agents-report\.json$/.test(l))).toBe(true)
    expect(lines.filter((l) => l.startsWith('Summary'))).toHaveLength(1)
    expect(lastLine(lines)).toBe('Free plan, signed out · sign in: shipguard login · see what Pro adds: shipguard upgrade')
  })

  it('at exactly 100 columns the wide screen is drawn one column short', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const { lines } = await runInProcess(sb, { screen: AT_100 })
    const widest = Math.max(...lines.map((l) => Array.from(l).length))
    expect(widest).toBe(99)
  })

  it('80 columns and 60 columns: the narrow screen, 72 wide, with a two-line last part', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    for (const screen of [MEDIUM, NARROW]) {
      const { lines } = await runInProcess(sb, { screen })
      for (const l of lines) expect(Array.from(l).length).toBeLessThanOrEqual(72)
      expect(lines[0]).toBe('ShipGuard · scan agents')
      expect(lines.at(-2)).toBe('Free plan, signed out · sign in: shipguard login')
      expect(lastLine(lines)).toBe('see what Pro adds: shipguard upgrade')
    }
  })

  it('no terminal (an agent or a pipe): the same screen in the narrow layout, no colour, with the sign-in and upgrade pointers', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const { lines } = await runInProcess(sb)
    expect(lines[0]).toBe('ShipGuard · scan agents')
    expect(lines.join('\n')).not.toMatch(/\x1b/)
    expect(lines.at(-2)).toBe('Free plan, signed out · sign in: shipguard login')
  })

  it('signed in on Free: says so, with the upgrade pointer and no sign-in pointer', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const { lines } = await runInProcess(sb, { screen: WIDE, rows: signedInFree() })
    expect(lines[0]).toBe('ShipGuard · scan agents   Free plan · signed in')
    expect(lastLine(lines)).toBe('Free plan, signed in · see what Pro adds: shipguard upgrade')
    expect(lines.join('\n')).not.toContain('signed out')
  })

  it('signed in on Pro: the plan words only, no upgrade pointer, no count when none is known', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const { lines } = await runInProcess(sb, { screen: WIDE, rows: servedRows(DEMO_ROWS).deps })
    expect(lines[0]).toBe('ShipGuard · scan agents   Pro plan · signed in')
    expect(lastLine(lines)).toBe('Pro plan, signed in · this run used 1')
    expect(lines.join('\n')).not.toMatch(/see what Pro adds/)
  })

  it('signed in on Pro with only a usage sentence in the signed plan document: no number is made up', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const rows: RowsDeps = { ...servedRows(DEMO_ROWS).deps, cachedPlan: async () => proPlanRead('10 of 1000 scans used this month') }
    const { lines } = await runInProcess(sb, { screen: WIDE, rows })
    expect(lastLine(lines)).toBe('Pro plan, signed in · this run used 1')
  })

  it('signed in on Pro with the two scan numbers in the signed plan document: shown as used of allowed, in the screen and in the JSON', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const rows: RowsDeps = { ...servedRows(DEMO_ROWS).deps, cachedPlan: async () => proPlanRead('10 of 1000 scans used this month', { used: 10, allowance: 1000 }) }
    const { lines } = await runInProcess(sb, { screen: WIDE, rows })
    expect(lastLine(lines)).toBe('Pro plan, signed in · 10 of 1,000 rulebook scans this month · this run used 1')
    const narrow = await runInProcess(sb, { screen: MEDIUM, rows })
    expect(lastLine(narrow.lines)).toBe('Pro plan, signed in · 10 of 1,000 rulebook scans')
    const asJson = await runInProcess(sb, { json: true, rows })
    expect((asJson.json as { account: unknown }).account).toEqual({ signedIn: true, plan: 'pro', scansUsed: 10, scansAllowance: 1000 })
  })

  it('numbers from the server only: another allowance is printed as sent, and missing numbers print none', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const other: RowsDeps = { ...servedRows(DEMO_ROWS).deps, cachedPlan: async () => proPlanRead(undefined, { used: 3, allowance: 7 }) }
    expect(lastLine((await runInProcess(sb, { screen: WIDE, rows: other })).lines)).toBe('Pro plan, signed in · 3 of 7 rulebook scans this month · this run used 1')
    const none: RowsDeps = { ...servedRows(DEMO_ROWS).deps, cachedPlan: async () => proPlanRead('10 of 1000 scans used this month') }
    const j = (await runInProcess(sb, { json: true, rows: none })).json as { account: Record<string, unknown> }
    expect(j.account).toEqual({ signedIn: true, plan: 'pro' })
  })

  it('signed in, rows not loaded, plan not known: treated as Free: the Free report, "plan not verified" and no upgrade pointer', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const rows: RowsDeps = { signedIn: () => true, fetchRules: async () => { throw new ProFetchError('SERVER_ERROR', 'boom') } }
    const { lines } = await runInProcess(sb, { screen: WIDE, rows })
    // The plan is not known, so the screen makes no claim about it: no call to action.
    expect(lines[0]).toBe('ShipGuard · scan agents   Plan not verified · signed in')
    expect(lastLine(lines)).toBe('Signed in, plan not verified')
    expect(lines.join('\n')).not.toContain('rulebook not loaded')
    expect(lines.some((l) => /^│ Sandbox\s+Pro\s+checks in Pro/.test(l))).toBe(true)
  })

  it('signed in on Pro, rows not loaded: the Pro report, "rulebook not loaded" in the Pro areas and one plain line', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const rows: RowsDeps = { signedIn: () => true, fetchRules: async () => { throw new ProFetchError('SERVER_ERROR', 'boom') }, cachedPlan: async () => proPlanRead() }
    const { lines } = await runInProcess(sb, { screen: WIDE, rows })
    const text = lines.join('\n')
    expect(lines[0]).toBe('ShipGuard · scan agents   Pro plan · signed in')
    expect(lines.filter((l) => /^│ (Sandbox|Network and writes|Sub-agents)\s+-\/10\s+rulebook not loaded/.test(l))).toHaveLength(3)
    expect(text).toMatch(/Paid rows were not loaded/)
    expect(text).not.toMatch(/see what Pro adds/)
  })

  it('signed in on Free: the same Free screen as a signed-out run, apart from the plan words', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    await runInProcess(sb, { screen: WIDE })
    const out = await runInProcess(sb, { screen: WIDE })
    const free = await runInProcess(sb, { screen: WIDE, rows: signedInFree() })
    const body = (ls: string[]): string[] => ls.slice(1, -1)
    expect(body(free.lines)).toEqual(body(out.lines))
    expect(planLines(free.lines)).not.toEqual(planLines(out.lines))
  })
})

describe('one agents screen', () => {
  const AREAS = ['Agent permissions', 'MCP security', 'Hooks', 'Keys within reach', 'Environment variables']
  const PRO_AREAS = ['Sandbox', 'Network and writes', 'Sub-agents', 'Plugins and skills', 'Known flaws', 'Changes since approval']

  it('each Free area once with its marks, each Pro-only area once as a grey Pro row, the findings file named once', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const { lines } = await runInProcess(sb, { screen: WIDE })
    for (const area of AREAS) expect(lines.filter((l) => new RegExp(`^│ ${area}\\s+\\d+/10`).test(l)), area).toHaveLength(1)
    for (const area of PRO_AREAS) expect(lines.filter((l) => new RegExp(`^│ ${area}\\s+Pro\\s+checks in Pro`).test(l)), area).toHaveLength(1)
    expect(lines.filter((l) => l.includes('.shipguard/agents-report.json'))).toHaveLength(1)
    // Nothing on a Free screen counts Pro checks or draws a hollow dot: no signed data carries those numbers yet.
    expect(lines.filter((l) => l.startsWith('│')).join('\n')).not.toMatch(/○|\d+ checks?\b/)
  })

  it('never says pass, fail, safe, unsafe, verdict, score or grade, and uses no em or en dash', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    for (const screen of [WIDE, NARROW]) {
      const text = (await runInProcess(sb, { screen })).lines.join('\n')
      expect(text).not.toMatch(/\b(pass|passed|fail|failed|safe|unsafe|verdict|score|grade)\b/i)
      expect(text).not.toMatch(/[–—]/)
    }
  })

  it('carries the changes since approval as one line before the summary', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    await approveNow(sb, new Date().toISOString())
    writeFileSync(`${sb.project}/.claude/settings.json`, JSON.stringify({ permissions: { allow: ['Bash(python3 *)', 'Bash(node *)'] } }))
    const { lines } = await runInProcess(sb, { screen: WIDE })
    expect(lines.filter((l) => /since you approved/.test(l))).toHaveLength(1)
    expect(lines.findIndex((l) => /since you approved/.test(l))).toBeLessThan(lines.findIndex((l) => l.startsWith('Summary')))
  })

  it('says the home folder was not read once, when it was not', async () => {
    const sb = makeSandbox('demo')
    const { lines } = await runInProcess(sb, { screen: WIDE, consent: async () => false })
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
    // The screen draws no count of what Pro adds (no signed source carries per-area numbers yet): it points to `shipguard upgrade`.
    expect(lastLine(lines)).toBe('Free plan, signed in · see what Pro adds: shipguard upgrade')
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
