/**
 * `shipguard agents --week`: the weekly look-back over the agent's own session files. Planted sessions in a made-up home folder.
 * Counts and names only; own consent; no weekly line without weekly data; "partial week" at a cap; every file the look-back reads is
 * in `--what-it-reads`. Every name here is made up.
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runAgents } from '../../src/commands/agents.js'
import { mappedServers } from '../../src/commands/agents-week.js'
import { fsReader, type SessionReader } from '../../src/modules/session-history/index.js'
import { allReadLines } from '../../src/modules/agent-card/read-paths.js'
import { at, call, result, writeSession } from '../modules/session-history/helpers.js'
import type { RowsDeps } from '../../src/commands/agents-rows.js'
import { makeSandbox, removeSandboxes, type Sandbox } from './helpers/agents-harness.js'
import { DEMO_ROWS, servedRows } from './helpers/agents-inproc.js'

// The Pro runs use a really signed fake release (see helpers/agents-inproc.ts), which needs the sign-in token mocked.
vi.mock('../../src/core/auth.js', async (orig) => ({ ...(await orig<object>()), getAuthToken: () => Promise.resolve('test-credential') }))
vi.setConfig({ testTimeout: 60_000 })

afterAll(() => removeSandboxes())

const NOW = new Date('2026-12-14T12:00:00.000Z')
const THIS_WEEK_MTIME = Date.parse('2026-12-13T00:00:00.000Z')
const LAST_WEEK_MTIME = Date.parse('2026-12-05T00:00:00.000Z')
const CANARY = 'CANARY-TEXT-ZZ-4417'
const FAKE_KEY = ['sk', 'fixture', 'A1b2C3d4E5f6G7h8I9j0K1l2'].join('-')
const SESSIONS = (sb: Sandbox): string => join(sb.home, '.claude/projects/-demo-slug')
const sessionFile = (sb: Sandbox, id: string): string => join(SESSIONS(sb), `${id}.jsonl`)

/** One planted week: tool calls, a connector call, a plugin server call, a permission refusal and a hook refusal. Text lines carry a canary. */
function plantThisWeek(sb: Sandbox): void {
  writeSession(sessionFile(sb, 'aaaa1111'), [
    { type: 'user', timestamp: at(12), message: { role: 'user', content: `please read ${CANARY} and ${FAKE_KEY}` } },
    call(at(12, '10:00:01'), 't1', 'Bash', { command: `echo ${CANARY}` }),
    call(at(12, '10:00:02'), 't2', 'Bash'),
    call(at(12, '10:00:03'), 't3', 'mcp__claude_ai_Gmail__search'),
    call(at(12, '10:00:04'), 't4', 'mcp__plugin_demo_srv__run'),
    call(at(12, '10:00:05'), 't5', 'Edit'),
    result(at(12, '10:00:06'), 't5', "The user doesn't want to proceed with this tool use. The tool use was rejected.", true),
    result(at(12, '10:00:07'), 't2', 'PreToolUse:Bash hook error: [bash /x/guard.sh]: blocked', true),
  ], THIS_WEEK_MTIME)
}
function plantLastWeek(sb: Sandbox): void {
  writeSession(sessionFile(sb, 'bbbb2222'), [call('2026-12-03T10:00:00.000Z', 'u1', 'Bash')], LAST_WEEK_MTIME)
}

/** Free (signed out) by default; `rows: servedRows(DEMO_ROWS).deps` makes it a Pro run. */
const run = (sb: Sandbox, o: { json?: boolean } = {}, week: Record<string, unknown> = {}, rows: RowsDeps = { signedIn: () => false }) =>
  runAgents({ week: true, ...o }, {
    projectDir: sb.project, homeDir: sb.home, lockDir: sb.configDir, now: () => NOW, consent: async () => false, rows,
    screen: { isTTY: false }, week: { consent: async () => true, consentDir: sb.configDir, ...week },
  })
const runPro = (sb: Sandbox, o: { json?: boolean } = {}, week: Record<string, unknown> = {}) => run(sb, o, week, servedRows(DEMO_ROWS).deps)
type Look = { status: string; coverage?: { partial: boolean; why: string | null; filesRead: number }; thisWeek?: { totals: Record<string, number>; serversCalled: Array<{ name: string }> }; comparison?: unknown; message?: string; reason?: string; codex?: { status: string }; details?: unknown; lastWeek?: unknown }
/** The screen wraps long lines: compare on one line of text. */
const flat = (lines: string[]): string => lines.join(' ').replace(/\s+/g, ' ')
const lookOf =(json: unknown): Look => (json as { lookBack: Look }).lookBack

describe('agents --week, Free: one count line, no names', () => {
  it('--json carries the counts and how to get the details, and no name of a tool, server, hook or sub-agent', async () => {
    const sb = makeSandbox('demo')
    plantThisWeek(sb)
    plantLastWeek(sb)
    const j = await run(sb, { json: true })
    const look = lookOf(j.json)
    expect(look.status).toBe('read')
    expect(look.thisWeek?.totals).toMatchObject({ sessions: 1, toolCalls: 5, permissionRefusals: 1, hookDenials: 1 })
    expect(Object.keys(look.thisWeek ?? {})).toEqual(['totals'])
    expect(look.lastWeek).toBeNull()
    expect(look.comparison).toBeNull()
    expect(look.details).toEqual({ included: false, how: 'shipguard upgrade' })
    expect(look.coverage).toMatchObject({ partial: false })
    const text = JSON.stringify(j.json)
    for (const name of ['Gmail', 'plugin_demo', 'Bash', 'Edit', 'guard.sh', 'serversCalled', 'toolsCalled', 'NeverCalled', 'NeverUsed', 'NeverRefused', 'hookDenials":[']) expect(text).not.toContain(name)
  })

  it('the screen has one count line and says how to get the details; no names and no week-on-week comparison', async () => {
    const sb = makeSandbox('demo')
    plantThisWeek(sb)
    plantLastWeek(sb)
    const text = flat((await run(sb)).lines)
    expect(text).toContain('Last 7 days: 1 session, 5 tool calls, 1 permission refusal, 1 hook refusal.')
    expect(text).toContain('shipguard upgrade')
    expect(text).not.toMatch(/on the week before/)
    expect(text).not.toMatch(/Gmail|plugin_demo|guard\.sh/)
    expect(text).not.toMatch(/[–—]/)
  })

  it('the findings file on disk has the same counts and no names', async () => {
    const sb = makeSandbox('demo')
    plantThisWeek(sb)
    await run(sb, { json: true })
    const file = readFileSync(join(sb.project, '.shipguard/agents-report.json'), 'utf8')
    expect(file).toContain('"details"')
    for (const name of ['Gmail', 'plugin_demo', 'serversCalled', 'toolsCalled']) expect(file).not.toContain(name)
  })

  it('the free run does not read last week at all', async () => {
    const sb = makeSandbox('demo')
    plantThisWeek(sb)
    plantLastWeek(sb)
    const opened: string[] = []
    const counting: SessionReader = { ...fsReader, lines: (f, c) => { opened.push(f); return fsReader.lines(f, c) } }
    await run(sb, { json: true }, { reader: counting })
    expect(opened.some((f) => f.includes('bbbb2222'))).toBe(false)
  })
})

describe('agents --week, Pro: the whole look-back', () => {
  it('planted week: counts, refusals, connector and plugin names, comparison, one weekly line', async () => {
    const sb = makeSandbox('demo')
    plantThisWeek(sb)
    plantLastWeek(sb)
    const j = await runPro(sb, { json: true })
    const look = lookOf(j.json)
    expect(look.details).toBeUndefined()
    expect(look.status).toBe('read')
    expect(look.thisWeek?.totals).toMatchObject({ sessions: 1, toolCalls: 5, permissionRefusals: 1, hookDenials: 1 })
    expect(look.thisWeek?.serversCalled.map((s) => s.name).sort()).toEqual(['claude_ai_Gmail', 'plugin_demo_srv'])
    expect(look.comparison).not.toBeNull()
    expect(look.codex?.status).toBe('not-read-yet')
    const text = flat((await runPro(sb)).lines)
    expect(text).toContain('Codex session history: not checked (the Codex session reader is not built yet')
    expect(text).toContain('Last 7 days: 1 session, 5 tool calls, 1 permission refusal, 1 hook refusal; tool calls up on the week before.')
    expect(text).toContain('Counts and names only.')
    expect(text).not.toMatch(/[–—]/)
  })

  it('says nothing about unused allow rules or sub-agents that never ran: no list was read to compare against', async () => {
    const sb = makeSandbox('demo')
    plantThisWeek(sb)
    plantLastWeek(sb)
    const look = lookOf((await runPro(sb, { json: true })).json) as unknown as { thisWeek: Record<string, unknown>; lastWeek: Record<string, unknown>; comparison: { scalars: Array<{ measure: string }>; keyed: Array<{ measure: string }> } }
    for (const w of [look.thisWeek, look.lastWeek]) {
      expect(Object.keys(w)).not.toContain('allowedToolsNeverUsed')
      expect(Object.keys(w)).not.toContain('subagentsConfiguredNeverRun')
    }
    const measures = [...look.comparison.scalars, ...look.comparison.keyed].map((m) => m.measure)
    expect(measures).not.toContain('allowedToolsNeverUsed')
    expect(measures).not.toContain('subagentsConfiguredNeverRun')
  })

  it('the findings file on disk holds the look-back counts only: no server, tool, hook or sub-agent name', async () => {
    const sb = makeSandbox('demo')
    plantThisWeek(sb)
    plantLastWeek(sb)
    const j = await runPro(sb, { json: true })
    // The printed look-back still has the names (they are shown, not stored).
    expect(lookOf(j.json).thisWeek?.serversCalled.length).toBeGreaterThan(0)
    const file = readFileSync(join(sb.project, '.shipguard/agents-report.json'), 'utf8')
    for (const name of ['Gmail', 'plugin_demo', 'srv', 'Bash', 'Edit', 'guard.sh', 'serversCalled', 'toolsCalled', 'NeverCalled', 'NeverRefused', 'hookDenials":[', 'subagentTypesRun', 'perDay', 'keyed']) expect(file).not.toContain(name)
    const disk = (JSON.parse(file) as { lookBack: Look & { lastWeek?: { totals: Record<string, number> } } }).lookBack
    expect(disk.status).toBe('read')
    expect(disk.coverage).toMatchObject({ partial: false })
    expect(disk.thisWeek?.totals).toMatchObject({ sessions: 1, toolCalls: 5, permissionRefusals: 1, hookDenials: 1 })
    expect(Object.keys(disk.thisWeek ?? {})).toEqual(['totals'])
    expect(disk.comparison).toBeUndefined()
  })

  it('privacy canary: no session text, key shape or home path reaches the output or the findings file', async () => {
    const sb = makeSandbox('demo')
    plantThisWeek(sb)
    const j = await run(sb, { json: true })
    const printed = JSON.stringify(j.json) + (await run(sb)).lines.join('\n')
    const file = readFileSync(join(sb.project, '.shipguard/agents-report.json'), 'utf8')
    for (const text of [printed, file]) {
      expect(text).not.toContain(CANARY)
      expect(text).not.toContain(FAKE_KEY)
      expect(text).not.toContain('aaaa1111')
      expect(text).not.toContain(sb.home)
    }
    expect(readdirSync(join(sb.project, '.shipguard')).sort()).toEqual(['.gitignore', 'agents-report.json'])
  })

  it('no weekly data: no weekly line and a plain no-data status', async () => {
    const sb = makeSandbox('demo')
    const j = await run(sb, { json: true })
    expect(lookOf(j.json).status).toBe('no-data')
    expect((await run(sb)).lines.join('\n')).not.toContain('Last 7 days')
  })

  it('no Claude Code sessions: the screen still says Codex session history is not checked, once', async () => {
    const sb = makeSandbox('demo')
    const text = flat((await run(sb)).lines)
    expect(text).not.toContain('Last 7 days')
    expect(text.split('Codex session history: not checked').length - 1).toBe(1)
  })

  it('a session read that fails says not-read in the JSON, never a word the report avoids', async () => {
    const sb = makeSandbox('demo')
    const broken = { kind: () => Promise.reject(new Error('made-up read problem')), list: () => Promise.reject(new Error('made-up read problem')) } as unknown as SessionReader
    const j = await run(sb, { json: true }, { reader: broken })
    expect(lookOf(j.json).status).toBe('not-read')
    expect(JSON.stringify(lookOf(j.json))).not.toMatch(/failed/i)
  })

  it('a refused question: nothing is opened, one plain line, JSON says why', async () => {
    const sb = makeSandbox('demo')
    plantThisWeek(sb)
    let opened = 0
    const counting: SessionReader = { ...fsReader, lines: (f, c) => { opened++; return fsReader.lines(f, c) } }
    const out = await run(sb, {}, { consent: async () => false, reader: counting })
    expect(opened).toBe(0)
    expect(out.lines.join('\n')).toContain('Look-back not read')
    expect(lookOf((await run(sb, { json: true }, { consent: async () => false })).json).status).toBe('no-consent')
  })

  it('--json never asks: with no stored yes the look-back is not read and says why', async () => {
    const sb = makeSandbox('demo')
    plantThisWeek(sb)
    const out = await runAgents({ week: true, json: true }, { projectDir: sb.project, homeDir: sb.home, lockDir: sb.configDir, now: () => NOW, consent: async () => false, rows: { signedIn: () => false }, screen: { isTTY: false }, week: { consentDir: sb.configDir } })
    const look = lookOf(out.json)
    expect(look.status).toBe('no-consent')
    expect(['not-a-terminal', 'agent-mode']).toContain(look.reason)
  })

  it('without --week nothing is read and the JSON has no lookBack', async () => {
    const sb = makeSandbox('demo')
    plantThisWeek(sb)
    let opened = 0
    const counting: SessionReader = { ...fsReader, lines: (f, c) => { opened++; return fsReader.lines(f, c) } }
    const out = await runAgents({ json: true }, { projectDir: sb.project, homeDir: sb.home, lockDir: sb.configDir, now: () => NOW, consent: async () => false, rows: { signedIn: () => false }, screen: { isTTY: false }, week: { reader: counting, consent: async () => true } })
    expect(opened).toBe(0)
    expect('lookBack' in (out.json as object)).toBe(false)
  })

  it('the file cap stops the read and the line says partial week', async () => {
    const sb = makeSandbox('demo')
    plantThisWeek(sb)
    writeSession(sessionFile(sb, 'cccc3333'), [call(at(12, '11:00:00'), 'c1', 'Bash')], THIS_WEEK_MTIME)
    const j = await run(sb, { json: true }, { limits: { maxFiles: 1 } })
    expect(lookOf(j.json).coverage).toMatchObject({ partial: true, filesRead: 1 })
    expect(flat((await run(sb, {}, { limits: { maxFiles: 1 } })).lines)).toContain('partial week: only the newest 1 session files were read')
  })

  it('the time budget stops the read and the line says partial week', async () => {
    const sb = makeSandbox('demo')
    plantThisWeek(sb)
    plantLastWeek(sb)
    let t = 0
    const j = await run(sb, { json: true }, { clock: () => (t += 60_000), limits: { timeBudgetMs: 120_000 } })
    const look = lookOf(j.json)
    expect(look.coverage?.partial).toBe(true)
    expect(look.coverage?.why).toContain('second limit')
  })

  it('every path the look-back reads is in --what-it-reads', () => {
    const text = allReadLines().join('\n')
    expect(text).toContain('.claude/projects/*/*.jsonl')
    expect(text).toContain('subagents/agent-*.jsonl')
    expect(text).toContain('agent-*.meta.json')
  })
})

describe('name mapping', () => {
  it('a connector call and a plugin server call count as configured when the setup lists them', () => {
    const out = mappedServers(['claude.ai Gmail', 'plugin:demo:srv', 'plain'], ['claude_ai_Gmail', 'plugin_demo_srv', 'plain', 'other', 'claude_ai_Other'])
    expect(out).toEqual(expect.arrayContaining(['claude_ai_Gmail', 'plugin_demo_srv', 'plain']))
    expect(out).not.toContain('other')
    expect(out).not.toContain('claude_ai_Other')
  })
})
