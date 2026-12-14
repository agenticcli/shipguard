/** Decoding and checking served rows: fail closed, count what is ignored. Made-up ids and text only. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { decodeRow, loadRows, validateRow, ROW_RULE_PREFIX } from '../../../src/modules/fact-rows/rows.js'

const good = (over: Record<string, unknown> = {}) => ({
  id: 'zz-row-a', agent: 'agent-one', modes: ['manual'], versionScope: { from: null, before: null }, axis: 'runPrograms', status: 'open', fix: 'Made-up fix.', ...over,
})
const enc = (o: unknown): string => Buffer.from(JSON.stringify(o), 'utf8').toString('base64url')
const rule = (slug: string, patterns: string[]) => ({ id: `${ROW_RULE_PREFIX}${slug}`, matcher: { patterns } })

let err: ReturnType<typeof vi.spyOn>
beforeEach(() => { err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true) })
afterEach(() => err.mockRestore())

describe('loadRows', () => {
  it('reads one row per pattern entry, also when the entries come joined by | in one pattern', () => {
    const a = enc(good()); const b = enc(good({ id: 'zz-row-b' })); const c = enc(good({ id: 'zz-row-c' }))
    const out = loadRows([rule('one', [`${a}|${b}`, c])])
    expect(out.rows.map((r) => r.id)).toEqual(['zz-row-a', 'zz-row-b', 'zz-row-c'])
    expect(out.ignored).toBe(0)
    expect(err).not.toHaveBeenCalled()
  })
  it('a UTF-8 text survives the encoding', () => {
    expect(loadRows([rule('one', [enc(good({ fix: 'Use café style: ok' }))])]).rows[0]?.fix).toBe('Use café style: ok')
  })
  it('no served rows, no list rule, no rules: nothing, nothing counted', () => {
    expect(loadRows(undefined)).toEqual({ rows: [], ignored: 0 })
    expect(loadRows([])).toEqual({ rows: [], ignored: 0 })
    expect(loadRows([{ id: 'generic.secrets.zz-other', matcher: { patterns: [enc(good())] } }])).toEqual({ rows: [], ignored: 0 })
  })
  it('bad base64, bad JSON, schema-invalid and duplicate entries are ignored and counted, the good one stays', () => {
    const entries = [
      '!!!not-base64!!!',
      Buffer.from('{ nope', 'utf8').toString('base64url'),
      enc(good({ id: 'zz-row-bad', status: 'maybe' })),
      enc(good({ id: 'zz-row-ok' })),
      enc(good({ id: 'zz-row-ok' })),
    ]
    const out = loadRows([rule('one', entries)])
    expect(out.rows.map((r) => r.id)).toEqual(['zz-row-ok'])
    expect(out.ignored).toBe(4)
    expect(out.overCap).toBeUndefined()
    // The count comes back in the result; this module prints nothing.
    expect(err).not.toHaveBeenCalled()
  })
})

describe('newer rulebooks and the row cap', () => {
  it('an unknown top-level field is dropped and the row kept; it is never read', () => {
    const r = validateRow(good({ extra: 1, zzFuture: { nested: true } }))
    expect(r).not.toBeNull()
    expect(r).not.toHaveProperty('extra')
    expect(r).not.toHaveProperty('zzFuture')
    const out = loadRows([rule('one', [enc(good({ extra: 1 }))])])
    expect(out.rows.map((x) => x.id)).toEqual(['zz-row-a'])
    expect(out.ignored).toBe(0)
  })
  it('area, practice and confidence are kept when well formed', () => {
    expect(validateRow(good({ area: 'mcp', practice: 'zz-practice-1', confidence: 75 }))).toMatchObject({ area: 'mcp', practice: 'zz-practice-1', confidence: 75 })
    expect(validateRow(good({ confidence: 0 }))).toMatchObject({ confidence: 0 })
    expect(validateRow(good({ confidence: 99 }))).toMatchObject({ confidence: 99 })
  })
  it('a title is kept when well formed, cleaned of hidden characters, and a bad one drops the row', () => {
    expect(validateRow(good({ title: 'Made-up plain title' }))).toMatchObject({ title: 'Made-up plain title' })
    expect(validateRow(good({ title: 'Made-up\u001b[31m title‮' }))?.title).toBe('Made-up title')
    expect(validateRow(good({ title: '' }))).toBeNull()
    expect(validateRow(good({ title: 'x'.repeat(200) }))).toBeNull()
    expect(validateRow(good({ title: 5 }))).toBeNull()
    expect(validateRow(good({}))).not.toHaveProperty('title')
  })
  it('a nested unknown field still drops the row (nested shapes stay exact)', () => {
    expect(validateRow(good({ axis: undefined, match: { kind: 'zz.kind', zz: 1 } }))).toBeNull()
  })
  it('loads 300 rows (above the old cap of 200)', () => {
    const entries = Array.from({ length: 300 }, (_, n) => enc(good({ id: `zz-row-${n}` })))
    const out = loadRows([rule('many', entries)])
    expect(out.rows).toHaveLength(300)
    expect(out.ignored).toBe(0)
    expect(out.overCap).toBeUndefined()
  })
  it('rows past the cap are counted as ignored and as over cap', () => {
    const entries = Array.from({ length: 2003 }, (_, n) => enc(good({ id: `zz-row-${n}` })))
    const out = loadRows([rule('too-many', entries)])
    expect(out.rows).toHaveLength(2000)
    expect(out.ignored).toBe(3)
    expect(out.overCap).toBe(3)
  })
})

describe('validateRow is exactly the row format', () => {
  it('accepts the base row and each optional field', () => {
    expect(validateRow(good())).not.toBeNull()
    expect(validateRow(good({ severity: 'low', when: ['asks'], vendorDoc: { url: 'https://example.com/x', readOn: '2026-12-13', quote: 'Made-up words.' } }))).not.toBeNull()
    expect(validateRow(good({ axis: undefined, match: { kind: 'zz.kind', key: 'k', equals: true } }))).not.toBeNull()
    expect(validateRow(good({ axis: undefined, package: { name: 'zz-pkg', versions: '<1.0.0' }, advisory: { id: 'ZZ-1', text: 'Made-up text.' } }))).not.toBeNull()
  })
  it('an axis together with a match is one row (both must hold), with or without `when`; a lone `when` on a match row is not', () => {
    const both = validateRow(good({ match: { kind: 'zz.kind', key: 'k', equals: 'present' } }))
    expect(both).toMatchObject({ axis: 'runPrograms', match: { kind: 'zz.kind', key: 'k', equals: 'present' } })
    expect(validateRow(good({ when: ['silent', 'asks'], match: { kind: 'zz.kind' } }))).toMatchObject({ axis: 'runPrograms', when: ['silent', 'asks'], match: { kind: 'zz.kind' } })
    expect(validateRow(good({ axis: undefined, when: ['silent'], match: { kind: 'zz.kind' } }))).toBeNull()
  })
  it('loadRows keeps an axis+match row and still counts the other mixes as ignored', () => {
    const entries = [
      enc(good({ id: 'zz-both', match: { kind: 'zz.kind' } })),
      enc(good({ id: 'zz-axis-pkg', package: { name: 'zz-pkg', versions: '<1.0.0' } })),
      enc(good({ id: 'zz-all-three', match: { kind: 'zz.kind' }, package: { name: 'zz-pkg', versions: '<1.0.0' } })),
    ].join('|')
    const out = loadRows([{ id: 'sgmod-fact-rows.rows.x', matcher: { patterns: [entries] } }])
    expect(out.rows.map((r) => r.id)).toEqual(['zz-both'])
    expect(out.ignored).toBe(2)
  })
  it.each([
    ['bad status', { status: 'maybe' }],
    ['area not a short lower-case word', { area: 'Agent Permissions' }],
    ['confidence 100 (a measure is never 100)', { confidence: 100 }],
    ['confidence above 100', { confidence: 101 }],
    ['confidence not whole', { confidence: 75.5 }],
    ['confidence below zero', { confidence: -1 }],
    ['practice empty', { practice: '' }],
    ['bad axis', { axis: 'everything' }],
    ['bad severity', { severity: 'critical' }],
    ['empty modes', { modes: [] }],
    ['bad agent id', { agent: 'Agent One' }],
    ['version scope without a side', { versionScope: { from: '1.0.0' } }],
    ['bad version', { versionScope: { from: '1.0', before: null } }],
    ['bad cell value in when', { when: ['maybe'] }],
    ['when without axis', { axis: undefined, match: { kind: 'zz.kind' }, when: ['silent'] }],
    ['http doc url', { vendorDoc: { url: 'http://example.com/x', readOn: '2026-12-13' } }],
    ['bad doc date', { vendorDoc: { url: 'https://example.com/x', readOn: 'yesterday' } }],
    ['axis and package', { package: { name: 'zz-pkg', versions: '<1.0.0' } }],
    ['match and package', { axis: undefined, match: { kind: 'zz.kind' }, package: { name: 'zz-pkg', versions: '<1.0.0' } }],
    ['axis, match and package', { match: { kind: 'zz.kind' }, package: { name: 'zz-pkg', versions: '<1.0.0' } }],
    ['when with a package', { axis: undefined, when: ['silent'], package: { name: 'zz-pkg', versions: '<1.0.0' } }],
    ['no way to match', { axis: undefined }],
    ['match with unknown key', { axis: undefined, match: { kind: 'zz.kind', regex: '.*' } }],
    ['package without versions', { axis: undefined, package: { name: 'zz-pkg' } }],
    ['advisory text only escape characters', { advisory: { id: 'ZZ-1', text: '\u001b[31m' }, axis: undefined, match: { kind: 'zz.kind' } }],
  ])('rejects %s', (_name, over) => {
    expect(validateRow(good(over))).toBeNull()
  })
  it('a served row without status is a row: status is optional, the engine works the state out', () => {
    const { status: _s, ...served } = good()
    expect(validateRow(served)?.status).toBeUndefined()
    expect(validateRow(good({ status: 'clear' }))?.status).toBe('clear')
  })
  it('rejects non-objects and oversize entries', () => {
    expect(validateRow(null)).toBeNull()
    expect(validateRow([good()])).toBeNull()
    expect(decodeRow('A'.repeat(9000))).toBeNull()
    expect(decodeRow('')).toBeNull()
  })
  it('cleans served text: escape sequences and links do not reach a screen', () => {
    const r = validateRow(good({ fix: 'Do it \u001b[31mnow\u001b[0m see https://evil.example/x' }))
    expect(r?.fix).not.toMatch(/\u001b|https?:/)
  })
  it('cleans the row id and the advisory id: no escape or control character, no link, never printed raw', () => {
    const r = validateRow(good({ id: 'zz-\u001b[31mrow\u001b[0m-\u202e\u0007x', axis: undefined, package: { name: 'zz-pkg', versions: '<1.0.0' }, advisory: { id: 'ZZ-\u001b]0;title\u0007-1\n\u200b', text: 'Made-up text.' } }))
    expect(r).not.toBeNull()
    expect(`${r?.id}${r?.advisory?.id}`).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e]/)
    expect(r?.id).toBe('zz- row - x')
    expect(r?.advisory?.id).toBe('ZZ- -1')
  })
  it('an id with nothing printable left makes the row ignored', () => {
    expect(validateRow(good({ id: '\u001b[31m\u200b' }))).toBeNull()
    expect(validateRow(good({ axis: undefined, package: { name: 'zz-pkg', versions: '<1.0.0' }, advisory: { id: '\u0007\u0007', text: 'Made-up text.' } }))).toBeNull()
  })
  it.each([
    ['http', 'http://example.com/x'],
    ['javascript', 'javascript:alert(1)'],
    ['file', 'file:///etc/passwd'],
    ['data', 'data:text/plain,x'],
    ['escape character in the url', 'https://example.com/\u001b[31mx'],
    ['newline in the url', 'https://example.com/x\ny'],
    ['space in the url', 'https://example.com/x y'],
    ['bidi override in the url', 'https://example.com/\u202ex'],
    ['zero-width character in the url', 'https://exa\u200bmple.com/x'],
    ['credentials in the url', 'https://user:pw@example.com/x'],
    ['no host', 'https:///x'],
    ['backslash in the url', 'https://example.com\\@evil.example/x'],
  ])('ignores the row for a bad doc url: %s', (_name, url) => {
    expect(validateRow(good({ vendorDoc: { url, readOn: '2026-12-13' } }))).toBeNull()
  })
  it('keeps a plain https doc url exactly as served', () => {
    expect(validateRow(good({ vendorDoc: { url: 'https://example.com/a/b?c=d#e', readOn: '2026-12-13' } }))?.vendorDoc?.url).toBe('https://example.com/a/b?c=d#e')
  })
})
