/**
 * Two areas of their own: "Environment variables" (the env file practices, Free checks and served rows) and "Changes since
 * approval" (served change-class rows: on screen, counted in the rating, kept in --json).
 */
import { describe, expect, it } from 'vitest'
import { buildReport, renderReport, renderSquares, reportJson, type Report } from '../../../src/modules/report/index.js'
import { FREE_AGENT_CHECKS } from '../../../src/modules/report/free/index.js'
import { FACT_CONTRACT } from '../../../src/modules/agent-card/facts/contract.js'
import { base, clearRow, facts, openRow } from './fixtures.js'

const area = (r: Report, id: string) => r.dimensions.find((d) => d.id === id)!
const pro = (open: ReturnType<typeof openRow>[], clear: ReturnType<typeof clearRow>[] = [], skipped: never[] = []) =>
  buildReport(base({ tier: 'pro', rows: { open, clear, skipped, ignored: 0 } }))
const changeRow = (id: string, over = {}) => openRow(id, { match: { kind: 'changeClass', key: 'made-up-class' }, title: `Made-up change ${id}`, ...over })

describe('Environment variables is its own area', () => {
  it('the Free env checks count there, not in Keys within reach', () => {
    const env = FREE_AGENT_CHECKS.filter((c) => c([]).id.startsWith('keys.env-'))
    expect(env.length).toBe(3)
    for (const c of env) expect(c([]).dimension).toBe('env')
    const r = buildReport(base({ localFacts: facts({ facts: [{ kind: 'fact', key: 'env.file-mode-open', value: 'true' }] }) }))
    expect(area(r, 'env')).toMatchObject({ name: 'Environment variables', tier: 'free', notFollowed: 1, notRun: 2 })
    expect(r.findings.find((f) => f.id === 'keys.env-file-mode-open')?.dimension).toBe('env')
    expect(area(r, 'keys').checks.map((c) => c.id)).not.toContain('keys.env-file-mode-open')
  })
  it('every env fact key of the contract belongs to the area', () => {
    const keys = Object.entries(FACT_CONTRACT).filter(([k]) => k.startsWith('env.'))
    expect(keys.length).toBe(18)
    for (const [, e] of keys) expect(e.area).toBe('env')
  })
  it('a served row that names the env area, or matches an env fact, lands there', () => {
    const r = pro([openRow('r1', { area: 'env' }), openRow('r2', { match: { kind: 'fact', key: 'env.envrc-present' } })])
    expect(r.findings.map((f) => f.dimension)).toEqual(['env', 'env'])
    expect(area(r, 'env')).toMatchObject({ notFollowed: 2 })
  })
  it('the screen and the findings file name it', () => {
    const r = buildReport(base({ localFacts: facts({ facts: [{ kind: 'fact', key: 'env.file-mode-open', value: 'true' }] }) }))
    expect(renderReport(r, { columns: 46 }).join('\n')).toContain('Environment variables')
    expect(renderSquares(r, { columns: 100, rows: 30, color: false, unicode: false, tier: 'free' }).join('\n')).toContain('Environment variables')
    expect(reportJson(r).dimensions.map((d) => d.id)).toContain('env')
  })
})

describe('Changes since approval is its own area', () => {
  it('change rows are counted in the rating of their own area', () => {
    const r = pro([changeRow('c1'), changeRow('c2', { match: { kind: 'changeClass', key: 'other-class' } })], [clearRow('c3', { match: { kind: 'changeClass', key: 'third-class' }, severity: 'low', title: 'Made-up change c3' })])
    expect(area(r, 'changes')).toMatchObject({ name: 'Changes since approval', tier: 'pro', checked: 3, followed: 1, notFollowed: 2, rating: 3 })
  })
  it('change rows are shown on the screen, plain and wide', () => {
    const r = pro([changeRow('c1')])
    const plain = renderReport(r, { columns: 46 }).join(' ').replace(/\s+/g, ' ')
    expect(plain).toContain('Changes since approval')
    expect(plain).toContain('Made-up change c1')
    const wide = renderSquares(r, { columns: 100, rows: 40, color: false, unicode: false, tier: 'pro' }).join('\n')
    expect(wide).toContain('Changes since approval')
    expect(wide).toContain('Made-up change c1')
  })
  it('they are kept in --json: the area, its counts and the finding', () => {
    const j = reportJson(pro([changeRow('c1')]))
    expect(j.dimensions.find((d) => d.id === 'changes')).toMatchObject({ checked: 1, notFollowed: 1, rating: 0 })
    expect(j.findings.find((f) => f.id === 'c1')).toMatchObject({ dimension: 'changes', status: 'not-followed' })
  })
  it('a Free report has no changes area; its own one-line count stays', () => {
    const r = buildReport(base({ changes: { state: 'quiet', approvedAt: 'x', headlines: [], quiet: { count: 0, items: [] }, cellChanges: [], unchanged: 0, surfaces: 0 } as never }))
    expect(r.dimensions.map((d) => d.id)).not.toContain('changes')
    expect(r.changes).toEqual({ state: 'quiet', headlines: 0, quiet: 0 })
  })
  it('change rows that were not read (no approved setup) are not checked, not followed', () => {
    const r = pro([], [], [{ id: 'c9', agent: 'claude', reason: 'fact not read', severity: 'medium', match: { kind: 'changeClass', key: 'k' } }] as never)
    expect(area(r, 'changes')).toMatchObject({ checked: 0, notRun: 1, rating: null })
  })
})
