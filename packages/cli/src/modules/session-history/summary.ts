/**
 * session-history/summary.ts: `summarizeWeek` and `compareWeeks`. Pure: counts and names in, counts and names out.
 * Nothing here reads a file, the clock or the network.
 */
import { cleanName } from './names.js'
import type {
  Change, HookDenialCount, HookErrorCount, KeyedChange, NamedCount, ScalarChange, SessionCounts, SetupFacts, WeekComparison, WeekSummary,
} from './types.js'

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)
const byCount = (a: NamedCount, b: NamedCount): number => b.count - a.count || cmp(a.name, b.name)
const add = (m: Map<string, number>, key: string, by: number): void => {
  m.set(key, (m.get(key) ?? 0) + by)
}
const list = (m: Map<string, number>): NamedCount[] => [...m.entries()].map(([name, count]) => ({ name, count })).sort(byCount)
const names = (values: readonly string[]): Set<string> => new Set(values.map((v) => cleanName(v)))
const sortedSet = (s: Iterable<string>): string[] => [...s].sort(cmp)

/** A rule entry as a tool name: whatever follows `(` is a pattern and is ignored; a `.md` file ending is dropped from agent names. */
function ruleTool(entry: string): string | null {
  const open = entry.indexOf('(')
  const head = (open >= 0 ? entry.slice(0, open) : entry).trim()
  if (head === '' || head === '*') return null
  return head
}

/** Does any call match this allowed entry? `Bash` by tool name; `mcp__srv` and `mcp__srv__*` by server; `mcp__srv__tool` by that tool. */
function entryUsed(entry: string, tools: Map<string, number>, serverCalls: Map<string, number>, serverTools: Set<string>): boolean {
  if (!entry.startsWith('mcp__')) return (tools.get(entry) ?? 0) > 0
  const rest = entry.slice(5)
  const i = rest.indexOf('__')
  if (i < 0) return (serverCalls.get(rest) ?? 0) > 0
  const server = rest.slice(0, i)
  const tool = rest.slice(i + 2)
  if (tool === '*' || tool === '') return (serverCalls.get(server) ?? 0) > 0
  return serverTools.has(`${server}\u0000${tool}`)
}

export function summarizeWeek(sessions: readonly SessionCounts[], setup: SetupFacts): WeekSummary {
  const tools = new Map<string, number>()
  const serverCalls = new Map<string, number>()
  const serverTools = new Set<string>()
  const starts = new Map<string, number>()
  const denials = new Map<string, HookDenialCount>()
  const hookErrs = new Map<string, HookErrorCount>()
  const dayCalls = new Map<string, number>()
  const dayKeys = new Map<string, Set<string>>()
  const sessionKeys = new Set<string>()
  const skipping = new Set<string>()
  const stated = new Set<string>()
  let toolCalls = 0
  let errorResults = 0
  let permissionRefusals = 0
  let hookDenialTotal = 0
  let hookErrorTotal = 0

  for (const s of sessions) {
    sessionKeys.add(s.sessionKey)
    if (s.skipsPermissionChecks !== null) stated.add(s.sessionKey)
    if (s.skipsPermissionChecks === true) skipping.add(s.sessionKey)
    toolCalls += s.toolCalls
    for (const [name, n] of Object.entries(s.tools)) add(tools, name, n)
    for (const [server, perTool] of Object.entries(s.mcp)) {
      for (const [tool, n] of Object.entries(perTool)) {
        add(serverCalls, server, n)
        serverTools.add(`${server}\u0000${tool}`)
      }
    }
    for (const [type, n] of Object.entries(s.subagentStarts)) add(starts, type, n)
    for (const n of Object.values(s.errorResults)) errorResults += n
    for (const n of Object.values(s.permissionRefusals ?? {})) permissionRefusals += n
    for (const d of s.hookDenials) {
      hookDenialTotal += d.count
      const key = `${d.event}\u0000${d.tool}\u0000${d.guard ?? ''}`
      const e = denials.get(key)
      if (e) e.count += d.count
      else denials.set(key, { ...d })
    }
    for (const h of s.hookErrors) {
      hookErrorTotal += h.count
      const key = `${h.event}\u0000${h.guard ?? ''}`
      const e = hookErrs.get(key)
      if (e) e.count += h.count
      else hookErrs.set(key, { ...h })
    }
    for (const [day, n] of Object.entries(s.days)) {
      add(dayCalls, day, n)
      let keys = dayKeys.get(day)
      if (!keys) dayKeys.set(day, (keys = new Set()))
      keys.add(s.sessionKey)
    }
  }

  const serverCallTotal = [...serverCalls.values()].reduce((a, b) => a + b, 0)
  const configured = names(setup.serversConfigured)
  const calledServers = new Set(serverCalls.keys())
  const allowed = new Set<string>()
  for (const raw of setup.toolsAllowedWithoutAsking ?? []) {
    const tool = ruleTool(raw)
    if (tool === null) continue
    if (tool.startsWith('mcp__')) {
      const rest = tool.slice(5)
      const i = rest.indexOf('__')
      allowed.add(i < 0 ? `mcp__${cleanName(rest)}` : `mcp__${cleanName(rest.slice(0, i))}__${rest.slice(i + 2) === '*' ? '*' : cleanName(rest.slice(i + 2))}`)
    } else allowed.add(cleanName(tool))
  }
  const configuredHooks = names(setup.hooksConfigured)
  const refusingGuards = new Set<string>()
  for (const d of denials.values()) if (d.guard !== null) refusingGuards.add(d.guard)
  for (const h of hookErrs.values()) if (h.guard !== null) refusingGuards.add(h.guard)
  const configuredAgents = names((setup.subagentFiles ?? []).map((f) => (f.endsWith('.md') ? f.slice(0, -3) : f)))

  const perDay = [...dayCalls.keys()]
    .sort(cmp)
    .map((date) => ({ date, sessions: dayKeys.get(date)?.size ?? 0, toolCalls: dayCalls.get(date) ?? 0 }))

  return {
    totals: {
      sessions: sessionKeys.size,
      toolCalls,
      serverCalls: serverCallTotal,
      subagentStarts: [...starts.values()].reduce((a, b) => a + b, 0),
      errorResults,
      permissionRefusals,
      hookDenials: hookDenialTotal,
      hookErrors: hookErrorTotal,
      sessionsSkippingPermissionChecks: skipping.size,
      sessionsModeNotStated: sessionKeys.size - stated.size,
    },
    serversCalled: list(serverCalls),
    toolsCalled: list(tools),
    serversConfiguredNeverCalled: sortedSet([...configured].filter((n) => !calledServers.has(n))),
    serversCalledNotConfigured: list(serverCalls).filter((c) => !configured.has(c.name)),
    ...(setup.toolsAllowedWithoutAsking !== undefined ? { allowedToolsNeverUsed: sortedSet([...allowed].filter((e) => !entryUsed(e, tools, serverCalls, serverTools))) } : {}),
    hookDenials: [...denials.values()].sort(
      (a, b) => b.count - a.count || cmp(a.event, b.event) || cmp(a.tool, b.tool) || cmp(a.guard ?? '', b.guard ?? ''),
    ),
    hookErrors: [...hookErrs.values()].sort((a, b) => b.count - a.count || cmp(a.event, b.event) || cmp(a.guard ?? '', b.guard ?? '')),
    hooksConfiguredNeverRefused: sortedSet([...configuredHooks].filter((h) => !refusingGuards.has(h))),
    subagentTypesRun: list(starts),
    ...(setup.subagentFiles !== undefined ? { subagentsConfiguredNeverRun: sortedSet([...configuredAgents].filter((a) => !starts.has(a))) } : {}),
    perDay,
  }
}

function changeOf(before: number, now: number): Change {
  if (before === 0 && now > 0) return 'new'
  if (now === 0 && before > 0) return 'gone'
  return now > before ? 'up' : now < before ? 'down' : 'same'
}

const hookLabel = (d: { event: string; tool?: string; guard: string | null }): string =>
  `${d.event}${d.tool !== undefined ? `:${d.tool}` : ''}${d.guard !== null ? ` ${d.guard}` : ''}`

function scalarsOf(w: WeekSummary): Array<[string, number]> {
  return [
    ['sessions', w.totals.sessions],
    ['toolCalls', w.totals.toolCalls],
    ['serverCalls', w.totals.serverCalls],
    ['subagentStarts', w.totals.subagentStarts],
    ['errorResults', w.totals.errorResults],
    ['permissionRefusals', w.totals.permissionRefusals],
    ['hookDenials', w.totals.hookDenials],
    ['hookErrors', w.totals.hookErrors],
    ['sessionsSkippingPermissionChecks', w.totals.sessionsSkippingPermissionChecks],
    ['serversConfiguredNeverCalled', w.serversConfiguredNeverCalled.length],
    ['serversCalledNotConfigured', w.serversCalledNotConfigured.length],
    ...(w.allowedToolsNeverUsed !== undefined ? [['allowedToolsNeverUsed', w.allowedToolsNeverUsed.length] as [string, number]] : []),
    ['hooksConfiguredNeverRefused', w.hooksConfiguredNeverRefused.length],
    ...(w.subagentsConfiguredNeverRun !== undefined ? [['subagentsConfiguredNeverRun', w.subagentsConfiguredNeverRun.length] as [string, number]] : []),
  ]
}

function keyedOf(w: WeekSummary): Array<[string, Map<string, number>]> {
  const counts = (items: NamedCount[]): Map<string, number> => new Map(items.map((i) => [i.name, i.count]))
  const flags = (items: string[]): Map<string, number> => new Map(items.map((i) => [i, 1]))
  return [
    ['serversCalled', counts(w.serversCalled)],
    ['toolsCalled', counts(w.toolsCalled)],
    ['serversConfiguredNeverCalled', flags(w.serversConfiguredNeverCalled)],
    ['serversCalledNotConfigured', counts(w.serversCalledNotConfigured)],
    ...(w.allowedToolsNeverUsed !== undefined ? [['allowedToolsNeverUsed', flags(w.allowedToolsNeverUsed)] as [string, Map<string, number>]] : []),
    ['hookDenials', new Map(w.hookDenials.map((d) => [hookLabel(d), d.count]))],
    ['hookErrors', new Map(w.hookErrors.map((h) => [hookLabel(h), h.count]))],
    ['hooksConfiguredNeverRefused', flags(w.hooksConfiguredNeverRefused)],
    ['subagentTypesRun', counts(w.subagentTypesRun)],
    ...(w.subagentsConfiguredNeverRun !== undefined ? [['subagentsConfiguredNeverRun', flags(w.subagentsConfiguredNeverRun)] as [string, Map<string, number>]] : []),
  ]
}

/** For each measure, how this week moved against last week: new, gone, up, down or same. No judgement of better or worse. */
export function compareWeeks(thisWeek: WeekSummary, lastWeek: WeekSummary): WeekComparison {
  const before = new Map(scalarsOf(lastWeek))
  const scalars: ScalarChange[] = scalarsOf(thisWeek).map(([measure, now]) => {
    const was = before.get(measure) ?? 0
    return { measure, before: was, now, change: changeOf(was, now) }
  })
  const lastKeyed = new Map(keyedOf(lastWeek))
  const keyed: KeyedChange[] = []
  for (const [measure, nowMap] of keyedOf(thisWeek)) {
    const wasMap = lastKeyed.get(measure) ?? new Map<string, number>()
    for (const name of sortedSet(new Set([...nowMap.keys(), ...wasMap.keys()]))) {
      const was = wasMap.get(name) ?? 0
      const now = nowMap.get(name) ?? 0
      keyed.push({ measure, name, before: was, now, change: changeOf(was, now) })
    }
  }
  return { scalars, keyed }
}
