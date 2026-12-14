/** Facts through the modules: Free sees only the Free fact (plus counts), Pro sees all, SARIF gets notes only, no secret leaks. */
import { describe, expect, it } from 'vitest'
import type { FileInfo, ScanResult } from '@agenticcli/shared'
import { createFreeAgentChecks } from '../../../src/modules/free-agent-checks/index.js'
import { createAgentInventory } from '../../../src/modules/agent-inventory/index.js'
import { setupJson } from '../../../src/modules/agent-inventory/setup.js'
import { toSarif } from '../../../src/core/sarif.js'

const file = (rel: string, content: string): FileInfo => ({ path: `/r/${rel}`, relativePath: rel, content })
const MCP = JSON.stringify({ mcpServers: { db: { command: 'npx', args: ['-y', 'mcp-db'], env: { DB_PASSWORD: 'hunter2-real' } } } })
const SETTINGS = JSON.stringify({ permissions: { defaultMode: 'bypassPermissions' }, disableAllHooks: true })
const FILES = [file('.mcp.json', MCP), file('.claude/settings.json', SETTINGS)]
const ctx = { root: '/r', mode: 'full' as const, files: FILES }

describe('Free agent checks', () => {
  it('is a stub until the 0.15.0 stop', async () => {
    const h = createFreeAgentChecks()
    expect(h.module.built).toBe(false)
    expect(h.getSetup()).toBeUndefined()
  })
  it('keeps the counts and the plain facts of the project files; no server list, no user-level line', async () => {
    const h = createFreeAgentChecks({ built: true })
    expect(h.module.token).toBeUndefined()
    await h.module.collect!(ctx)
    const s = h.getSetup()!
    expect(s.rows.map((r) => r.kind).sort()).toEqual(['claude.hooks.disabled', 'claude.permissions.bypass', 'mcp.unpinned-package'])
    expect(s.rows.find((r) => r.kind === 'mcp.unpinned-package')).toEqual({ id: 'mcp.unpinned-package|.mcp.json|mcpServers.db', kind: 'mcp.unpinned-package', file: '.mcp.json', key: 'mcpServers.db', value: 'npx mcp-db' })
    expect(s.set.counts).toEqual({ settings: 1, skills: 0, plugins: 0, mcpFiles: 1, instructions: 0 })
    const text = s.lines.join('\n')
    expect(text).toContain('MCP server runs a package with no pinned version')
    expect(text).not.toMatch(/credential|MCP servers:|on this machine|hunter2/)
    expect(setupJson(s, null, 'none').factRows).toHaveLength(3)
  })
})

describe('Free allow-any-shell fact', () => {
  const run = async (settings: unknown) => {
    const h = createFreeAgentChecks({ built: true })
    await h.module.collect!({ root: '/r', mode: 'full' as const, files: [file('.claude/settings.json', JSON.stringify(settings))] })
    return h.getSetup()!
  }
  it('a bare Bash or Bash(*) allow rule is shown in Free; a scoped rule is not', async () => {
    const s = await run({ permissions: { allow: ['Bash(*)', 'Read'] } })
    expect(s.rows.map((r) => [r.kind, r.value])).toEqual([['claude.permissions.allow-all', 'Bash']])
    expect(s.lines.join('\n')).toContain('allow every use of a tool')
    expect((await run({ permissions: { allow: ['Bash(git status)'] } })).rows).toEqual([])
  })
  it('every plain fact is shown in Free: the code holds no plan map, Pro detail comes only from served rows', async () => {
    expect((await run({ permissions: { defaultMode: 'bypassPermissions' } })).rows.map((r) => r.kind)).toEqual(['claude.permissions.bypass'])
  })
})

describe('Pro inventory facts', () => {
  it('shows every fact, never a secret value, and the facts are part of the compared set', async () => {
    const h = createAgentInventory({ built: true })
    await h.module.collect!(ctx)
    const s = h.getSetup([], [])!
    expect(s.rows.map((r) => [r.kind]).sort()).toEqual([
      ['claude.hooks.disabled'], ['claude.permissions.bypass'], ['mcp.unpinned-package'],
    ])
    expect(JSON.stringify(s)).not.toContain('hunter2')
    expect(s.set.facts.filter((f) => f.key.startsWith('fact|'))).toHaveLength(3)
  })
  it('a changed fact shows in the change line input (key moves with the value)', async () => {
    const a = createAgentInventory({ built: true })
    await a.module.collect!(ctx)
    const b = createAgentInventory({ built: true })
    await b.module.collect!({ ...ctx, files: [file('.mcp.json', MCP), file('.claude/settings.json', '{}')] })
    const before = new Set(a.getSetup([], [])!.set.facts.map((f) => f.key))
    const gone = b.getSetup([], [])!.set.facts.filter((f) => !before.has(f.key))
    expect(gone).toEqual([])
    expect(a.getSetup([], [])!.set.facts.length).toBeGreaterThan(b.getSetup([], [])!.set.facts.length)
  })
  it('facts add no finding and no blocking input: the setup has rows and lines only', async () => {
    const h = createAgentInventory({ built: true })
    await h.module.collect!(ctx)
    const s = h.getSetup([], [])!
    expect(Object.keys(s).sort()).toEqual(['lines', 'partial', 'rows', 'set'])
  })
})

describe('SARIF', () => {
  const result = { findings: [], riskScore: { score: 0, level: 'low' }, filesScanned: 1, timestamp: 't', policyUsed: 'p' } as unknown as ScanResult
  it('carries agent facts as notes, never as results', () => {
    const log = toSarif(result, null, [{ kind: 'claude.hooks.disabled', file: '.claude/settings.json', key: 'disableAllHooks', value: 'true' }])
    expect(log.runs[0].results).toEqual([])
    const n = log.runs[0].invocations![0].toolExecutionNotifications
    expect(n).toHaveLength(1)
    expect(n[0].level).toBe('note')
    expect(n[0].message.text).toContain('claude.hooks.disabled')
  })
  it('without facts the log is as before', () => {
    expect(toSarif(result, null).runs[0].invocations).toBeUndefined()
    expect(toSarif(result, 'Pro rules did not run').runs[0].invocations![0].toolExecutionNotifications[0].level).toBe('warning')
  })
})
