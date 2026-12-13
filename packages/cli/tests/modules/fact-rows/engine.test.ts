/** The row engine: served rows in, matches out. Every id and text here is made up. */
import { describe, expect, it } from 'vitest'
import { evaluateRows, evaluateServedRows, inRange, inScope, type LocalFacts, type ReachAgent } from '../../../src/modules/fact-rows/engine.js'
import { validateRow, type FactRow } from '../../../src/modules/fact-rows/rows.js'

type Cell = ReachAgent['axes']['runPrograms']
const cell = (value: Cell['value'], judged = true): Cell => ({ value, judged })
const agent = (over: { id?: string; version?: string | null; mode?: string | null; run?: Cell } = {}): ReachAgent => ({
  id: over.id ?? 'agent-one',
  version: { value: over.version === undefined ? '2.0.0' : over.version },
  mode: { value: over.mode === undefined ? 'manual' : over.mode },
  axes: { runPrograms: over.run ?? cell('silent'), writeOutsideProject: cell('asks'), network: cell('asks'), readKeyFiles: cell('none') },
})
const local = (agents: ReachAgent[], extra: Partial<LocalFacts> = {}): LocalFacts => ({ agents, facts: [], packages: [], ...extra })
const row = (over: Record<string, unknown> = {}): FactRow => {
  const r = validateRow({ id: 'zz-row-a', agent: 'agent-one', modes: ['manual'], versionScope: { from: null, before: null }, axis: 'runPrograms', status: 'open', severity: 'high', fix: 'Made-up fix text.', ...over })
  if (!r) throw new Error('fixture row is invalid')
  return r
}

describe('axis rows', () => {
  it('fires on a silent cell and returns severity, fix and vendor words', () => {
    const r = row({ vendorDoc: { url: 'https://example.com/doc', readOn: '2026-12-13', quote: 'Made-up vendor words.' } })
    const out = evaluateRows([r], local([agent()]))
    expect(out.open).toHaveLength(1)
    expect(out.open[0]).toMatchObject({ id: 'zz-row-a', status: 'open', axis: 'runPrograms', severity: 'high', fix: 'Made-up fix text.', vendorDoc: { quote: 'Made-up vendor words.' } })
    expect(out.clear).toEqual([])
  })
  it('a cell that is not in `when` is clear, not open; the default is silent only', () => {
    expect(evaluateRows([row()], local([agent({ run: cell('asks') })]))).toMatchObject({ open: [], clear: [{ id: 'zz-row-a', status: 'clear' }] })
    expect(evaluateRows([row()], local([agent({ run: cell('a model decides') })])).open).toEqual([])
    expect(evaluateRows([row({ when: ['silent', 'a model decides'] })], local([agent({ run: cell('a model decides') })])).open).toHaveLength(1)
  })
  it('a cell that is not judged never matches and never counts as clear', () => {
    expect(evaluateRows([row()], local([agent({ run: cell(null, false) })]))).toEqual({ open: [], clear: [] })
  })
  it('mode and version scope: other mode, out-of-range or unknown version, unknown mode apply nothing', () => {
    const scoped = row({ versionScope: { from: '1.5.0', before: '2.5.0' } })
    expect(evaluateRows([scoped], local([agent()])).open).toHaveLength(1)
    expect(evaluateRows([scoped], local([agent({ mode: 'auto' })]))).toEqual({ open: [], clear: [] })
    expect(evaluateRows([scoped], local([agent({ version: '2.5.0' })]))).toEqual({ open: [], clear: [] })
    expect(evaluateRows([scoped], local([agent({ version: '1.4.9' })]))).toEqual({ open: [], clear: [] })
    expect(evaluateRows([scoped], local([agent({ version: null })]))).toEqual({ open: [], clear: [] })
    expect(evaluateRows([row()], local([agent({ mode: null })]))).toEqual({ open: [], clear: [] })
    expect(evaluateRows([row({ modes: ['any'] })], local([agent({ mode: null, version: null })])).open).toHaveLength(1)
  })
  it('a row for an agent that is not on the machine applies nothing', () => {
    expect(evaluateRows([row({ agent: 'agent-two' })], local([agent()]))).toEqual({ open: [], clear: [] })
  })
})

describe('plain fact and package rows', () => {
  const fact = { kind: 'zz.kind', key: 'servers.one.token', value: 'present' }
  it('a match row fires on kind, key and equals, and on no other fact', () => {
    const base = { id: 'zz-row-f', agent: 'agent-one', modes: ['any'], versionScope: { from: null, before: null }, status: 'open', severity: 'medium' }
    const hit = (m: Record<string, unknown>) => evaluateRows([row({ ...base, axis: undefined, fix: undefined, match: m })], local([agent()], { facts: [fact] })).open.length
    expect(hit({ kind: 'zz.kind' })).toBe(1)
    expect(hit({ kind: 'zz.kind', key: 'servers.one.token', equals: 'present' })).toBe(1)
    expect(hit({ kind: 'zz.kind', key: 'other' })).toBe(0)
    expect(hit({ kind: 'zz.kind', equals: 'absent' })).toBe(0)
    expect(hit({ kind: 'zz.other' })).toBe(0)
  })
  it('a package row fires on the exact name inside the range and carries its advisory text', () => {
    const p = row({ id: 'zz-row-p', axis: undefined, fix: undefined, modes: ['any'], package: { name: 'zz-pkg', versions: '>=0.0.5 <0.1.16' }, advisory: { id: 'ZZ-0001', text: 'Made-up advisory text.' } })
    const run = (name: string, version: string | null) => evaluateRows([p], local([], { packages: [{ name, version }] })).open
    expect(run('zz-pkg', '0.1.15')[0]).toMatchObject({ id: 'zz-row-p', advisory: { id: 'ZZ-0001', text: 'Made-up advisory text.' }, evidence: 'zz-pkg@0.1.15' })
    expect(run('zz-pkg', '0.1.16')).toEqual([])
    expect(run('zz-pkg', '0.0.4')).toEqual([])
    expect(run('zz-pkg', null)).toEqual([])
    expect(run('zz-pkg-other', '0.1.0')).toEqual([])
  })
})

describe('determinism and zero rows', () => {
  it('zero rows give an empty result', () => {
    expect(evaluateRows([], local([agent()]))).toEqual({ open: [], clear: [] })
  })
  it('the same input gives the same output', () => {
    const rows = [row(), row({ id: 'zz-row-b', fix: 'Another made-up fix.' })]
    const l = local([agent()])
    expect(JSON.stringify(evaluateRows(rows, l))).toBe(JSON.stringify(evaluateRows(rows, l)))
  })
})

describe('ranges', () => {
  it('and, or, bare and bad ranges', () => {
    expect(inRange('1.2.3', '>=1.0.0 <2.0.0')).toBe(true)
    expect(inRange('2.0.0', '>=1.0.0 <2.0.0')).toBe(false)
    expect(inRange('3.0.0', '<1.0.0 || >=3.0.0')).toBe(true)
    expect(inRange('1.0.0', '1.0.0')).toBe(true)
    expect(inRange('1.0.0', '^1.0.0')).toBe(false)
    expect(inRange('1.0.0-beta', '>=1.0.0')).toBe(false)
    expect(inRange('1.0.0', '')).toBe(false)
  })
  it('scope bounds: from is inclusive, before is exclusive', () => {
    expect(inScope('1.0.0', { from: '1.0.0', before: '2.0.0' })).toBe(true)
    expect(inScope('2.0.0', { from: '1.0.0', before: '2.0.0' })).toBe(false)
    expect(inScope(null, { from: null, before: null })).toBe(true)
  })
})

describe('evaluateServedRows', () => {
  it('no served rules: empty result, nothing ignored', () => {
    expect(evaluateServedRows(undefined, { agents: [], facts: [], packages: [] })).toEqual({ open: [], clear: [], ignored: 0 })
  })
  it('a bad entry is counted, not applied', () => {
    const r = evaluateServedRows([{ id: 'sgmod-fact-rows.rows.x', matcher: { patterns: ['!!!'] } }], { agents: [], facts: [], packages: [] })
    expect(r).toEqual({ open: [], clear: [], ignored: 1 })
  })
})
