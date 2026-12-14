/**
 * Served rows that carry an area, a practice and a confidence; rows matched on an agent fact key; and the line for rows past
 * the cap. All ids and keys are made up except the agent fact keys, which are the public fact keys.
 */
import { describe, expect, it } from 'vitest'
import { buildReport, renderSquares, type Report, type SquaresOptions } from '../../../src/modules/report/index.js'
import { freeAgentChecks } from '../../../src/modules/report/free/index.js'
import { base, clearRow, openRow } from './fixtures.js'

const area = (r: Report, id: string) => r.dimensions.find((d) => d.id === id)!
const pro = (open: ReturnType<typeof openRow>[], clear: ReturnType<typeof clearRow>[] = [], overCap?: number) =>
  buildReport(base({ tier: 'pro', rows: { open, clear, skipped: [], ignored: 0, ...(overCap !== undefined ? { overCap } : {}) } }))

describe('a row area', () => {
  it('puts the row in that area, whatever its match', () => {
    // a clear row with no severity is a note and is not counted, so these carry one
    const r = pro([openRow('x-1', { area: 'sandbox' })], [clearRow('x-2', { area: 'subagents', severity: 'low' }), clearRow('x-3', { area: 'plugins', severity: 'low' }), clearRow('x-4', { area: 'startup', severity: 'low' })])
    expect(area(r, 'sandbox')).toMatchObject({ checked: 1, notFollowed: 1 })
    expect(area(r, 'subagents')).toMatchObject({ checked: 1, followed: 1 })
    expect(area(r, 'plugins')).toMatchObject({ checked: 1, followed: 1 })
    // start-up files and instructions are known flaws on the screen
    expect(area(r, 'flaws')).toMatchObject({ checked: 1, followed: 1 })
  })

  it('an agent fact key lands in its own area without an area on the row', () => {
    const before = area(pro([]), 'mcp').checked
    const r = pro([openRow('x-1', { match: { kind: 'fact', key: 'sandbox.write-root-broad' } })], [clearRow('x-2', { match: { kind: 'fact', key: 'mcp.server.count' }, severity: 'low' })])
    expect(area(r, 'sandbox')).toMatchObject({ checked: 1, notFollowed: 1 })
    expect(area(r, 'mcp').checked).toBe(before + 1)
  })
})

describe('a row practice', () => {
  it('rows that share a practice count once', () => {
    const shared = { area: 'sandbox' as const, practice: 'made-up-practice', severity: 'low' as const }
    const r = pro([openRow('x-1', shared)], [clearRow('x-2', shared), clearRow('x-3', { area: 'sandbox', severity: 'low' })])
    expect(area(r, 'sandbox')).toMatchObject({ checked: 2, notFollowed: 1, followed: 1 })
  })
})

describe('a finding headline from a served row', () => {
  const BANNED = /\b(pass|passed|fail|failed|fails|failing|safe|unsafe|verdict|score|grade)\b/i
  it('uses the row title for the finding and its check', () => {
    const r = pro([openRow('x-1', { match: { kind: 'fact', key: 'sandbox-fail-open' }, title: 'The sandbox can be skipped when it cannot start' })])
    expect(r.findings[0]).toMatchObject({ title: 'The sandbox can be skipped when it cannot start', practice: 'The sandbox can be skipped when it cannot start' })
    expect(area(r, 'sandbox').checks.map((c) => c.practice)).toContain('The sandbox can be skipped when it cannot start')
  })
  it('a row with no title gets a plain fallback: never the raw fact key, never a banned report word', () => {
    const r = pro([openRow('x-1', { match: { kind: 'fact', key: 'sandbox-fail-open' }, evidence: 'fact: sandbox-fail-open' }), openRow('x-2', { match: { kind: 'fact', key: 'server-token-typed-in' }, evidence: 'fact: server-token-typed-in' })])
    expect(r.findings.length).toBe(2)
    for (const f of r.findings) {
      expect(f.title).not.toMatch(/fact:|sandbox-fail-open|server-token-typed-in|-/)
      expect(f.title).not.toMatch(BANNED)
      expect(f.practice).toBe(f.title)
    }
  })
  it('a clear row with no title is named in plain words too', () => {
    const r = pro([], [clearRow('x-2', { match: { kind: 'fact', key: 'sandbox-fail-open' }, evidence: 'fact: sandbox-fail-open', severity: 'low' })])
    for (const c of area(r, 'sandbox').checks) {
      expect(c.practice).not.toMatch(/fact:|sandbox-fail-open/)
      expect(c.practice).not.toMatch(BANNED)
    }
  })
  it('a package row with no advisory text keeps the package name', () => {
    const r = pro([openRow('x-1', { match: undefined, packageName: 'made-up-pkg', evidence: 'made-up-pkg 1.0.0' })])
    expect(r.findings[0]?.title).toContain('made-up-pkg')
  })
})

describe('a row confidence', () => {
  it('a key with no confidence is medium, not yet measured, with no number', () => {
    const r = pro([openRow('x-1', { match: { kind: 'fact', key: 'skill.pipe-to-shell' } })])
    expect(r.findings[0]).toMatchObject({ confidenceLevel: 'medium', status: 'not-followed' })
    expect(r.findings[0]).not.toHaveProperty('confidence')
  })
  it('a key takes the confidence the server sent', () => {
    const r = pro([openRow('x-1', { match: { kind: 'fact', key: 'skill.pipe-to-shell' }, confidence: 90 })])
    expect(r.findings[0]).toMatchObject({ confidence: 90, confidenceLevel: 'high', status: 'not-followed' })
  })
})

describe('rows past the cap', () => {
  const opts: SquaresOptions = { columns: 100, rows: 40, color: false, unicode: true, tier: 'pro', found: [], header: { agents: ['Claude Code'], project: '~/code/demo', when: '13 Dec 09:12' } }
  const screen = (r: Report): string => renderSquares(r, opts).join(' ').replace(/\s+/g, ' ')
  it('are counted and named on the screen', () => {
    const r = pro([openRow('x-1', { area: 'sandbox' })], [], 3)
    expect(r.rows?.overCap).toBe(3)
    // the line may wrap, so spaces are made one
    expect(screen(r)).toContain('3 served rows not read')
  })
  it('say nothing when none were left out', () => {
    expect(screen(pro([openRow('x-1', { area: 'sandbox' })]))).not.toContain('served rows not read')
  })
})

describe('Free checks about one agent', () => {
  it('are left out when that agent is not on this machine', () => {
    const ids = (agents?: string[]) => freeAgentChecks([], agents).map((c) => c.id)
    expect(ids()).toContain('keys.codex-login-file-open')
    expect(ids(['claude-code'])).not.toContain('keys.codex-login-file-open')
    expect(ids(['claude-code'])).toContain('keys.claude-login-file-open')
    expect(ids(['codex'])).not.toContain('keys.claude-login-file-open')
    // a check about any agent stays
    expect(ids([])).toContain('servers.wildcard-approval')
  })
})
