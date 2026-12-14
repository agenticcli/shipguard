/**
 * `shipguard agents`: the doors, the setup lock and the served rows as the whole command prints and returns them.
 * The built binary is used for what needs no signing key; the Pro cases run the command code in this process with a really
 * signed fake release (made-up rows). Every name and text here is made up.
 */
import { writeFileSync } from 'node:fs'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { ProFetchError } from '../../src/core/pro-scanner.js'
import { doorsJson, paidRowsJson } from '../../src/modules/agent-card/screen.js'
import { validateDefinition } from '../modules/agent-card/schema-check.js'
import { approveNow, ensureBuilt, makeSandbox, removeSandboxes, runAgents, saveConsent } from './helpers/agents-harness.js'
import { proPlanRead, runInProcess, servedRows } from './helpers/agents-inproc.js'
import type { RowsDeps } from '../../src/commands/agents-rows.js'

/** A Pro account whose rows fetch is answered by `deps`: the plan comes from the cached signed plan document. */
const proRows = (deps: RowsDeps): RowsDeps => ({ ...deps, cachedPlan: async () => proPlanRead() })

vi.mock('../../src/core/auth.js', async (orig) => ({ ...(await orig<object>()), getAuthToken: () => Promise.resolve('test-credential') }))
vi.setConfig({ testTimeout: 30_000 })

beforeAll(() => ensureBuilt(), 120_000)
afterAll(() => removeSandboxes())
afterEach(() => { delete process.env['SHIPGUARD_SAFE_MODE'] })

const linesOf = (s: string): string[] => s.replace(/\n+$/, '').split('\n')

describe('doors', () => {
  it('names the doors as findings on the screen and puts them in --json', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const text = await runAgents(sb, [])
    const json = JSON.parse((await runAgents(sb, ['--json'])).stdout) as { doors: { doors: Array<{ headline: string; id: string }>; projectAdds: unknown[]; unsettled: unknown[] } }
    expect(text.code).toBe(0)
    const flat = text.stdout.replace(/\s+/g, ' ')
    expect(flat).toContain('Claude Code can change its own settings')
    expect(flat).toContain('Codex can change Claude Code settings')
    expect(validateDefinition('doors', json.doors)).toEqual([])
    expect(json.doors.doors.map((d) => d.headline)).toEqual(expect.arrayContaining(['Claude can rewrite its own settings', "Codex can rewrite Claude's settings"]))
  })

  it('without the home folder, says the doors were not read, on screen and in --json', async () => {
    const sb = makeSandbox('demo')
    const out = await runInProcess(sb, { consent: async () => false })
    const text = out.lines.join(' ').replace(/\s+/g, ' ')
    expect(text).toContain('Home folder not read')
    expect(text).toContain('doors between agents')
    const j = (await runInProcess(sb, { consent: async () => false, json: true })).json as { homeFolder: { read: boolean; notRead: string[] }; doors: unknown }
    expect(j.homeFolder).toMatchObject({ read: false, notRead: expect.arrayContaining(['doors between agents']) })
    // Empty here never means "no doors": homeFolder.notRead says the doors were not checked.
    expect(j.doors).toEqual({ doors: [], projectAdds: [], unsettled: [], notSeen: [] })
  })

  it('every name goes through the safe-text step in the JSON', () => {
    const doors = { doors: [], projectAdds: [], unsettled: [{ agent: 'codex', why: 'the starting mode\u001b[2J has more than one answer, so doors a and b are not judged' }] }
    const json = JSON.stringify(doorsJson(doors as never))
    expect(json).not.toContain('\u001b')
    expect(json).toContain('not judged')
  })
})

describe('the setup lock', () => {
  it('records the real project path, then sees a new tool server and a key moved into the file', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    await approveNow(sb, new Date().toISOString())
    const quiet = await runInProcess(sb)
    expect(quiet.lines.join('\n')).not.toContain('since you approved')
    expect(((await runInProcess(sb, { json: true })).json as { changes: { state: string } }).changes.state).toBe('quiet')
    writeFileSync(
      `${sb.project}/.mcp.json`,
      JSON.stringify({ mcpServers: { github: { command: 'npx', args: ['-y', 'example-github-server@1.2.0'], env: { GITHUB_TOKEN: 'example-not-a-real-token' } }, docs: { command: 'npx', args: ['mcp-remote@0.1.15', 'https://example.com/mcp'] } } }),
    )
    const later = await runInProcess(sb)
    expect(later.lines).toContain('new server docs: mcp-remote 0.1.15')
    expect(later.lines).toContain('Approve: shipguard agents approve')
  })

  it('a typed-in key shows as a change; the value itself is never in the output or the lock', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    writeFileSync(`${sb.project}/.mcp.json`, JSON.stringify({ mcpServers: { github: { command: 'npx', args: ['-y', 'example-github-server@1.2.0'], env: { GITHUB_TOKEN: '${GITHUB_TOKEN}' } } } }))
    await approveNow(sb, new Date().toISOString())
    writeFileSync(`${sb.project}/.mcp.json`, JSON.stringify({ mcpServers: { github: { command: 'npx', args: ['-y', 'example-github-server@1.2.0'], env: { GITHUB_TOKEN: 'example-not-a-real-token' } } } }))
    const out = await runInProcess(sb)
    // Long lines are wrapped at the panel width, so compare the text without the line breaks.
    expect(out.lines.join(' ').replace(/\s+/g, ' ')).toContain('github server: GITHUB_TOKEN now typed into the file')
    expect(out.lines.join('\n')).not.toContain('example-not-a-real-token')
  })

  it('--json carries the check state and, after a change, the change lines', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const none = (await runInProcess(sb, { json: true })).json as { changes: { state: string } }
    expect(validateDefinition('changes', none.changes)).toEqual([])
    expect(none.changes.state).toMatch(/lock-missing|project-not-approved/)
    await approveNow(sb, new Date().toISOString())
    const quiet = (await runInProcess(sb, { json: true })).json as { changes: { state: string } }
    expect(validateDefinition('changes', quiet.changes)).toEqual([])
    expect(quiet.changes.state).toBe('quiet')
    writeFileSync(`${sb.project}/.claude/settings.json`, JSON.stringify({ permissions: { allow: ['Bash(python3 *)', 'Bash(node *)'] } }))
    const changed = (await runInProcess(sb, { json: true })).json as { changes: { state: string; report: { headlines: Array<{ text: string }>; cellChanges: Array<{ text: string }> } } }
    expect(validateDefinition('changes', changed.changes)).toEqual([])
    expect(changed.changes.state).toBe('changes')
    expect([...changed.changes.report.headlines, ...changed.changes.report.cellChanges].map((x) => x.text).join('\n')).toContain('Bash(node *)')
  })
})

describe('served rows', () => {
  it('signed out or Free: no request, nothing paid printed, state off in --json', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const served = servedRows()
    const out = await runInProcess(sb, { rows: { ...served.deps, signedIn: () => false } })
    expect(served.asked()).toBe(0)
    expect(out.lines.join('\n')).not.toMatch(/\[Pro\]|paid rows/)
    const j = (await runInProcess(sb, { json: true, rows: { ...served.deps, signedIn: () => false } })).json as { paidRows: unknown }
    expect(j.paidRows).toEqual({ state: 'off' })
  })

  it('safe mode asks for nothing even when signed in', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    process.env['SHIPGUARD_SAFE_MODE'] = '1'
    const served = servedRows()
    await runInProcess(sb, { rows: served.deps })
    expect(served.asked()).toBe(0)
  })

  it('signed in: loads through the verifier, and --json has open rows (fix, doc), clear rows and the ignored count', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const served = servedRows()
    const j = (await runInProcess(sb, { json: true, rows: served.deps })).json as { paidRows: { state: string; open: Array<{ id: string; fix?: string; vendorDoc?: { url: string } }>; clear: Array<{ id: string }>; ignored: number } }
    expect(served.asked()).toBe(1)
    expect(j.paidRows.state).toBe('loaded')
    expect(j.paidRows.open.map((r) => r.id)).toEqual(['zz-run-any', 'zz-key-read'])
    expect(j.paidRows.open.find((r) => r.id === 'zz-run-any')).toMatchObject({ fix: expect.any(String), vendorDoc: { url: 'https://example.com/docs/permissions' } })
    expect(j.paidRows.clear.map((r) => r.id)).toEqual(['zz-codex-net'])
    expect(j.paidRows.ignored).toBe(0)
  })

  it('fails closed: a reply that does not verify gives no rows and one plain line', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    // The reply is genuinely signed, but for another request: the real verifier refuses it.
    const refused = await runInProcess(sb, { rows: proRows(servedRows(undefined, [], true).deps) })
    expect(refused.lines.join(' ').replace(/\s+/g, ' ')).toContain('Paid rows were not loaded (the reply could not be verified)')
    expect(refused.lines.join('\n')).not.toMatch(/Rulebook: loaded|zz-run-any|Made-up fix/)
    // Signed in: still a Pro report, with each Pro area saying the rulebook was not loaded (no upgrade line for a paying user).
    expect(refused.lines.join('\n')).not.toContain('With Pro: ')
    expect(refused.lines.join(' ').replace(/\s+/g, ' ')).toContain('Not checked: rulebook not loaded')
    const thrown = await runInProcess(sb, { json: true, rows: { signedIn: () => true, fetchRules: async () => { throw new ProFetchError('SERVER_ERROR', 'boom') } } })
    expect((thrown.json as { paidRows: unknown }).paidRows).toEqual({ state: 'not-loaded', reason: 'the service could not be reached' })
  })

  it.each([
    ['a bad signature', (r: Record<string, unknown>) => { const e = r['bundleEnvelope'] as { signature: string }; e.signature = `${e.signature.slice(0, -4)}AAAA` }],
    ['a wrong key id', (r: Record<string, unknown>) => { (r['bundleEnvelope'] as { kid: string }).kid = 'not-a-known-key' }],
    ['a stale freshness stamp', (r: Record<string, unknown>) => { (r['freshnessTok'] as { expiresAt: number }).expiresAt = Math.floor(Date.now() / 1000) - 60 }],
  ])('fails closed with %s: no rows, one plain line', async (_name, tamper) => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const out = await runInProcess(sb, { rows: proRows(servedRows(undefined, [], false, true, tamper).deps) })
    const text = out.lines.join(' ').replace(/\s+/g, ' ')
    expect(text).toContain('Paid rows were not loaded')
    expect(out.lines.join('\n')).not.toMatch(/Rulebook: loaded|zz-run-any|Made-up fix/)
    const j = (await runInProcess(sb, { json: true, rows: servedRows(undefined, [], false, true, tamper).deps })).json as { paidRows: { state: string } }
    expect(j.paidRows.state).toBe('not-loaded')
  })

  it('without the rows switch in the reply, no rows are used', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const j = (await runInProcess(sb, { json: true, rows: servedRows(undefined, [], false, false).deps })).json as { paidRows: unknown }
    expect(j.paidRows).toEqual({ state: 'not-loaded', reason: 'no rows are published right now' })
  })

  it('the JSON carries only what arrived', () => {
    expect(paidRowsJson({ state: 'loaded', open: [], clear: [], ignored: 0 })).toEqual({ state: 'loaded', open: [], clear: [], ignored: 0 })
    expect(paidRowsJson({ state: 'not-loaded', reason: 'x' })).toEqual({ state: 'not-loaded', reason: 'x' })
  })
})

describe('--json and repeatability', () => {
  it('stdout holds only JSON, with the new fields in a stable order', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const r = await runAgents(sb, ['--json'])
    expect(r.code).toBe(0)
    const body = JSON.parse(r.stdout) as Record<string, unknown>
    expect(Object.keys(body)).toEqual(['agentReach', 'homeFolder', 'agentSetup', 'doors', 'keyFiles', 'changes', 'paidRows', 'report', 'account', 'upgrade', 'usedVsGranted'])
    expect(validateDefinition('report', body['report'])).toEqual([])
    expect(validateDefinition('agentSetup', body['agentSetup'])).toEqual([])
    expect(validateDefinition('doors', body['doors'])).toEqual([])
    expect(validateDefinition('keyFiles', body['keyFiles'])).toEqual([])
    expect(validateDefinition('changes', body['changes'])).toEqual([])
    expect(body['paidRows']).toEqual({ state: 'off' })
  })

  it('three runs on the same machine print the same screen', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    await approveNow(sb, new Date().toISOString())
    const a = (await runAgents(sb, [])).stdout
    const b = (await runAgents(sb, [])).stdout
    const c = (await runAgents(sb, [])).stdout
    // The first run has no earlier run to compare; the next two are the same screen, with the movement line.
    expect(c).toBe(b)
    expect(b).toContain('Since your last run: 0 new, 0 fixed')
    expect(a).not.toContain('Since your last run')
  })

  it('exits 0 when the check completed, even with changes pending', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    await approveNow(sb, new Date().toISOString())
    writeFileSync(`${sb.project}/.claude/settings.json`, JSON.stringify({ permissions: { allow: ['Bash(node *)'] } }))
    expect((await runAgents(sb, [])).code).toBe(0)
  })
})
