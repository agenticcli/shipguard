import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { cleanName, commandWords, countLine, readHistory, type HistoryCounts } from '../../../src/modules/chat-logs/history.js'

const roots: string[] = []
afterAll(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }) })
const root = (): string => { const r = mkdtempSync(join(tmpdir(), 'sg-hist-')); roots.push(r); return r }
const empty = (): HistoryCounts => ({ sessions: 0, tools: new Map(), servers: new Map(), skills: new Map(), commands: new Map(), complete: true, unreadable: 0 })
const use = (name: string, input: Record<string, unknown> = {}): string =>
  JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'zz-transcript-words' }, { type: 'tool_use', name, input }] } })
const put = (rel: string, lines: string[], base: string): void => {
  const abs = join(base, rel)
  mkdirSync(join(abs, '..'), { recursive: true })
  writeFileSync(abs, lines.join('\n') + '\n')
}

describe('names', () => {
  it('keeps plain names only', () => {
    expect(cleanName('mcp__zz-shelf__get')).toBe('mcp__zz-shelf__get')
    expect(cleanName('has space')).toBeNull()
    expect(cleanName('a'.repeat(70))).toBeNull()
    expect(cleanName('x'.repeat(10) + 'Qz7Lm3Vx9Rk2Tn8Bw4Yc6Hd1Fs5Gj0Aa')).toBeNull()
    expect(cleanName(5)).toBeNull()
  })
  it('takes the first word of each shell segment, not its arguments', () => {
    expect(commandWords('cd zz && git commit -m "zz-secret-words" | cat; FOO=1 npm test')).toEqual(['cd', 'git', 'cat', 'npm'])
    expect(commandWords('/usr/bin/ls -la')).toEqual(['ls'])
  })
})

describe('one line', () => {
  it('counts a tool call, a tool server call, a skill and a command word', () => {
    const c = empty()
    countLine(c, use('Read'))
    countLine(c, use('mcp__zz-shelf__get'))
    countLine(c, use('Skill', { skill: 'zz-plug:zz-skill' }))
    countLine(c, use('Bash', { command: 'git status && ls' }))
    expect(c.tools.get('Read')).toBe(1)
    expect(c.servers.get('zz-shelf')).toBe(1)
    expect([...c.skills.keys()].sort()).toEqual(['zz-plug:zz-skill', 'zz-skill'])
    expect([...c.commands.keys()].sort()).toEqual(['git', 'ls'])
  })
  it('skips a summary line, a line without a tool call, and a broken line', () => {
    const c = empty()
    countLine(c, JSON.stringify({ isCompactSummary: true, message: { content: [{ type: 'tool_use', name: 'Read' }] } }).replace('"isCompactSummary":true', '"isCompactSummary":true'))
    countLine(c, '{"type":"user","message":{"content":"zz-transcript-words"}}')
    countLine(c, '{"tool_use": broken')
    countLine(c, 'not json at all')
    expect(c.tools.size).toBe(0)
  })
  it('takes a typed command name and nothing else of the message', () => {
    const c = empty()
    countLine(c, JSON.stringify({ type: 'user', message: { content: '<command-name>/zz-typed</command-name> zz-transcript-words' } }))
    expect([...c.skills.keys()]).toEqual(['zz-typed'])
  })
  it('keeps no message text anywhere in the counts', () => {
    const c = empty()
    countLine(c, use('Bash', { command: 'git commit -m zz-transcript-words' }))
    expect(JSON.stringify([...c.tools, ...c.servers, ...c.skills, ...c.commands])).not.toContain('zz-transcript-words')
  })
})

describe('the folder', () => {
  it('counts sessions, reads sub-agent files, follows no link', () => {
    const r = root()
    put('.claude/projects/zz-app/s1.jsonl', [use('Read'), use('Read')], r)
    put('.claude/projects/zz-app/s2.jsonl', [use('Edit')], r)
    put('.claude/projects/zz-app/s1/subagents/agent-a.jsonl', [use('Grep')], r)
    put('outside/s3.jsonl', [use('WebFetch')], r)
    symlinkSync(join(r, 'outside'), join(r, '.claude/projects/zz-link'))
    const c = readHistory(join(r, '.claude/projects'))
    expect(c.sessions).toBe(2)
    expect(c.tools.get('Read')).toBe(2)
    expect(c.tools.has('Grep')).toBe(true)
    expect(c.tools.has('WebFetch')).toBe(false)
    expect(c.complete).toBe(true)
  })
  it('a missing folder is zero sessions, read in full', () => {
    const c = readHistory(join(root(), 'nothing'))
    expect(c.sessions).toBe(0)
    expect(c.complete).toBe(true)
  })
  it('a file cut at the line cap is skipped, not read in part', () => {
    const r = root()
    put('p/zz/s1.jsonl', ['x'.repeat(5 * 1024 * 1024), use('Read')], r)
    const c = readHistory(join(r, 'p'))
    expect(c.tools.get('Read')).toBe(1)
  })
})
