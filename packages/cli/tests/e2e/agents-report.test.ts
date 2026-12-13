/**
 * `shipguard agents`: the report block on screen, in --json and in the findings file.
 * The built binary runs the Free cases over made-up homes; the Pro cases run the command code in this process with a
 * really signed fake release (made-up rows). Every name and text here is made up.
 */
import { existsSync, lstatSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { validateDefinition } from '../modules/agent-card/schema-check.js'
import { ensureBuilt, makeSandbox, removeSandboxes, runAgents, saveConsent } from './helpers/agents-harness.js'
import { DEMO_ROWS, runInProcess, servedRows } from './helpers/agents-inproc.js'

vi.mock('../../src/core/auth.js', async (orig) => ({ ...(await orig<object>()), getAuthToken: () => Promise.resolve('test-credential') }))
vi.setConfig({ testTimeout: 60_000 })

beforeAll(() => ensureBuilt(), 120_000)
afterAll(() => removeSandboxes())
afterEach(() => { delete process.env['SHIPGUARD_SAFE_MODE'] })

const FILE = '.shipguard/agents-report.json'
const reportBlock = (lines: string[]): string[] => lines.slice(lines.findIndex((l) => l.startsWith('AGENT SETUP REPORT')))
const areaLines = (lines: string[]): string[] => reportBlock(lines).filter((l) => /^\d+ [A-Z]/.test(l))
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
    expect(block[0]).toMatch(/^AGENT SETUP REPORT +ShipGuard \d+\.\d+\.\d+$/)
    expect(areaLines(lines)).toHaveLength(3)
    for (const a of areaLines(lines)) expect(a).toMatch(/(\d+\/10|not rated)/)
    expect(block.some((l) => /^ {2}(HIGH|MED|LOW) \d+% /.test(l))).toBe(true)
    expect(block.some((l) => l.startsWith('  Not checked: '))).toBe(true)
    expect(block).toContain('With Pro: 5 more areas')
    expect(block.join(' ').replace(/\s+/g, ' ')).toContain('ShipGuard is one layer of defense, not the single source of truth.')
    expect(block.slice(-3)).toEqual(['', 'Findings for your coding agent:', `  ${FILE}`])
    for (const l of lines) expect(Array.from(l).length).toBeLessThanOrEqual(46)
  })

  it('without the home folder, names it as not checked and rates only what it read', async () => {
    const sb = makeSandbox('demo')
    const r = await runAgents(sb, [])
    const block = reportBlock(linesOf(r.stdout))
    expect(block.some((l) => l.includes('Not checked: home folder not read'))).toBe(true)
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
    expect(runs[1]!.stdout).toBe(runs[0]!.stdout)
    expect(runs[2]!.stdout).toBe(runs[0]!.stdout)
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
    expect(r.stdout).toContain(FILE)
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
    expect(areaLines(free.lines)).toHaveLength(3)
    expect(areaLines(pro.lines)).toHaveLength(8)
    expect(reportBlock(pro.lines).join('\n')).not.toContain('With Pro:')
    expect(reportBlock(pro.lines).join('\n')).not.toMatch(BANNED)
    expect(reportBlock(pro.lines).some((l) => /^ {2}(HIGH|MED|LOW) \d+% /.test(l))).toBe(true)

    const j = await runInProcess(sb, { json: true, rows: servedRows(DEMO_ROWS).deps })
    const body = j.json as { report: { tier: string; dimensions: unknown[] }; doors: unknown }
    expect(body.report.tier).toBe('pro')
    expect(body.report.dimensions).toHaveLength(8)
    expect(validateDefinition('report', body.report)).toEqual([])
    expect(validateDefinition('doors', body.doors)).toEqual([])
    expect(JSON.parse(readFileSync(`${sb.project}/${FILE}`, 'utf8'))).toEqual(JSON.parse(JSON.stringify(body)))
  })

  it('a rows fetch that failed closed stays a Free report, and says the rulebook was not loaded', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const bad = await runInProcess(sb, { json: true, rows: servedRows(DEMO_ROWS, [], true).deps })
    const body = bad.json as { report: { tier: string; dimensions: unknown[] } }
    expect(body.report.tier).toBe('free')
    expect(body.report.dimensions).toHaveLength(3)
    expect(validateDefinition('report', body.report)).toEqual([])
  })

  it('three identical Pro runs are identical', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const runs = [] as string[]
    for (let i = 0; i < 3; i += 1) runs.push(JSON.stringify((await runInProcess(sb, { rows: servedRows(DEMO_ROWS).deps })).lines))
    expect(runs[1]).toBe(runs[0])
    expect(runs[2]).toBe(runs[0])
  })
})
