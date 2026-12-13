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
      enc(good({ extra: 1 })),
      enc(good({ id: 'zz-row-bad', status: 'maybe' })),
      enc(good({ id: 'zz-row-ok' })),
      enc(good({ id: 'zz-row-ok' })),
    ]
    const out = loadRows([rule('one', entries)])
    expect(out.rows.map((r) => r.id)).toEqual(['zz-row-ok'])
    expect(out.ignored).toBe(5)
    expect(String(err.mock.calls[0]?.[0])).toContain('ignored 5 served fact rows')
  })
})

describe('validateRow is exactly the row format', () => {
  it('accepts the base row and each optional field', () => {
    expect(validateRow(good())).not.toBeNull()
    expect(validateRow(good({ severity: 'low', when: ['asks'], vendorDoc: { url: 'https://example.com/x', readOn: '2026-12-13', quote: 'Made-up words.' } }))).not.toBeNull()
    expect(validateRow(good({ axis: undefined, match: { kind: 'zz.kind', key: 'k', equals: true } }))).not.toBeNull()
    expect(validateRow(good({ axis: undefined, package: { name: 'zz-pkg', versions: '<1.0.0' }, advisory: { id: 'ZZ-1', text: 'Made-up text.' } }))).not.toBeNull()
  })
  it.each([
    ['unknown key', { extra: true }],
    ['missing status', { status: undefined }],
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
    ['two ways to match', { match: { kind: 'zz.kind' } }],
    ['no way to match', { axis: undefined }],
    ['match with unknown key', { axis: undefined, match: { kind: 'zz.kind', regex: '.*' } }],
    ['package without versions', { axis: undefined, package: { name: 'zz-pkg' } }],
    ['advisory text only escape characters', { advisory: { id: 'ZZ-1', text: '\u001b[31m' }, axis: undefined, match: { kind: 'zz.kind' } }],
  ])('rejects %s', (_name, over) => {
    expect(validateRow(good(over))).toBeNull()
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
})
