import { describe, expect, it } from 'vitest'
import { compareWeeks, summarizeWeek, type SessionCounts, type SetupFacts } from '../../../src/modules/session-history/index.js'

const session = (over: Partial<SessionCounts> = {}): SessionCounts => ({
  kind: 'main', sessionKey: 'k1', agentType: null, firstAt: '2026-12-08T10:00:00.000Z', lastAt: '2026-12-08T11:00:00.000Z',
  skipsPermissionChecks: null, toolCalls: 0, tools: {}, mcp: {}, subagentStarts: {}, errorResults: {}, hookDenials: [], hookErrors: [],
  days: { '2026-12-08': 0 }, ...over,
})
const setup = (over: Partial<SetupFacts> = {}): SetupFacts => ({ serversConfigured: [], hooksConfigured: [], toolsAllowedWithoutAsking: [], subagentFiles: [], ...over })

describe('summarizeWeek', () => {
  const sessions: SessionCounts[] = [
    session({
      sessionKey: 'k1', toolCalls: 6, tools: { Bash: 4, Read: 2 }, mcp: { docs: { search: 2 }, extra: { run: 1 } }, skipsPermissionChecks: true,
      subagentStarts: { reviewer: 2 }, errorResults: { Bash: 3 },
      hookDenials: [{ event: 'PreToolUse', tool: 'Bash', guard: 'kill-guard.sh', count: 3 }],
      hookErrors: [{ event: 'Stop', guard: 'agent-gate.sh', count: 1 }],
      days: { '2026-12-08': 4, '2026-12-09': 2 },
    }),
    session({ sessionKey: 'k2', toolCalls: 2, tools: { Bash: 2 }, skipsPermissionChecks: false, days: { '2026-12-09': 2 },
      hookDenials: [{ event: 'PreToolUse', tool: 'Bash', guard: 'kill-guard.sh', count: 1 }] }),
    session({ sessionKey: 'k1', kind: 'subagent', agentType: 'reviewer', toolCalls: 1, tools: { Read: 1 }, days: { '2026-12-09': 1 } }),
  ]
  const facts = setup({
    serversConfigured: ['docs', 'unused-server'],
    hooksConfigured: ['kill-guard.sh', 'agent-gate.sh', 'quiet-guard.sh'],
    toolsAllowedWithoutAsking: ['Bash(git status:*)', 'Edit', 'mcp__docs', 'mcp__docs__other', 'mcp__unused-server__*', 'mcp__extra__run', 'Read'],
    subagentFiles: ['reviewer.md', 'planner.md'],
  })
  const w = summarizeWeek(sessions, facts)

  it('totals', () => {
    expect(w.totals).toEqual({
      sessions: 2, toolCalls: 9, serverCalls: 3, subagentStarts: 2, errorResults: 3, permissionRefusals: 0, hookDenials: 4, hookErrors: 1,
      sessionsSkippingPermissionChecks: 1, sessionsModeNotStated: 0,
    })
  })

  it('servers configured but never called, and servers called that are not configured', () => {
    expect(w.serversConfiguredNeverCalled).toEqual(['unused-server'])
    expect(w.serversCalledNotConfigured).toEqual([{ name: 'extra', count: 1 }])
    expect(w.serversCalled).toEqual([{ name: 'docs', count: 2 }, { name: 'extra', count: 1 }])
  })

  it('tools allowed without asking that were never used (a rule pattern is ignored; a server rule covers its tools)', () => {
    expect(w.allowedToolsNeverUsed).toEqual(['Edit', 'mcp__docs__other', 'mcp__unused-server__*'])
  })

  it('hook denials and errors by hook, and configured hooks that never refused', () => {
    expect(w.hookDenials).toEqual([{ event: 'PreToolUse', tool: 'Bash', guard: 'kill-guard.sh', count: 4 }])
    expect(w.hookErrors).toEqual([{ event: 'Stop', guard: 'agent-gate.sh', count: 1 }])
    expect(w.hooksConfiguredNeverRefused).toEqual(['quiet-guard.sh'])
  })

  it('sub-agent types run, and configured sub-agents never run', () => {
    expect(w.subagentTypesRun).toEqual([{ name: 'reviewer', count: 2 }])
    expect(w.subagentsConfiguredNeverRun).toEqual(['planner'])
  })

  it('sessions and calls per day', () => {
    expect(w.perDay).toEqual([
      { date: '2026-12-08', sessions: 1, toolCalls: 4 },
      { date: '2026-12-09', sessions: 2, toolCalls: 5 },
    ])
  })

  it('counts a session whose file states no mode as not stated, and never as skipping', () => {
    const x = summarizeWeek([session({ sessionKey: 'z' })], setup())
    expect(x.totals.sessionsSkippingPermissionChecks).toBe(0)
    expect(x.totals.sessionsModeNotStated).toBe(1)
  })

  it('is plain data: a JSON round trip changes nothing, and the same input gives the same output', () => {
    expect(JSON.parse(JSON.stringify(w))).toEqual(w)
    expect(summarizeWeek(sessions, facts)).toEqual(w)
  })

  it('handles an empty week', () => {
    const x = summarizeWeek([], setup({ serversConfigured: ['a'] }))
    expect(x.totals.sessions).toBe(0)
    expect(x.serversConfiguredNeverCalled).toEqual(['a'])
    expect(x.perDay).toEqual([])
  })
})

describe('compareWeeks', () => {
  const last = summarizeWeek(
    [session({ toolCalls: 4, tools: { Bash: 4 }, mcp: { docs: { search: 3 } }, hookDenials: [{ event: 'PreToolUse', tool: 'Bash', guard: 'kill-guard.sh', count: 1 }], subagentStarts: { planner: 1 } })],
    setup({ serversConfigured: ['docs'], toolsAllowedWithoutAsking: ['Bash', 'Edit'] }),
  )
  const now = summarizeWeek(
    [session({ toolCalls: 7, tools: { Bash: 2 }, mcp: { docs: { search: 3 }, fresh: { go: 1 } }, hookDenials: [{ event: 'PreToolUse', tool: 'Bash', guard: 'kill-guard.sh', count: 5 }, { event: 'PreToolUse', tool: 'Edit', guard: null, count: 1 }], subagentStarts: { reviewer: 1 } })],
    setup({ serversConfigured: ['docs', 'fresh'], toolsAllowedWithoutAsking: ['Bash', 'Edit', 'Read', 'Write'] }),
  )
  const c = compareWeeks(now, last)
  const keyed = (measure: string, name: string) => c.keyed.find((k) => k.measure === measure && k.name === name)
  const scalar = (measure: string) => c.scalars.find((s) => s.measure === measure)

  it('a tool server called for the first time this week is new', () => {
    expect(keyed('serversCalled', 'fresh')).toEqual({ measure: 'serversCalled', name: 'fresh', before: 0, now: 1, change: 'new' })
    expect(keyed('serversCalled', 'docs')?.change).toBe('same')
    expect(keyed('serversCalledNotConfigured', 'fresh')).toBeUndefined()
  })

  it('hook failures up, a new hook denial new, a gone sub-agent type gone', () => {
    expect(keyed('hookDenials', 'PreToolUse:Bash kill-guard.sh')).toMatchObject({ before: 1, now: 5, change: 'up' })
    expect(keyed('hookDenials', 'PreToolUse:Edit')).toMatchObject({ change: 'new' })
    expect(scalar('hookDenials')).toEqual({ measure: 'hookDenials', before: 1, now: 6, change: 'up' })
    expect(keyed('subagentTypesRun', 'planner')?.change).toBe('gone')
    expect(keyed('subagentTypesRun', 'reviewer')?.change).toBe('new')
  })

  it('a never-used allowed tool list that grew, and a count that fell', () => {
    expect(scalar('allowedToolsNeverUsed')).toMatchObject({ before: 1, now: 3, change: 'up' })
    expect(keyed('allowedToolsNeverUsed', 'Read')?.change).toBe('new')
    expect(scalar('toolCalls')).toMatchObject({ before: 4, now: 7, change: 'up' })
    expect(keyed('toolsCalled', 'Bash')).toMatchObject({ before: 4, now: 2, change: 'down' })
  })

  it('gone: something used last week and not this week; same: unchanged', () => {
    const empty = summarizeWeek([], setup())
    const g = compareWeeks(empty, last)
    expect(g.scalars.find((s) => s.measure === 'sessions')).toMatchObject({ before: 1, now: 0, change: 'gone' })
    expect(compareWeeks(last, last).scalars.every((s) => s.change === 'same')).toBe(true)
    expect(compareWeeks(last, last).keyed.every((k) => k.change === 'same')).toBe(true)
  })
})
