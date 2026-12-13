import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createWriteStream, mkdirSync, statSync, utimesSync } from 'node:fs'
import { once } from 'node:events'
import { join } from 'node:path'
import { readSessions } from '../../../src/modules/session-history/index.js'
import { SINCE, UNTIL, at, call, mode, projectFile, removeTemp, result, subagentFile, tempRoot, writeSession } from './helpers.js'

describe('a folder read twice gives the same output', () => {
  const root = tempRoot()
  afterAll(() => removeTemp(root))

  it('two reads of the same folder are identical, in content and in order', async () => {
    writeSession(projectFile(root, 'a1111111-0000-0000-0000-000000000001'), [
      mode('auto'), call(at(8), 'a', 'Bash'), result(at(8, '10:00:01'), 'a', 'PreToolUse:Bash hook error: [x kill-guard.sh]: no', true),
      call(at(9), 'b', 'mcp__docs__search'), call(at(9, '10:01:00'), 'c', 'Agent', { subagent_type: 'reviewer' }),
    ])
    writeSession(projectFile(root, 'a2222222-0000-0000-0000-000000000002'), [call(at(8, '09:00:00'), 'd', 'Read'), call(at(10), 'e', 'Edit')])
    writeSession(subagentFile(root, 'agent-b1', 'a1111111-0000-0000-0000-000000000001'), [call(at(9, '12:00:00'), 'f', 'Read')])
    const first = await readSessions({ roots: [root], since: SINCE, until: UNTIL })
    const second = await readSessions({ roots: [root], since: SINCE, until: UNTIL })
    expect(second).toEqual(first)
    expect(JSON.stringify(second)).toBe(JSON.stringify(first))
    expect(first.sessions).toHaveLength(3)
  })
})

describe('a 50 MB file', () => {
  const root = tempRoot()
  const file = join(root, 'big-folder', 'bbbbbbbb-0000-0000-0000-000000000001.jsonl')
  let calls = 0

  beforeAll(async () => {
    mkdirSync(join(root, 'big-folder'), { recursive: true })
    const out = createWriteStream(file)
    const pad = 'p'.repeat(1400)
    let size = 0
    let i = 0
    while (size < 50 * 1024 * 1024) {
      const rows = [
        // A line the reader parses (a call) and two it only skims (an attachment and a thinking-like line).
        JSON.stringify(call(at(8, `${String(10 + (i % 12)).padStart(2, '0')}:00:00`), `toolu_${i}`, i % 5 === 0 ? 'mcp__docs__search' : 'Bash', { pad })),
        JSON.stringify({ type: 'attachment', timestamp: at(8, '10:00:00'), attachment: { type: 'date', pad } }),
        JSON.stringify({ type: 'assistant', timestamp: at(8, '10:00:00'), message: { id: `m${i}`, content: [{ type: 'thinking', thinking: pad }] } }),
      ]
      calls++
      for (const r of rows) {
        size += r.length + 1
        if (!out.write(r + '\n')) await once(out, 'drain')
      }
      i++
    }
    out.end()
    await once(out, 'finish')
    utimesSync(file, Date.parse('2026-12-12T00:00:00.000Z') / 1000, Date.parse('2026-12-12T00:00:00.000Z') / 1000)
  }, 120_000)

  afterAll(() => removeTemp(root))

  it('is read line by line in a sane time and bounded memory, and every call is counted', async () => {
    expect(statSync(file).size).toBeGreaterThan(50 * 1024 * 1024)
    const rssBefore = process.memoryUsage().rss
    const t0 = Date.now()
    const { sessions, report } = await readSessions({ roots: [root], since: SINCE, until: UNTIL })
    const seconds = (Date.now() - t0) / 1000
    const rssGrowthMb = (process.memoryUsage().rss - rssBefore) / (1024 * 1024)
    expect(sessions).toHaveLength(1)
    expect(sessions[0]!.toolCalls).toBe(calls)
    expect(report.linesRead).toBe(calls * 3)
    expect(report.skipped.linesTooLong).toBe(0)
    expect(seconds).toBeLessThan(60)
    expect(rssGrowthMb).toBeLessThan(400)
  }, 120_000)
})
