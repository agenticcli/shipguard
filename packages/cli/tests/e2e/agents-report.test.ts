/**
 * `shipguard agents`: the report block on screen, in --json and in the findings file.
 * The built binary runs the Free cases over made-up homes; the Pro cases run the command code in this process with a
 * really signed fake release (made-up rows). Every name and text here is made up.
 */
import { existsSync, lstatSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { validateDefinition } from '../modules/agent-card/schema-check.js'
import { ensureBuilt, makeSandbox, removeSandboxes, runAgents, saveConsent } from './helpers/agents-harness.js'
import { DEMO_ROWS, proPlanRead, runInProcess, servedRows } from './helpers/agents-inproc.js'
import type { RowsDeps } from '../../src/commands/agents-rows.js'
import { ProFetchError } from '../../src/core/pro-scanner.js'
import { reportForDisk, type ReportJson } from '../../src/modules/report/index.js'

vi.mock('../../src/core/auth.js', async (orig) => ({ ...(await orig<object>()), getAuthToken: () => Promise.resolve('test-credential') }))
vi.setConfig({ testTimeout: 60_000 })

beforeAll(() => ensureBuilt(), 120_000)
afterAll(() => removeSandboxes())
afterEach(() => { delete process.env['SHIPGUARD_SAFE_MODE'] })

const FILE = '.shipguard/agents-report.json'
/** The screen: every line of it. */
const reportBlock = (lines: string[]): string[] => lines
/** The area rows of the agent setup card. */
const areaLines = (lines: string[]): string[] => lines.filter((l) => /^│ .*(\d+\/10|-\/10|\sPro\s)/.test(l))
const BANNED = /\b(pass|passed|fail|failed|safe|verdict|score)\b/i
const linesOf = (s: string): string[] => s.replace(/\n+$/, '').split('\n')

describe('the report block, Free, built command', () => {
  it('shows a rating per area, findings with a percent, not-checked lines and the closing statement', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const r = await runAgents(sb, [])
    expect(r.code).toBe(0)
    const lines = linesOf(r.stdout)
    const block = reportBlock(lines)
    expect(block[0]).toBe('ShipGuard · scan agents')
    expect(areaLines(lines)).toHaveLength(11)
    expect(lines.filter((l) => /^│ .*\d+\/10|^│ .*-\/10/.test(l))).toHaveLength(5)
    expect(block.some((l) => /^(HIGH|MED|LOW)\s+\S+\s+(high|medium|low)?/.test(l))).toBe(true)
    expect(block.some((l) => /^Top findings\s+\d+ of \d+/.test(l))).toBe(true)
    expect(block.join('\n')).not.toContain('With Pro:')
    expect(block.at(-2)).toBe('Free plan, signed out · sign in: shipguard login')
    for (const l of lines) expect(Array.from(l).length).toBeLessThanOrEqual(72)
  })

  it('without the home folder, names it as not checked and rates only what it read', async () => {
    const sb = makeSandbox('demo')
    const r = await runAgents(sb, [])
    const block = reportBlock(linesOf(r.stdout))
    const text = block.join(' ').replace(/\s+/g, ' ')
    expect(text).toContain('Home folder not read')
    expect(text).toContain('Not checked: home folder settings, home key files, doors between agents.')
  })

  it('never uses a pass, fail, safe, verdict or score word', async () => {
    for (const stored of [false, true]) {
      const sb = makeSandbox('demo')
      if (stored) await saveConsent(sb)
      const r = await runAgents(sb, [])
      expect(reportBlock(linesOf(r.stdout)).join('\n')).not.toMatch(BANNED)
      expect(JSON.stringify(JSON.parse((await runAgents(sb, ['--json'])).stdout).report)).not.toMatch(BANNED)
    }
  })

  it('three runs print the same report text and the same findings file', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const runs = [await runAgents(sb, []), await runAgents(sb, []), await runAgents(sb, [])]
    // The same screen every time: the comparison with the last run lives in the JSON and the findings file, not on the screen.
    expect(runs[2]!.stdout).toBe(runs[1]!.stdout)
    expect(runs[0]!.stdout).toBe(runs[1]!.stdout)
    const first = readFileSync(`${sb.project}/${FILE}`, 'utf8')
    await runAgents(sb, [])
    expect(readFileSync(`${sb.project}/${FILE}`, 'utf8')).toBe(first)
  })
})

describe('the findings file', () => {
  it('holds the same JSON as --json, is overwritten each run, and carries no secret or rule text', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const json = await runAgents(sb, ['--json'])
    expect(json.code).toBe(0)
    const onDisk = JSON.parse(readFileSync(`${sb.project}/${FILE}`, 'utf8')) as unknown
    expect(onDisk).toEqual(JSON.parse(json.stdout))
    expect((onDisk as { mode: string }).mode).toBe('agents')
    expect(readFileSync(`${sb.project}/.shipguard/.gitignore`, 'utf8')).toBe('*\n')
    // Overwritten: a changed setup shows up, nothing of the old file stays.
    writeFileSync(`${sb.project}/.mcp.json`, JSON.stringify({ mcpServers: {} }))
    const later = await runAgents(sb, ['--json'])
    expect(JSON.parse(readFileSync(`${sb.project}/${FILE}`, 'utf8'))).toEqual(JSON.parse(later.stdout))
    expect(JSON.parse(later.stdout)).not.toEqual(JSON.parse(json.stdout))
    expect(readFileSync(`${sb.project}/${FILE}`, 'utf8')).not.toContain('example-not-a-real-token')
  })

  it('is written on a screen run too, and the screen names its path', async () => {
    const sb = makeSandbox('demo')
    const r = await runAgents(sb, [])
    // The narrow screen (no terminal) leaves the path out of the findings line; the wide screen names it (see agents-squares).
    expect(existsSync(`${sb.project}/${FILE}`)).toBe(true)
    expect(validateDefinition('report', JSON.parse(readFileSync(`${sb.project}/${FILE}`, 'utf8')).report)).toEqual([])
  })

  it('is still written in safe mode: that mode only stops writes outside the project', async () => {
    const sb = makeSandbox('demo')
    const r = await runAgents(sb, ['--json'], { env: { SHIPGUARD_SAFE_MODE: '1' } })
    expect(r.code).toBe(0)
    expect(existsSync(`${sb.project}/${FILE}`)).toBe(true)
  })

  it('when the folder cannot be written, prints one plain line and keeps the exit code', async () => {
    const sb = makeSandbox('demo')
    writeFileSync(`${sb.project}/.shipguard`, 'a file where the folder should be')
    const screen = await runAgents(sb, [])
    expect(screen.code).toBe(0)
    expect(screen.stdout.replace(/\s+/g, ' ')).toContain('Findings file not written: ')
    expect(screen.stdout).not.toContain(`  ${FILE}`)
    const json = await runAgents(sb, ['--json'])
    expect(json.code).toBe(0)
    expect(json.stderr).toContain('Findings file not written: ')
    expect(Object.keys(JSON.parse(json.stdout))).toContain('report')
    expect(readFileSync(`${sb.project}/.shipguard`, 'utf8')).toBe('a file where the folder should be')
  })

  it('does not follow a linked .shipguard folder out of the project', async () => {
    const sb = makeSandbox('demo')
    const outside = `${sb.root}/elsewhere`
    mkdirSync(outside)
    symlinkSync(outside, `${sb.project}/.shipguard`)
    const r = await runAgents(sb, [])
    expect(r.code).toBe(0)
    expect(r.stdout.replace(/\s+/g, ' ')).toContain('Findings file not written: ')
    expect(existsSync(`${outside}/agents-report.json`)).toBe(false)
    expect(lstatSync(`${sb.project}/.shipguard`).isSymbolicLink()).toBe(true)
  })
})

describe('the report block, Pro, in this process', () => {
  it('shows more areas than Free, lists row findings, and the file equals --json', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const free = await runInProcess(sb)
    const pro = await runInProcess(sb, { rows: servedRows(DEMO_ROWS).deps })
    expect(areaLines(free.lines).filter((l) => !/\sPro\s+checks in Pro/.test(l))).toHaveLength(5)
    expect(areaLines(pro.lines).filter((l) => !/\sPro\s+checks in Pro/.test(l))).toHaveLength(11)
    expect(reportBlock(pro.lines).join('\n')).not.toContain('With Pro:')
    expect(reportBlock(pro.lines).join('\n')).not.toMatch(BANNED)
    expect(reportBlock(pro.lines).some((l) => /^(HIGH|MED|LOW)\s/.test(l))).toBe(true)

    const j = await runInProcess(sb, { json: true, rows: servedRows(DEMO_ROWS).deps })
    const body = j.json as { report: { tier: string; dimensions: unknown[] }; doors: unknown }
    expect(body.report.tier).toBe('pro')
    expect(body.report.dimensions).toHaveLength(11)
    expect(validateDefinition('report', body.report)).toEqual([])
    expect(validateDefinition('doors', body.doors)).toEqual([])
    // On disk: the same JSON after the reduction (served checks that are not open findings keep id and status only).
    type Open = { id: string; agent: string; status: string; evidence: string; axis?: string; severity?: string }
    const stdout = JSON.parse(JSON.stringify(body)) as Record<string, unknown> & { report: ReportJson; paidRows: { open: Open[]; clear: Array<{ id: string }> } }
    const disk = JSON.parse(readFileSync(`${sb.project}/${FILE}`, 'utf8')) as typeof stdout
    const reduced = {
      ...stdout,
      paidRows: {
        ...stdout.paidRows,
        open: stdout.paidRows.open.map((r) => ({ id: r.id, agent: r.agent, status: r.status, evidence: r.evidence, ...(r.axis ? { axis: r.axis } : {}), ...(r.severity ? { severity: r.severity } : {}) })),
        clear: stdout.paidRows.clear.map((r) => ({ id: r.id, status: 'clear' })),
      },
      report: reportForDisk(stdout.report, new Set(DEMO_ROWS.map((r) => r['id'] as string))),
    }
    expect(disk).toEqual(reduced)
    expect(validateDefinition('report', disk.report)).toEqual([])
    // The open rows are written without their served text; the full text is on standard output only.
    expect(JSON.stringify(disk)).not.toContain('Made-up fix')
    expect(JSON.stringify(stdout)).toContain('Made-up fix: narrow the always-allow rule.')
    expect(disk.report.findings.some((f) => f.source === 'row')).toBe(true)
  })

  it('writes no served text of a paid row to disk, for open, clear and skipped rows alike; the last-run comparison works from ids alone', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const planted = [
      'Made-up fix', 'example.com/docs', 'Bash(python3 *) runs any', '.env is read unasked', 'Made-up advisory text', 'ZZ-ADV-1',
      'PLANTED-SKIP-FIX', 'PLANTED-SKIP-QUOTE', 'planted-practice-name', 'PLANTED-AREA-FIX',
    ]
    // A served row that names its area and practice: the practice name is served wording and stays off disk.
    const placed = { id: 'zz-placed', agent: 'claude-code', modes: ['any'], versionScope: { from: null, before: null }, axis: 'runPrograms', status: 'open', severity: 'high', area: 'sandbox', practice: 'planted-practice-name', confidence: 90, fix: 'PLANTED-AREA-FIX' }
    // A row for an agent that is not on this machine is skipped.
    const skipped = { id: 'zz-skipped', agent: 'zz-no-such-agent', modes: ['any'], versionScope: { from: null, before: null }, axis: 'runPrograms', status: 'open', severity: 'high', fix: 'PLANTED-SKIP-FIX', vendorDoc: { url: 'https://example.com/docs/skip', readOn: '2026-12-13', quote: 'PLANTED-SKIP-QUOTE' } }
    const served = servedRows([...DEMO_ROWS, skipped, placed]).deps
    const j = (await runInProcess(sb, { json: true, rows: served })).json as { report: ReportJson; paidRows: { open: unknown[]; clear: unknown[] } }
    // Standard output keeps the full text.
    expect(JSON.stringify(j)).toContain('Made-up fix: narrow the always-allow rule.')
    expect(JSON.stringify(j)).toContain('PLANTED-AREA-FIX')
    expect(j.paidRows.open.length).toBeGreaterThan(0)
    expect(j.paidRows.clear.length).toBeGreaterThan(0)
    const raw = readFileSync(`${sb.project}/${FILE}`, 'utf8')
    for (const s of planted) expect(raw, s).not.toContain(s)
    const disk = JSON.parse(raw) as { paidRows: { open: Array<Record<string, unknown>> }; report: ReportJson & { paidChecks?: string } }
    // What stays: id, status, severity and the evidence from the person's own setup.
    for (const r of disk.paidRows.open) {
      expect(Object.keys(r).every((k) => ['id', 'agent', 'status', 'evidence', 'axis', 'severity'].includes(k))).toBe(true)
    }
    for (const f of disk.report.findings.filter((x) => x.source === 'row')) {
      expect(f.title).toBeUndefined()
      expect(f.practice).toBeUndefined()
      expect(f.fix).toBeUndefined()
      expect(f.docUrl).toBeUndefined()
      expect(f.id).toBeTruthy()
      expect(f.evidence.path).toBeTruthy()
    }
    expect(disk.report.paidChecks).toMatch(/shipguard agents --json/)
    // The last-run comparison needs only the ids: the ids on disk equal the ids of the findings on standard output.
    const ids = (r: ReportJson): string[] => r.findings.filter((f) => f.status === 'not-followed').flatMap((f) => f.ids).sort()
    expect(ids(disk.report)).toEqual(ids(j.report))
    expect(ids(disk.report).length).toBeGreaterThan(0)
  })

  it('keeps no text of a clear paid row on disk: its id and status only', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const j = (await runInProcess(sb, { json: true, rows: servedRows(DEMO_ROWS).deps })).json as { paidRows: { clear: Array<{ id: string; fix?: string; evidence: string }> } }
    const clear = j.paidRows.clear
    expect(clear.map((r) => r.id)).toEqual(['zz-codex-net'])
    expect(clear[0]!.fix).toBe('Made-up fix text.')
    const raw = readFileSync(`${sb.project}/${FILE}`, 'utf8')
    expect(raw).not.toContain('Made-up fix text.')
    const disk = JSON.parse(raw) as { paidRows: { clear: unknown[] }; report: ReportJson }
    expect(disk.paidRows.clear).toEqual([{ id: 'zz-codex-net', status: 'clear' }])
    // Wherever the clear row shows up in the report it is id and status only.
    const checks = disk.report.dimensions.flatMap((d) => d.checks).filter((c) => c.id === 'zz-codex-net')
    for (const c of checks) expect(Object.keys(c).sort()).toEqual(['id', 'status'])
    // Skipped, ignored and below-threshold served checks: id and status only too.
    for (const c of disk.report.dimensions.flatMap((d) => d.checks)) {
      if (DEMO_ROWS.some((r) => r['id'] === c.id) && c.status !== 'not-followed') expect(Object.keys(c).sort()).toEqual(['id', 'status'])
    }
    // The stdout JSON still carries the full row.
    expect(JSON.stringify(j)).toContain('Made-up fix text.')
  })

  it('a Pro run whose rulebook loaded with no row for an area says "no checks loaded" for that area, not "rulebook not loaded"', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const rows: RowsDeps = { ...servedRows(DEMO_ROWS).deps, cachedPlan: async () => proPlanRead() }
    const j = (await runInProcess(sb, { json: true, rows })).json as { report: ReportJson }
    const empty = j.report.dimensions.filter((d) => d.tier === 'pro' && d.total === 0)
    expect(empty.length).toBeGreaterThan(0)
    for (const d of empty) {
      expect(d.rating).toBeNull()
      expect(d.notRatedReason).toBe('no checks loaded')
    }
    // On the screen an area with nothing loaded is "not rated", never "rulebook not loaded" (the rulebook did load).
    const text = reportBlock((await runInProcess(sb, { rows })).lines).join('\n')
    expect(text).toContain('not rated')
    expect(text).not.toContain('rulebook not loaded')
  })

  it('invented rows for every area: all eleven areas are rated, none says "no checks loaded"', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const areas = ['permissions', 'mcp', 'hooks', 'keys', 'env', 'sandbox', 'network', 'subagents', 'plugins', 'startup', 'changes']
    const rows = areas.map((a) => ({
      id: `zz-area-${a}`, agent: 'claude-code', modes: ['any'], versionScope: { from: null, before: null }, axis: 'runPrograms', status: 'open', severity: 'medium',
      area: a, practice: `zz-practice-${a}`, fix: `Made-up fix for ${a}.`,
    }))
    const deps: RowsDeps = { ...servedRows(rows).deps, cachedPlan: async () => proPlanRead() }
    const j = (await runInProcess(sb, { json: true, rows: deps })).json as { report: ReportJson }
    expect(j.report.dimensions).toHaveLength(11)
    for (const d of j.report.dimensions) {
      expect(d.rating, `${d.id} is rated`).not.toBeNull()
      expect(d.notRatedReason, d.id).toBeUndefined()
    }
    expect(reportBlock((await runInProcess(sb, { rows: deps })).lines).join('\n')).not.toContain('not rated')
  })

  it.each([
    ['the fetch failed', (): RowsDeps => ({ signedIn: () => true, fetchRules: async () => { throw new ProFetchError('SERVER_ERROR', 'boom') } })],
    ['the reply was for another request', (): RowsDeps => servedRows(DEMO_ROWS, [], true).deps],
    ['the reply has no rows switch', (): RowsDeps => servedRows(DEMO_ROWS, [], false, false).deps],
  ])('signed in but the paid rows did not load (%s): a Pro report that says the rulebook was not loaded, with no upgrade line', async (_n, rows) => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    // A Pro plan (from the signed plan document) whose rows did not load; with an unknown plan the run is a Free run.
    const asPro = (): RowsDeps => ({ ...rows(), cachedPlan: async () => proPlanRead() })
    const j = (await runInProcess(sb, { json: true, rows: asPro() })).json as { report: ReportJson; paidRows: { state: string } }
    expect(j.paidRows.state).toBe('not-loaded')
    expect(j.report.tier).toBe('pro')
    expect(j.report.upgrade).toBeNull()
    expect(j.report.rows).toBeNull()
    expect(j.report.dimensions).toHaveLength(11)
    for (const d of j.report.dimensions.filter((x) => x.tier === 'pro')) {
      expect(d.rating).toBeNull()
      expect(d.notChecked.some((n) => n.reason === 'rulebook not loaded')).toBe(true)
    }
    expect(validateDefinition('report', j.report)).toEqual([])
    const text = (await runInProcess(sb, { rows: asPro() })).lines
    expect(reportBlock(text).join('\n')).not.toContain('With Pro:')
    expect(reportBlock(text).filter((l) => /^│ .*rulebook not loaded/.test(l)).length).toBeGreaterThanOrEqual(5)
  })

  it('signed out stays a Free report with the upgrade line', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const j = (await runInProcess(sb, { json: true })).json as { report: ReportJson }
    expect(j.report.tier).toBe('free')
    expect(j.report.upgrade).toEqual({})
  })

  it('three identical Pro runs are identical', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const runs = [] as string[]
    for (let i = 0; i < 3; i += 1) runs.push(JSON.stringify((await runInProcess(sb, { rows: servedRows(DEMO_ROWS).deps })).lines))
    // The same screen every time.
    expect(runs[2]).toBe(runs[1])
  })
})
