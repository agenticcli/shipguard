/** The row engine: served rows in, matches out. Every id and text here is made up. */
import { describe, expect, it } from 'vitest'
import { evaluateRows, evaluateServedRows, inRange, inScope, NOT_APPLICABLE_REASONS, SKIP_REASONS, type LocalFacts, type PlainFact, type ReachAgent } from '../../../src/modules/fact-rows/engine.js'
import { validateRow, type FactRow } from '../../../src/modules/fact-rows/rows.js'

type Cell = ReachAgent['axes']['runPrograms']
type CellValueList = Array<NonNullable<Cell['value']>> | undefined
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
    expect(evaluateRows([row()], local([agent({ run: cell(null, false) })]))).toMatchObject({ open: [], clear: [] })
  })
  it('mode and version scope: other mode, out-of-range or unknown version, unknown mode apply nothing', () => {
    const scoped = row({ versionScope: { from: '1.5.0', before: '2.5.0' } })
    expect(evaluateRows([scoped], local([agent()])).open).toHaveLength(1)
    expect(evaluateRows([scoped], local([agent({ mode: 'auto' })]))).toMatchObject({ open: [], clear: [] })
    expect(evaluateRows([scoped], local([agent({ version: '2.5.0' })]))).toMatchObject({ open: [], clear: [] })
    expect(evaluateRows([scoped], local([agent({ version: '1.4.9' })]))).toMatchObject({ open: [], clear: [] })
    expect(evaluateRows([scoped], local([agent({ version: null })]))).toMatchObject({ open: [], clear: [] })
    expect(evaluateRows([row()], local([agent({ mode: null })]))).toMatchObject({ open: [], clear: [] })
    expect(evaluateRows([row({ modes: ['any'] })], local([agent({ mode: null, version: null })])).open).toHaveLength(1)
  })
  it('a row for an agent that is not on the machine applies nothing', () => {
    expect(evaluateRows([row({ agent: 'agent-two' })], local([agent()]))).toMatchObject({ open: [], clear: [] })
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
  it('a package row is clear only when the package is on the machine with a read version outside the range', () => {
    const p = row({ id: 'zz-row-p', axis: undefined, fix: undefined, modes: ['any'], package: { name: 'zz-pkg', versions: '>=0.0.5 <0.1.16' } })
    const run = (pk: Array<{ name: string; version: string | null }>) => evaluateRows([p], local([], { packages: pk }))
    expect(run([{ name: 'zz-pkg', version: '0.1.16' }])).toMatchObject({ open: [], clear: [{ id: 'zz-row-p', status: 'clear', evidence: 'zz-pkg@0.1.16' }] })
    expect(run([{ name: 'zz-pkg', version: '0.1.16' }, { name: 'zz-pkg', version: '0.1.0' }]).clear).toEqual([])
    expect(run([{ name: 'zz-pkg', version: '0.1.16' }, { name: 'zz-pkg', version: null }])).toMatchObject({ open: [], clear: [] })
    expect(run([{ name: 'zz-pkg', version: null }])).toMatchObject({ open: [], clear: [] })
    expect(run([{ name: 'zz-pkg', version: '1.0.0-beta' }])).toMatchObject({ open: [], clear: [] })
    expect(run([{ name: 'zz-pkg-other', version: '0.1.16' }])).toMatchObject({ open: [], clear: [] })
    expect(run([])).toMatchObject({ open: [], clear: [] })
  })
  it('a package row with a range that cannot be read is never clear', () => {
    const p = row({ id: 'zz-row-p', axis: undefined, fix: undefined, modes: ['any'], package: { name: 'zz-pkg', versions: '^1.0.0' } })
    expect(evaluateRows([p], local([], { packages: [{ name: 'zz-pkg', version: '1.2.3' }] }))).toMatchObject({ open: [], clear: [] })
  })
  it('a match row is clear only when the exact kind and key were read and hold another value; no fact read is not clear', () => {
    const base = { id: 'zz-row-f', agent: 'agent-one', modes: ['any'], versionScope: { from: null, before: null }, severity: 'medium', axis: undefined, fix: undefined }
    const run = (m: Record<string, unknown>, facts: PlainFact[]) => evaluateRows([row({ ...base, match: m })], local([agent()], { facts }))
    expect(run({ kind: 'zz.kind', key: 'k', equals: 'present' }, [{ kind: 'zz.kind', key: 'k', value: 'absent' }])).toMatchObject({ open: [], clear: [{ id: 'zz-row-f', status: 'clear', evidence: 'zz.kind: k' }] })
    expect(run({ kind: 'zz.kind', key: 'k', equals: 'present' }, [])).toMatchObject({ open: [], clear: [] })
    expect(run({ kind: 'zz.kind', key: 'k', equals: 'present' }, [{ kind: 'zz.kind', key: 'other', value: 'absent' }])).toMatchObject({ open: [], clear: [] })
    expect(run({ kind: 'zz.kind', equals: 'present' }, [{ kind: 'zz.kind', key: 'k', value: 'absent' }])).toMatchObject({ open: [], clear: [] })
    expect(run({ kind: 'zz.kind', key: 'k' }, [{ kind: 'zz.kind', key: 'k', value: 'absent' }]).open).toHaveLength(1)
  })
  it('a served row without status still fires on a matching axis cell', () => {
    const { status: _s, ...served } = { id: 'zz-row-a', agent: 'agent-one', modes: ['manual'], versionScope: { from: null, before: null }, axis: 'runPrograms', status: 'open' }
    const r = validateRow(served)!
    expect(evaluateRows([r], local([agent()])).open).toMatchObject([{ id: 'zz-row-a', status: 'open' }])
  })
})

describe('axis and match together: both must hold', () => {
  const M = { kind: 'zz.kind', key: 'k', equals: 'present' }
  const holds: PlainFact[] = [{ kind: 'zz.kind', key: 'k', value: 'present' }]
  const other: PlainFact[] = [{ kind: 'zz.kind', key: 'k', value: 'absent' }]
  const otherKey: PlainFact[] = [{ kind: 'zz.kind', key: 'elsewhere', value: 'absent' }]
  type State = 'open' | 'clear' | 'neither'
  const run = (r: FactRow, run: Cell, facts: PlainFact[], ag: ReachAgent = agent({ run })): State => {
    const out = evaluateRows([r], local([ag], { facts }))
    return out.open.length === 1 && out.clear.length === 0 ? 'open' : out.clear.length === 1 && out.open.length === 0 ? 'clear' : out.open.length + out.clear.length === 0 ? 'neither' : (() => { throw new Error('row in both lists') })()
  }
  it.each<[string, Cell, PlainFact[], State]>([
    ['both hold', cell('silent'), holds, 'open'],
    ['only the axis holds, the fact has another value', cell('silent'), other, 'clear'],
    ['only the axis holds, the fact was not read', cell('silent'), [], 'neither'],
    ['only the axis holds, another key was read', cell('silent'), otherKey, 'neither'],
    ['only the fact holds', cell('asks'), holds, 'clear'],
    ['neither holds', cell('asks'), other, 'clear'],
    ['axis does not hold, fact not read', cell('asks'), [], 'clear'],
    ['axis not read, the fact holds', cell(null, false), holds, 'neither'],
    ['axis not read, the fact was not read', cell(null, false), [], 'neither'],
    ['axis not read, the fact has another value', cell(null, false), other, 'clear'],
    ['axis judged but no value, the fact holds', cell(null, true), holds, 'neither'],
  ])('%s', (_name, c, facts, want) => {
    expect(run(row({ match: M }), c, facts)).toBe(want)
  })
  it('open carries both pieces of evidence; clear names the side that was proven false', () => {
    const open = evaluateRows([row({ match: M })], local([agent()], { facts: holds })).open[0]!
    expect(open).toMatchObject({ id: 'zz-row-a', status: 'open', axis: 'runPrograms', evidence: 'agent-one runPrograms: silent; zz.kind: k' })
    expect(evaluateRows([row({ match: M })], local([agent()], { facts: other })).clear[0]!.evidence).toBe('zz.kind: k')
    expect(evaluateRows([row({ match: M })], local([agent({ run: cell('asks') })], { facts: holds })).clear[0]!.evidence).toBe('agent-one runPrograms: asks')
  })
  it('a match with no key or no equals is never proven false by a missing fact; the axis can still clear it', () => {
    const kindOnly = row({ match: { kind: 'zz.kind' } })
    expect(run(kindOnly, cell('silent'), holds)).toBe('open')
    expect(run(kindOnly, cell('silent'), [])).toBe('neither')
    expect(run(kindOnly, cell('silent'), other)).toBe('open')
    expect(run(kindOnly, cell('asks'), [])).toBe('clear')
    expect(run(row({ match: { kind: 'zz.kind', key: 'k' } }), cell('silent'), [])).toBe('neither')
  })
  // The `when` narrowing: a row with a narrowing set fires only for the listed cell values, whatever the fact says.
  it.each<[string, CellValueList, Cell, State]>([
    ['default (silent) and a silent cell', undefined, cell('silent'), 'open'],
    ['default (silent) and an asks cell', undefined, cell('asks'), 'clear'],
    ['when asks and an asks cell', ['asks'], cell('asks'), 'open'],
    ['when asks and a silent cell: narrowed away', ['asks'], cell('silent'), 'clear'],
    ['when silent+asks and an asks cell', ['silent', 'asks'], cell('asks'), 'open'],
    ['when a model decides and a model-decides cell', ['a model decides'], cell('a model decides'), 'open'],
    ['when a model decides and a none cell: narrowed away', ['a model decides'], cell('none'), 'clear'],
    ['when asks and an unread cell', ['asks'], cell(null, false), 'neither'],
  ])('when: %s (the fact holds)', (_name, when, c, want) => {
    expect(run(row({ match: M, ...(when && { when }) }), c, holds)).toBe(want)
  })
  it('mode, version scope and a missing agent apply nothing, as for any axis row', () => {
    const r = row({ match: M, versionScope: { from: '1.5.0', before: '2.5.0' } })
    expect(run(r, cell('silent'), holds)).toBe('open')
    expect(run(r, cell('silent'), holds, agent({ mode: 'auto' }))).toBe('neither')
    expect(run(r, cell('silent'), holds, agent({ version: '2.5.0' }))).toBe('neither')
    expect(run(r, cell('silent'), holds, agent({ version: null }))).toBe('neither')
    expect(run(r, cell('silent'), holds, agent({ id: 'agent-two' }))).toBe('neither')
    expect(run(row({ match: M, agent: 'agent-two' }), cell('silent'), holds)).toBe('neither')
  })
  it('the same input gives the same output and the input is not changed', () => {
    const l = local([agent()], { facts: holds })
    const before = JSON.stringify(l)
    const rows = [row({ match: M })]
    expect(JSON.stringify(evaluateRows(rows, l))).toBe(JSON.stringify(evaluateRows(rows, l)))
    expect(JSON.stringify(l)).toBe(before)
  })
  it('served as an entry, an axis+match row loads and fires; an axis+package row is ignored', () => {
    const enc = (o: unknown): string => Buffer.from(JSON.stringify(o), 'utf8').toString('base64url')
    const base = { agent: 'agent-one', modes: ['manual'], versionScope: { from: null, before: null }, axis: 'runPrograms' }
    const rules = [{ id: 'sgmod-fact-rows.rows.x', matcher: { patterns: [`${enc({ ...base, id: 'zz-both', match: M })}|${enc({ ...base, id: 'zz-bad', package: { name: 'zz-pkg', versions: '<1.0.0' } })}`] } }]
    const out = evaluateServedRows(rules, local([agent()], { facts: holds }))
    expect(out.open.map((m) => m.id)).toEqual(['zz-both'])
    expect(out.ignored).toBe(1)
  })
})

describe('determinism and zero rows', () => {
  it('zero rows give an empty result', () => {
    expect(evaluateRows([], local([agent()]))).toMatchObject({ open: [], clear: [] })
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
    expect(evaluateServedRows(undefined, { agents: [], facts: [], packages: [] })).toEqual({ open: [], clear: [], skipped: [], ignored: 0 })
  })
  it('a bad entry is counted, not applied', () => {
    const r = evaluateServedRows([{ id: 'sgmod-fact-rows.rows.x', matcher: { patterns: ['!!!'] } }], { agents: [], facts: [], packages: [] })
    expect(r).toEqual({ open: [], clear: [], skipped: [], ignored: 1 })
  })
})

describe('skipped: a row that cannot be judged is returned with a fixed reason, never dropped', () => {
  const skipped = (r: FactRow, l: LocalFacts) => evaluateRows([r], l).skipped.map((s) => s.reason)
  const pkgRow = (versions = '>=0.0.5 <0.1.16') => row({ id: 'zz-row-p', axis: undefined, fix: undefined, modes: ['any'], package: { name: 'zz-pkg', versions } })
  it('an unread cell, an unread mode or version, a missing agent and an unread fact each give one reason', () => {
    expect(skipped(row(), local([agent({ run: cell(null, false) })]))).toEqual(['fact not read'])
    expect(skipped(row(), local([agent({ mode: null })]))).toEqual(['mode not read'])
    expect(skipped(row({ versionScope: { from: '1.0.0', before: null } }), local([agent({ version: null })]))).toEqual(['version not read'])
    expect(skipped(row({ agent: 'agent-two' }), local([agent()]))).toEqual(['agent not found'])
    expect(skipped(row({ id: 'zz-f', axis: undefined, fix: undefined, modes: ['any'], match: { kind: 'zz.kind', key: 'k', equals: 'x' } }), local([agent()]))).toEqual(['fact not read'])
  })
  it('a row written for another mode or version, and a package that is not installed, are out of scope', () => {
    expect(skipped(row(), local([agent({ mode: 'auto' })]))).toEqual(['out of scope'])
    expect(skipped(row({ versionScope: { from: '3.0.0', before: null } }), local([agent()]))).toEqual(['out of scope'])
    expect(skipped(pkgRow(), local([]))).toEqual(['out of scope'])
    expect(NOT_APPLICABLE_REASONS).toEqual(['agent not found', 'out of scope'])
  })
  it('a package with an unread version or an unreadable range is a gap, not out of scope', () => {
    expect(skipped(pkgRow(), local([], { packages: [{ name: 'zz-pkg', version: null }] }))).toEqual(['fact not read'])
    expect(skipped(pkgRow('^1.0.0'), local([], { packages: [{ name: 'zz-pkg', version: '1.2.3' }] }))).toEqual(['fact not read'])
  })
  it('skipped rows carry their id, agent and shape, and nothing is a match', () => {
    const out = evaluateRows([row({ severity: 'low' })], local([agent({ run: cell(null, false) })]))
    expect(out).toEqual({ open: [], clear: [], skipped: [{ id: 'zz-row-a', agent: 'agent-one', axis: 'runPrograms', severity: 'low', reason: 'fact not read' }] })
  })
  it('nothing vanishes: open + clear + skipped + ignored equals the entries served', () => {
    const enc = (o: unknown): string => Buffer.from(JSON.stringify(o), 'utf8').toString('base64url')
    const b = { agent: 'agent-one', modes: ['manual'], versionScope: { from: null, before: null }, axis: 'runPrograms' }
    const entries = [
      enc({ ...b, id: 'zz-open' }), // silent cell: open
      enc({ ...b, id: 'zz-clear', when: ['asks'] }), // silent cell, narrowed away: clear
      enc({ ...b, id: 'zz-skip-agent', agent: 'agent-two' }), // agent missing: skipped
      enc({ ...b, id: 'zz-skip-fact', axis: 'network', when: ['asks'], modes: ['manual'], versionScope: { from: '9.0.0', before: null } }), // out of scope: skipped
      enc({ id: 'zz-pkg', agent: 'agent-one', modes: ['any'], versionScope: { from: null, before: null }, package: { name: 'zz-pkg', versions: '<1.0.0' } }), // not installed: skipped
      '!!!', // not a row: ignored
      enc({ nonsense: true }), // not a row: ignored
    ]
    const rules = [{ id: 'sgmod-fact-rows.rows.x', matcher: { patterns: [entries.join('|')] } }]
    const out = evaluateServedRows(rules, local([agent()]))
    expect(out.open.map((m) => m.id)).toEqual(['zz-open'])
    expect(out.clear.map((m) => m.id)).toEqual(['zz-clear'])
    expect(out.skipped.map((m) => m.id)).toEqual(['zz-skip-agent', 'zz-skip-fact', 'zz-pkg'])
    expect(out.ignored).toBe(2)
    expect(out.open.length + out.clear.length + out.skipped.length + out.ignored).toBe(entries.length)
  })
  it('every returned reason is one of the fixed words', () => {
    const rows = [row(), row({ id: 'zz-b', agent: 'agent-two' }), pkgRow()]
    const out = evaluateRows(rows, local([agent({ mode: null })]))
    for (const s of out.skipped) expect(SKIP_REASONS).toContain(s.reason)
    expect(out.open.length + out.clear.length + out.skipped.length).toBe(rows.length)
  })
})
