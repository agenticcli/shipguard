/**
 * Confidence: a percent is the one-sided 95% Wilson lower bound of correct over verified examples, never 100. Words:
 * high from 75, medium 50 to 74, low under 50. Nothing measured is "medium (not yet measured)" with no number and is counted.
 * Free checks read a data file shipped in the package; served rows carry an optional `confidence` field (0 to 99).
 * A low served row is listed and not counted in its area's rating; a low Free check is counted.
 */
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { buildReport, renderReport, renderSquares, type Report } from '../../../src/modules/report/index.js'
import { confidenceOf, confidenceText, levelOf, wilsonPercent } from '../../../src/modules/report/confidence.js'
import { parseLevels, SHIPPED_LEVELS } from '../../../src/modules/report/levels.js'
import { validateRow } from '../../../src/modules/fact-rows/rows.js'
import { codeChecks } from '../../../src/modules/report/checks.js'
import { FREE_AGENT_CHECKS } from '../../../src/modules/report/free/index.js'
import { agent, base, facts, keyFile, openRow, servers } from './fixtures.js'

const area = (r: Report, id: string) => r.dimensions.find((d) => d.id === id)!
const badServer = servers({ servers: [{ name: 'made-up', versionNotFixed: true, launchUnknown: false, tokenTypedIn: false }] })
// No measure given: these cases are about a check nobody measured (the shipped file is tested on its own below).
const freeInput = () => base({ localFacts: facts({ servers: badServer }), options: { levels: {} } })

describe('the Wilson lower bound', () => {
  it.each([[5, 5, 65], [8, 8, 75], [10, 10, 79], [9, 10, 65], [4, 5, 44], [20, 20, 88]])('%i of %i is %i', (correct, n, percent) => {
    expect(wilsonPercent(correct, n)).toBe(percent)
  })
  it('never reaches 100, however many examples', () => {
    expect(wilsonPercent(100000, 100000)).toBe(99)
  })
  it('nothing to measure with no examples or an impossible count', () => {
    expect(wilsonPercent(0, 0)).toBeNull()
    expect(wilsonPercent(6, 5)).toBeNull()
    expect(wilsonPercent(-1, 5)).toBeNull()
    expect(wilsonPercent(1.5, 5)).toBeNull()
  })
})

describe('the words', () => {
  it('high from 75, medium 50 to 74, low under 50', () => {
    expect(levelOf(99)).toBe('high')
    expect(levelOf(75)).toBe('high')
    expect(levelOf(74)).toBe('medium')
    expect(levelOf(50)).toBe('medium')
    expect(levelOf(49)).toBe('low')
    expect(levelOf(0)).toBe('low')
  })
  it('the screen text has the number when it is measured and says so when it is not', () => {
    expect(confidenceText('high', 79)).toBe('high 79%')
    expect(confidenceText('medium')).toBe('medium (not yet measured)')
  })
  it('a source gives a level, a percent and its sample; no source is medium with no number', () => {
    expect(confidenceOf({ correct: 10, n: 10 })).toEqual({ level: 'high', percent: 79, sample: 10 })
    expect(confidenceOf({ percent: 42 })).toEqual({ level: 'low', percent: 42 })
    expect(confidenceOf(undefined)).toEqual({ level: 'medium' })
  })
  it('a source that is not a measure (100, a fraction, a negative) is not measured', () => {
    for (const bad of [{ percent: 100 }, { percent: 42.5 }, { percent: -1 }, { correct: 3, n: 2 }, { correct: 0, n: 0 }]) expect(confidenceOf(bad)).toEqual({ level: 'medium' })
  })
})

describe('the levels file', () => {
  it('keeps well formed entries and drops, with a warning, the ones that are not', () => {
    const warned: string[] = []
    const out = parseLevels({ 'a.one': { correct: 9, n: 10 }, 'a.two': { percent: 61 }, 'a.bad': { percent: 100 }, 'a.worse': 'high', 'a.empty': {} }, (m) => warned.push(m))
    expect(out).toEqual({ 'a.one': { correct: 9, n: 10 }, 'a.two': { percent: 61 } })
    expect(warned.length).toBe(3)
  })
  it('reads the exported shape: counts with percent, level and counted beside them; the counts win when the percent disagrees', () => {
    const warned: string[] = []
    const out = parseLevels({ 'a.one': { correct: 10, n: 10, percent: 79, level: 'high', counted: true }, 'a.two': { correct: 10, n: 10, percent: 90, level: 'high', counted: true } }, (m) => warned.push(m))
    expect(out).toEqual({ 'a.one': { correct: 10, n: 10 }, 'a.two': { correct: 10, n: 10 } })
    expect(warned.length).toBe(1)
  })
  it('a file that is not an object gives no levels and one warning', () => {
    const warned: string[] = []
    expect(parseLevels([1, 2], (m) => warned.push(m))).toEqual({})
    expect(warned.length).toBe(1)
  })
  it('the shipped file holds measured levels: not empty, every entry well formed, no warning when it is read', () => {
    const cli = fileURLToPath(new URL('../../..', import.meta.url))
    const raw = JSON.parse(readFileSync(resolve(cli, 'data/levels.json'), 'utf8')) as Record<string, unknown>
    expect(Object.keys(raw).length).toBeGreaterThan(0)
    const warned: string[] = []
    const parsed = parseLevels(raw, (m) => warned.push(m))
    expect(warned).toEqual([])
    expect(Object.keys(parsed).sort()).toEqual(Object.keys(raw).sort())
    expect(Object.keys(SHIPPED_LEVELS).sort()).toEqual(Object.keys(raw).sort())
    for (const [id, v] of Object.entries(raw)) {
      const e = v as { correct: number; n: number; percent: number; level: string }
      expect(Number.isInteger(e.correct) && Number.isInteger(e.n) && e.n > 0 && e.correct <= e.n, id).toBe(true)
      expect(e.percent, id).toBe(wilsonPercent(e.correct, e.n))
      expect(e.level, id).toBe(levelOf(e.percent))
    }
  })
  it('every id in the shipped file is a Free check or a Free rule', () => {
    const cli = fileURLToPath(new URL('../../..', import.meta.url))
    const raw = JSON.parse(readFileSync(resolve(cli, 'data/levels.json'), 'utf8')) as Record<string, unknown>
    const bundle = JSON.parse(readFileSync(resolve(cli, 'rules/free-bundle.json'), 'utf8')) as { rules: Array<{ id: string }> }
    const known = new Set<string>(bundle.rules.map((r) => r.id))
    for (const c of FREE_AGENT_CHECKS) known.add(c([]).id)
    const agents = [agent(), agent({ id: 'codex', name: 'Codex', runAnything: ['Bash(*)'], mode: 'bypassPermissions', managedLayer: 'not-visible' })]
    const open = servers({
      servers: [{ name: 'made-up', versionNotFixed: true, launchUnknown: true, tokenTypedIn: true }],
      hooks: [{ name: 'h', fetchPipe: true }], approvedWithoutAsking: true, runsOutsideSandbox: true,
    })
    const shown = [base(), base({ localFacts: facts({ agents, servers: open }), keyFiles: { project: [keyFile({ exists: true })], home: [keyFile({ id: 'k2', scope: 'home', exists: true, ownerOnly: true })] } })]
    for (const input of shown) for (const c of codeChecks(input).checks) known.add(c.id)
    for (const id of Object.keys(raw)) expect(known.has(id), id).toBe(true)
  })
  it('a note is never counted: no note id in the shipped file carries counted: true', () => {
    const cli = fileURLToPath(new URL('../../..', import.meta.url))
    const raw = JSON.parse(readFileSync(resolve(cli, 'data/levels.json'), 'utf8')) as Record<string, { counted?: boolean }>
    const agents = [agent(), agent({ id: 'codex', name: 'Codex', managedLayer: 'not-visible' })]
    const open = servers({ servers: [{ name: 's', versionNotFixed: false, launchUnknown: false, tokenTypedIn: false }], runsOutsideSandbox: true })
    const input = base({ localFacts: facts({ agents, servers: open }), keyFiles: { project: [keyFile()], home: [keyFile({ id: 'k2', scope: 'home', exists: true, ownerOnly: true })] } })
    const noteIds = codeChecks(input).checks.filter((c) => c.note === true).map((c) => c.id)
    expect(noteIds).toEqual(expect.arrayContaining(['permissions.policy-layer', 'servers.outside-sandbox', 'keys.home-present']))
    for (const id of noteIds) expect(raw[id]?.counted ?? false, id).toBe(false)
  })
  it('a measured Free check shows its level and number; one nobody measured stays medium and not yet measured', () => {
    const r = buildReport({ ...freeInput(), options: { levels: SHIPPED_LEVELS } })
    const f = r.findings.find((x) => x.id === 'servers.version-not-fixed')!
    expect(f).toMatchObject({ confidenceLevel: 'high', confidence: 79 })
    expect(confidenceText(f.confidenceLevel, f.confidence)).toBe('high 79%')
    expect(confidenceText('medium', undefined)).toBe('medium (not yet measured)')
  })
  it('the file is outside the source folder and is listed in the package files', () => {
    const cli = fileURLToPath(new URL('../../..', import.meta.url))
    const pkg = JSON.parse(readFileSync(resolve(cli, 'package.json'), 'utf8')) as { files: string[] }
    expect(pkg.files).toContain('data')
    expect(existsSync(resolve(cli, 'data/levels.json'))).toBe(true)
  })
})

describe('a served row confidence', () => {
  const good = (over: Record<string, unknown>) => ({ id: 'zz-1', agent: 'claude', modes: ['any'], versionScope: { from: null, before: null }, match: { kind: 'setting', key: 'x' }, ...over })
  it('0 to 99 is read; 100, a fraction and a negative make the row unreadable', () => {
    expect(validateRow(good({ confidence: 0 }))).toMatchObject({ confidence: 0 })
    expect(validateRow(good({ confidence: 99 }))).toMatchObject({ confidence: 99 })
    for (const c of [100, 75.5, -1, '80']) expect(validateRow(good({ confidence: c }))).toBeNull()
  })
  it('absent stays absent', () => {
    expect(validateRow(good({}))).not.toHaveProperty('confidence')
  })
})

describe('counting', () => {
  it('a Free check at low is still counted, and listed with its level and number', () => {
    const r = buildReport({ ...freeInput(), options: { levels: { 'servers.version-not-fixed': { percent: 30 } } } })
    expect(area(r, 'mcp')).toMatchObject({ notFollowed: 1, uncovered: 0 })
    expect(r.findings.find((f) => f.id === 'servers.version-not-fixed')).toMatchObject({ status: 'not-followed', confidenceLevel: 'low', confidence: 30 })
  })
  it('a Pro row at low is listed and not counted: its area rates without it', () => {
    const ok = buildReport(base({ tier: 'pro', rows: { open: [], clear: [openRow('r0', { area: 'sandbox', status: 'clear' })], skipped: [], ignored: 0 } }))
    const r = buildReport(base({ tier: 'pro', rows: { open: [openRow('r1', { area: 'sandbox', confidence: 30 })], clear: [openRow('r0', { area: 'sandbox', status: 'clear', practice: 'other' })], skipped: [], ignored: 0 } }))
    expect(area(ok, 'sandbox')).toMatchObject({ followed: 1, checked: 1, rating: 10 })
    expect(area(r, 'sandbox')).toMatchObject({ followed: 1, notFollowed: 0, uncovered: 1, checked: 1, total: 2, rating: 10 })
    expect(r.findings[0]).toMatchObject({ id: 'r1', status: 'uncovered', confidenceLevel: 'low', confidence: 30 })
  })
  it('a Pro row at medium or high is counted', () => {
    for (const confidence of [50, 74, 75, 99]) {
      const r = buildReport(base({ tier: 'pro', rows: { open: [openRow('r1', { area: 'sandbox', confidence })], clear: [], skipped: [], ignored: 0 } }))
      expect(area(r, 'sandbox')).toMatchObject({ notFollowed: 1, uncovered: 0, rating: 0 })
    }
  })
  it('a row with no measure is medium, has no number, and is counted', () => {
    const r = buildReport(base({ tier: 'pro', rows: { open: [openRow('r1', { area: 'sandbox' })], clear: [], skipped: [], ignored: 0 } }))
    expect(area(r, 'sandbox')).toMatchObject({ notFollowed: 1, uncovered: 0 })
    expect(r.findings[0]).toMatchObject({ confidenceLevel: 'medium', status: 'not-followed' })
    expect(r.findings[0]).not.toHaveProperty('confidence')
  })
  it('a direct read is no longer pinned to 100: a Free check with no measure has no number', () => {
    const r = buildReport(freeInput())
    const f = r.findings.find((x) => x.id === 'servers.version-not-fixed')!
    expect(f.confidenceLevel).toBe('medium')
    expect(f).not.toHaveProperty('confidence')
    expect(JSON.stringify(r)).not.toContain('"confidence":100')
  })
  it('the best row of one practice decides: a measured high row outweighs a low one', () => {
    const shared = { area: 'sandbox', practice: 'one-practice' } as const
    const r = buildReport(base({ tier: 'pro', rows: { open: [openRow('r1', { ...shared, confidence: 30 }), openRow('r2', { ...shared, confidence: 90 })], clear: [], skipped: [], ignored: 0 } }))
    expect(area(r, 'sandbox')).toMatchObject({ notFollowed: 1, uncovered: 0 })
    expect(r.findings[0]).toMatchObject({ confidenceLevel: 'high', confidence: 90 })
  })
})

describe('the screen', () => {
  const measured = (): Report => buildReport({ ...freeInput(), options: { levels: { 'servers.version-not-fixed': { correct: 10, n: 10 } } } })
  it('the plain block shows "high 79%"', () => {
    expect(renderReport(measured(), { columns: 46 }).join('\n')).toContain('high 79%')
  })
  it('the plain block shows "medium (not yet measured)" with no number', () => {
    const text = renderReport(buildReport(freeInput()), { columns: 46 }).join('\n')
    expect(text).toContain('medium (not yet measured)')
  })
  it('the wide screen shows both forms', () => {
    const opts = { columns: 100, rows: 30, color: false, unicode: false, tier: 'free' as const }
    expect(renderSquares(measured(), opts).join('\n')).toContain('high 79%')
    expect(renderSquares(buildReport(freeInput()), opts).join('\n')).toContain('medium (not yet measured)')
  })
  it('a low served row is listed on the screen and the screen says it is not counted', () => {
    const r = buildReport(base({ tier: 'pro', rows: { open: [openRow('r1', { area: 'sandbox', confidence: 30, title: 'A made-up low row' })], clear: [], skipped: [], ignored: 0 } }))
    const wide = renderSquares(r, { columns: 100, rows: 30, color: false, unicode: false, tier: 'pro' }).join('\n')
    expect(wide).toContain('A made-up low row')
    expect(wide).toContain('low 30%')
    expect(wide).toMatch(/not counted/)
  })
  it('the findings file carries the word, the number when there is one, and no 100 and no measured label for an unmeasured one', () => {
    const json = JSON.stringify(buildReport(freeInput()))
    expect(json).not.toContain('confidenceBasis')
    expect(json).toContain('"confidenceLevel":"medium"')
  })
})
