/**
 * `shipguard agents`: each kind of plain fact a served row can match (setting, ruleClass, changeClass, agentFile), end to end.
 * For every kind a planted setup makes one made-up row OPEN and one made-up row CLEAR. The facts come from the real producer,
 * the rows through the real signed fetch (throwaway keys), and the result is checked on the screen and in `paidRows` of --json.
 * Every row id and text here is made up.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { approveNow, ensureBuilt, makeSandbox, removeSandboxes, saveConsent, type Sandbox } from './helpers/agents-harness.js'
import { runInProcess, servedRows } from './helpers/agents-inproc.js'

vi.mock('../../src/core/auth.js', async (orig) => ({ ...(await orig<object>()), getAuthToken: () => Promise.resolve('test-credential') }))
vi.setConfig({ testTimeout: 30_000 })

beforeAll(() => ensureBuilt(), 120_000)
afterAll(() => removeSandboxes())

type Equals = string | number | boolean
const row = (id: string, kind: string, key: string, equals: Equals): Record<string, unknown> => ({
  id, agent: 'claude-code', modes: ['any'], versionScope: { from: null, before: null }, match: { kind, key, equals }, status: 'open', severity: 'medium',
  fix: `Made-up fix for ${id}.`,
})

interface Paid { state: string; open: Array<{ id: string; evidence: string }>; clear: Array<{ id: string; evidence: string }>; ignored: number }

async function run(sb: Sandbox, rows: Array<Record<string, unknown>>): Promise<{ paid: Paid; text: string }> {
  const served = servedRows(rows)
  const json = (await runInProcess(sb, { json: true, rows: served.deps })).json as { paidRows: Paid }
  const screen = await runInProcess(sb, { rows: served.deps })
  return { paid: json.paidRows, text: screen.lines.join(' ').replace(/\s+/g, ' ') }
}

function expectOpenAndClear(r: { paid: Paid; text: string }, open: string, clear: string, evidence: string, onScreen = true): void {
  expect(r.paid.state).toBe('loaded')
  expect(r.paid.ignored).toBe(0)
  expect(r.paid.open.map((x) => x.id)).toEqual([open])
  expect(r.paid.clear.map((x) => x.id)).toEqual([clear])
  expect(r.paid.open[0]!.evidence).toBe(evidence)
  // The fix text of a served row is in --json only (the screen has no fix line); the clear row has none on the screen.
  expect(JSON.stringify(r.paid.open)).toContain(`Made-up fix for ${open}.`)
  expect(r.text).not.toContain(`Made-up fix for ${clear}`)
  if (!onScreen) return // change rows are in the changes lines and the JSON, not in a report area
}

describe('served rows by fact kind', () => {
  it('setting: the start mode in the home folder', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const r = await run(sb, [row('zz-set-open', 'setting', 'permissions.defaultMode', 'default'), row('zz-set-clear', 'setting', 'permissions.defaultMode', 'plan')])
    expectOpenAndClear(r, 'zz-set-open', 'zz-set-clear', 'setting: permissions.defaultMode')
  })

  it('ruleClass: an always-allow rule class that is present, and one that is provably absent', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const r = await run(sb, [row('zz-rule-open', 'ruleClass', 'runs-any-program', 'true'), row('zz-rule-clear', 'ruleClass', 'blanket-bash', 'true')])
    expectOpenAndClear(r, 'zz-rule-open', 'zz-rule-clear', 'ruleClass: runs-any-program')
  })

  it('ruleClass: a settings file that could not be read makes the absent class unknown, so the row is neither open nor clear', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    writeFileSync(`${sb.project}/.claude/settings.local.json`, '{ not json')
    const r = await run(sb, [row('zz-rule-clear', 'ruleClass', 'blanket-bash', 'true')])
    expect(r.paid.open).toEqual([])
    expect(r.paid.clear).toEqual([])
  })

  it('agentFile: a sub-agent file that sets its own mode', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    mkdirSync(`${sb.project}/.claude/agents`, { recursive: true })
    writeFileSync(`${sb.project}/.claude/agents/helper.md`, '---\nname: helper\ndescription: made-up helper\npermissionMode: acceptEdits\n---\nMade-up helper body.\n')
    const r = await run(sb, [row('zz-file-open', 'agentFile', 'permissionMode', 'acceptEdits'), row('zz-file-clear', 'agentFile', 'permissionMode', 'bypassPermissions')])
    expectOpenAndClear(r, 'zz-file-open', 'zz-file-clear', 'agentFile: permissionMode')
  })

  it('changeClass: a change since approval; a class that did not happen reads clear', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    await approveNow(sb, new Date().toISOString())
    // A new tool server with a program to run and a web address: new ways to run and to reach the network.
    writeFileSync(`${sb.project}/.mcp.json`, JSON.stringify({ mcpServers: { docs: { command: 'npx', args: ['mcp-remote@0.1.15', 'https://example.com/mcp'] } } }))
    const probe = await run(sb, [])
    expect(probe.paid.state).toBe('loaded')
    // 90 = a new way to run something (the served change numbers are '90' to '96').
    const r = await run(sb, [row('zz-chg-open', 'changeClass', '90', 'true'), row('zz-chg-clear', 'changeClass', '95', 'true')])
    expectOpenAndClear(r, 'zz-chg-open', 'zz-chg-clear', 'changeClass: 90', false)
  })

  it('changeClass: with no approved setup there is no change fact, so no row is open or clear', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const r = await run(sb, [row('zz-chg-open', 'changeClass', '90', 'true'), row('zz-chg-clear', 'changeClass', '95', 'true')])
    expect(r.paid.open).toEqual([])
    expect(r.paid.clear).toEqual([])
  })
})
