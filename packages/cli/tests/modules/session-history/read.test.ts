import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { readSessions, type SessionReader } from '../../../src/modules/session-history/index.js'
import { SINCE, UNTIL, at, call, mode, projectFile, removeTemp, result, subagentFile, tempRoot, writeSession } from './helpers.js'

let root = ''
beforeEach(() => {
  root = tempRoot()
})
afterEach(() => removeTemp(root))

const read = (extra: Partial<Parameters<typeof readSessions>[0]> = {}) => readSessions({ roots: [root], since: SINCE, until: UNTIL, ...extra })

describe('readSessions: counts', () => {
  it('counts tool calls by name, tool-server calls by server and tool, and sub-agent starts by type', async () => {
    writeSession(projectFile(root), [
      call(at(8), 't1', 'Bash'),
      call(at(8, '10:01:00'), 't2', 'Bash'),
      call(at(8, '10:02:00'), 't3', 'Read'),
      call(at(9), 't4', 'mcp__docs__search'),
      call(at(9, '10:01:00'), 't5', 'mcp__docs__search'),
      call(at(9, '10:02:00'), 't6', 'mcp__db__query'),
      call(at(9, '10:03:00'), 't7', 'Agent', { subagent_type: 'reviewer', prompt: 'x' }),
      call(at(9, '10:04:00'), 't8', 'Task', { subagent_type: 'reviewer' }),
      call(at(9, '10:05:00'), 't9', 'Agent', { prompt: 'no type' }),
    ])
    const { sessions, report } = await read()
    expect(sessions).toHaveLength(1)
    const s = sessions[0]!
    expect(s.kind).toBe('main')
    expect(s.toolCalls).toBe(9)
    expect(s.tools).toEqual({ Agent: 2, Bash: 2, Read: 1, Task: 1 })
    expect(s.mcp).toEqual({ db: { query: 1 }, docs: { search: 2 } })
    expect(s.subagentStarts).toEqual({ reviewer: 2, unspecified: 1 })
    expect(s.days).toEqual({ '2026-12-08': 3, '2026-12-09': 6 })
    expect(s.firstAt).toBe(at(8))
    expect(s.lastAt).toBe(at(9, '10:05:00'))
    expect(report.filesRead).toBe(1)
    expect(report.stoppedBy).toBeNull()
  })

  it('counts a result with an error by the tool that was called, and a hook denial by event, tool and guard script', async () => {
    writeSession(projectFile(root), [
      call(at(8), 'a', 'Bash'),
      result(at(8, '10:00:01'), 'a', 'PreToolUse:Bash hook error: [bash /somewhere/private/hooks/kill-guard.sh]: blocked because of the text here', true),
      call(at(8, '10:01:00'), 'b', 'Bash'),
      result(at(8, '10:01:01'), 'b', 'PreToolUse:Bash hook error: [bash /somewhere/private/hooks/kill-guard.sh]: blocked again', true),
      call(at(8, '10:02:00'), 'c', 'Edit'),
      result(at(8, '10:02:01'), 'c', 'PreToolUse:Edit hook error: no bracket form here', true),
      call(at(8, '10:03:00'), 'd', 'Read'),
      result(at(8, '10:03:01'), 'd', 'file not found', true),
      call(at(8, '10:04:00'), 'e', 'Read'),
      result(at(8, '10:04:01'), 'e', 'fine', false),
      // A result that only quotes a hook error later in its text is not a denial.
      call(at(8, '10:05:00'), 'f', 'Grep'),
      result(at(8, '10:05:01'), 'f', 'matches: PreToolUse:Bash hook error: [x.sh]', true),
    ])
    const s = (await read()).sessions[0]!
    expect(s.errorResults).toEqual({ Bash: 2, Edit: 1, Grep: 1, Read: 1 })
    expect(s.hookDenials).toEqual([
      { event: 'PreToolUse', tool: 'Bash', guard: 'kill-guard.sh', count: 2 },
      { event: 'PreToolUse', tool: 'Edit', guard: null, count: 1 },
    ])
  })

  it('counts a failed stop hook by the script name, and does not guess without one', async () => {
    writeSession(projectFile(root), [
      call(at(8), 'a', 'Bash'),
      {
        type: 'system', subtype: 'stop_hook_summary', timestamp: at(8, '10:05:00'), hookCount: 2,
        hookInfos: [{ command: 'bash /x/hooks/agent-gate.sh', durationMs: 5 }, { command: 'node /x/other-thing', durationMs: 5 }],
        hookErrors: ['one', 'two'], failedHookErrorIndexes: [0, 1],
      },
      { type: 'system', subtype: 'stop_hook_summary', timestamp: at(8, '10:06:00'), hookCount: 1, hookInfos: [], hookErrors: [], failedHookErrorIndexes: [] },
    ])
    const s = (await read()).sessions[0]!
    expect(s.hookErrors).toEqual([
      { event: 'Stop', guard: null, count: 1 },
      { event: 'Stop', guard: 'agent-gate.sh', count: 1 },
    ])
  })

  it('reads a sub-agent file with its type from the sibling meta file, under the same session key as the main file', async () => {
    writeSession(projectFile(root), [call(at(8), 'a', 'Bash')])
    writeSession(subagentFile(root), [call(at(8, '11:00:00'), 's1', 'Read'), call(at(8, '11:01:00'), 's2', 'Read')])
    writeFileSync(subagentFile(root).replace('.jsonl', '.meta.json'), JSON.stringify({ agentType: 'code-review', description: 'SENTINEL_DESCRIPTION', model: 'm' }))
    const { sessions } = await read()
    expect(sessions).toHaveLength(2)
    const main = sessions.find((s) => s.kind === 'main')!
    const sub = sessions.find((s) => s.kind === 'subagent')!
    expect(sub.agentType).toBe('code-review')
    expect(sub.sessionKey).toBe(main.sessionKey)
    expect(sub.toolCalls).toBe(2)
    expect(main.agentType).toBeNull()
  })

  it('states a permission-check-skipping mode only when the file says so', async () => {
    writeSession(projectFile(root, 'aaaaaaaa-0000-0000-0000-000000000001'), [mode('auto'), call(at(8), 'a', 'Bash'), mode('bypassPermissions')])
    writeSession(projectFile(root, 'aaaaaaaa-0000-0000-0000-000000000002'), [mode('plan'), call(at(8, '11:00:00'), 'b', 'Bash')])
    writeSession(projectFile(root, 'aaaaaaaa-0000-0000-0000-000000000003'), [call(at(8, '12:00:00'), 'c', 'Bash')])
    const { sessions } = await read()
    const byFirst = sessions.map((s) => s.skipsPermissionChecks)
    expect(byFirst).toEqual([true, false, null])
  })
})

describe('readSessions: the window and what is left out', () => {
  it('counts only lines inside the window, and leaves a file out when it was last touched before the window', async () => {
    writeSession(projectFile(root), [
      call('2026-12-06T23:59:59.999Z', 'a', 'Bash'),
      call(at(7, '00:00:00'), 'b', 'Read'),
      call('2026-12-13T23:59:59.999Z', 'c', 'Edit'),
      call('2026-12-14T00:00:00.000Z', 'd', 'Write'),
    ])
    writeSession(projectFile(root, 'bbbbbbbb-0000-0000-0000-000000000001'), [call(at(8), 'z', 'Bash')], Date.parse('2026-11-01T00:00:00.000Z'))
    const { sessions, report } = await read()
    expect(sessions).toHaveLength(1)
    expect(sessions[0]!.tools).toEqual({ Edit: 1, Read: 1 })
    expect(report.skipped.filesOlderThanWindow).toBe(1)
  })

  it('does not count a compaction summary line or a summary-type line, and says how many it left out', async () => {
    writeSession(projectFile(root), [
      call(at(8), 'a', 'Bash'),
      { ...(call(at(8, '10:01:00'), 'old1', 'Read') as object), isCompactSummary: true },
      { type: 'summary', summary: 'old text', timestamp: at(8, '10:02:00'), message: { content: [{ type: 'tool_use', id: 'old2', name: 'Edit' }] } },
      call(at(8, '10:03:00'), 'b', 'Bash'),
    ])
    const { sessions, report } = await read()
    expect(sessions[0]!.tools).toEqual({ Bash: 2 })
    expect(report.skipped.linesCompactSummary).toBe(2)
  })

  it('counts a repeated tool call or result once (same id on two lines), but two blocks of one request both count', async () => {
    writeSession(projectFile(root), [
      call(at(8), 'a', 'Bash', {}, 'msg_1'),
      call(at(8), 'a', 'Bash', {}, 'msg_1'),
      call(at(8, '10:01:00'), 'b', 'Read', {}, 'msg_1'),
      result(at(8, '10:02:00'), 'a', 'boom', true),
      result(at(8, '10:02:00'), 'a', 'boom', true),
    ])
    const { sessions, report } = await read()
    const s = sessions[0]!
    expect(s.tools).toEqual({ Bash: 1, Read: 1 })
    expect(s.errorResults).toEqual({ Bash: 1 })
    expect(report.skipped.duplicateRecords).toBe(2)
  })

  it('skips an over-long line, counts it, and goes on with the next line', async () => {
    writeSession(projectFile(root), [
      call(at(8), 'a', 'Bash'),
      call(at(8, '10:01:00'), 'big', 'Read', { pad: 'x'.repeat(5000) }),
      call(at(8, '10:02:00'), 'c', 'Edit'),
    ])
    const { sessions, report } = await read({ limits: { maxLineBytes: 2000 } })
    expect(sessions[0]!.tools).toEqual({ Bash: 1, Edit: 1 })
    expect(report.skipped.linesTooLong).toBe(1)
  })

  it('counts a broken JSON line and goes on', async () => {
    writeSession(projectFile(root), [
      call(at(8), 'a', 'Bash'),
      '{"type":"assistant","message":{"content":[{"type":"tool_use" broken',
      call(at(8, '10:02:00'), 'c', 'Edit'),
    ])
    const { sessions, report } = await read()
    expect(sessions[0]!.tools).toEqual({ Bash: 1, Edit: 1 })
    expect(report.skipped.linesBroken).toBe(1)
  })

  it('stops a file at maxBytesPerFile and counts it as cut', async () => {
    const lines = Array.from({ length: 50 }, (_, i) => call(at(8, `10:${String(i).padStart(2, '0')}:00`), `id${i}`, 'Bash'))
    writeSession(projectFile(root), lines)
    const { sessions, report } = await read({ limits: { maxBytesPerFile: 2000 } })
    expect(sessions[0]!.toolCalls).toBeGreaterThan(0)
    expect(sessions[0]!.toolCalls).toBeLessThan(50)
    expect(report.skipped.filesTruncated).toBe(1)
  })

  it('reads at most maxFiles files (the newest) and counts the rest', async () => {
    writeSession(projectFile(root, 'cccccccc-0000-0000-0000-000000000001'), [call(at(8), 'a', 'Bash')], Date.parse('2026-12-08T00:00:00.000Z'))
    writeSession(projectFile(root, 'cccccccc-0000-0000-0000-000000000002'), [call(at(9), 'b', 'Read')], Date.parse('2026-12-09T00:00:00.000Z'))
    writeSession(projectFile(root, 'cccccccc-0000-0000-0000-000000000003'), [call(at(10), 'c', 'Edit')], Date.parse('2026-12-10T00:00:00.000Z'))
    const { sessions, report } = await read({ limits: { maxFiles: 2 } })
    expect(sessions.map((s) => Object.keys(s.tools)[0])).toEqual(['Read', 'Edit'])
    expect(report.skipped.filesOverLimit).toBe(1)
  })

  it('stops at the time budget and says so', async () => {
    for (let i = 1; i <= 4; i++) writeSession(projectFile(root, `dddddddd-0000-0000-0000-00000000000${i}`), [call(at(8), `a${i}`, 'Bash')])
    let t = 0
    const { report } = await read({ limits: { timeBudgetMs: 450 }, now: () => (t += 100) })
    expect(report.stoppedBy).toBe('time')
    // Not every file was read.
    expect(report.filesRead).toBeLessThan(4)
  })

  it('never follows a link: a linked file, a linked folder and a linked root are counted and not read', async () => {
    const real = writeSession(join(root, 'real', `${'e'.repeat(8)}-0000-0000-0000-000000000001.jsonl`), [call(at(8), 'a', 'Bash')])
    const outside = tempRoot()
    try {
      writeSession(join(outside, 'secret-folder', 'ffffffff-0000-0000-0000-000000000001.jsonl'), [call(at(8), 'o1', 'Write')])
      mkdirSync(join(root, 'folder'), { recursive: true })
      symlinkSync(real, join(root, 'folder', 'linked-file.jsonl'))
      symlinkSync(join(outside, 'secret-folder'), join(root, 'folder', 'linked-dir'))
      const linkedRoot = join(outside, 'root-link')
      symlinkSync(root, linkedRoot)
      const { sessions, report } = await readSessions({ roots: [root, linkedRoot], since: SINCE, until: UNTIL })
      expect(sessions).toHaveLength(1)
      expect(sessions[0]!.tools).toEqual({ Bash: 1 })
      expect(report.skipped.linksSkipped).toBe(2)
      expect(report.skipped.rootsLinked).toBe(1)
    } finally {
      removeTemp(outside)
    }
  })

  it('counts a missing root and a root that is a file, and does not guess a folder', async () => {
    writeFileSync(join(root, 'plain'), 'x')
    const { sessions, report } = await readSessions({ roots: [join(root, 'nope'), join(root, 'plain')], since: SINCE, until: UNTIL })
    expect(sessions).toEqual([])
    expect(report.skipped.rootsMissing).toBe(1)
    expect(report.skipped.rootsNotFolder).toBe(1)
    await expect(readSessions({ roots: ['relative/path'], since: SINCE, until: UNTIL })).rejects.toThrow(/absolute/)
    await expect(readSessions({ roots: [root], since: UNTIL, until: SINCE })).rejects.toThrow(/before/)
    await expect(readSessions({ roots: [root], since: Number.NaN, until: UNTIL })).rejects.toThrow(/valid time/)
    await expect(readSessions({ roots: [root], since: SINCE, until: UNTIL, limits: { maxFiles: 0 } })).rejects.toThrow(/positive/)
  })

  it('counts files that are not session files', async () => {
    writeFileSync(join(root, 'notes.txt'), 'x')
    mkdirSync(join(root, 'folder', 'id', 'tool-results'), { recursive: true })
    writeSession(join(root, 'folder', 'id', 'tool-results', 'deep.jsonl'), [call(at(8), 'a', 'Bash')])
    const { sessions, report } = await read()
    expect(sessions).toEqual([])
    expect(report.skipped.notSessionFiles).toBe(2)
  })

  it('works over an injected reader, with no real folder', async () => {
    const lines = [JSON.stringify(call(at(8), 'a', 'mcp__mem__save'))]
    const reader: SessionReader = {
      kind: async () => 'dir',
      list: async (dir) => (dir === '/mem' ? [{ name: 's.jsonl', kind: 'file' }] : []),
      stat: async () => ({ size: 10, mtimeMs: Date.parse('2026-12-10T00:00:00.000Z') }),
      lines: async function* () {
        for (const text of lines) yield { text }
      },
      readSmall: async () => null,
    }
    const { sessions } = await readSessions({ roots: ['/mem'], since: SINCE, until: UNTIL, reader })
    expect(sessions[0]!.mcp).toEqual({ mem: { save: 1 } })
  })

  it('counts a line without a time and does not count its calls', async () => {
    writeSession(projectFile(root), [call(at(8), 'a', 'Bash'), { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'n', name: 'Read' }] } }])
    const { sessions, report } = await read()
    expect(sessions[0]!.tools).toEqual({ Bash: 1 })
    expect(report.skipped.linesWithoutTime).toBe(1)
  })

  it('a file whose lines are all outside the window gives no session and is counted', async () => {
    writeSession(projectFile(root), [call('2026-11-20T10:00:00.000Z', 'a', 'Bash')])
    utimesSync(projectFile(root), Date.parse('2026-12-10T00:00:00.000Z') / 1000, Date.parse('2026-12-10T00:00:00.000Z') / 1000)
    const { sessions, report } = await read()
    expect(sessions).toEqual([])
    expect(report.skipped.filesWithoutActivityInWindow).toBe(1)
  })
})
