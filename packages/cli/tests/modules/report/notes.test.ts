/**
 * A note is something the report says that is neither followed nor not followed. A note that fired is shown on the screen (plain
 * block and wide screen), listed in --json, and written to the findings file as a note, never as "followed". A note is never counted
 * in the rating, and a note that did not fire says nothing.
 */
import { describe, expect, it } from 'vitest'
import { buildReport, renderReport, renderSquares, reportForDisk, reportJson, type Report } from '../../../src/modules/report/index.js'
import { agent, base, clearRow, facts, keyFile, openRow, servers } from './fixtures.js'

const area = (r: Report, id: string) => r.dimensions.find((d) => d.id === id)!
const text = (r: Report): string => renderReport(r, { columns: 46 }).join(' ').replace(/\s+/g, ' ')
const WIDE = { columns: 100, rows: 30, color: false, unicode: true, tier: 'free' as const }
const wide = (r: Report): string => renderSquares(r, WIDE).join(' ').replace(/\s+/g, ' ')
const outside = () => base({ localFacts: facts({ servers: servers({ servers: [{ name: 's', versionNotFixed: false, launchUnknown: false, tokenTypedIn: false }], runsOutsideSandbox: true }) }) })

describe('a Free note that fired', () => {
  it('is on the plain screen by its words, not only as a count', () => {
    expect(text(buildReport(outside()))).toContain('Note: Tool servers and hooks run outside the sandbox')
  })
  it('is on the wide screen by its words', () => {
    expect(wide(buildReport(outside()))).toContain('Note: Tool servers and hooks run outside the sandbox')
  })
  it('is in --json as a note, never followed, and is not counted in the rating', () => {
    const r = buildReport(outside())
    const j = reportJson(r)
    const c = j.dimensions.find((d) => d.id === 'mcp')!.checks.find((x) => x.id === 'servers.outside-sandbox')!
    expect(c).toMatchObject({ status: 'note', note: true })
    expect(area(r, 'mcp')).toMatchObject({ notes: 1, followed: 4, checked: 4, total: 4, rating: 10 })
  })
  it('is in the saved file as a note, never followed', () => {
    const disk = reportForDisk(reportJson(buildReport(outside())), new Set())
    const c = disk.dimensions.find((d) => d.id === 'mcp')!.checks.find((x) => x.id === 'servers.outside-sandbox')!
    expect(c.status).toBe('note')
    expect(JSON.stringify(disk.dimensions.flatMap((d) => d.checks.filter((x) => x.note)))).not.toContain('followed')
  })
})

describe('a served note', () => {
  it('that fired is shown by its words on screen, is a note in --json and in the saved file, and is not counted', () => {
    const r = buildReport(base({ tier: 'pro', rows: { open: [openRow('r-n', { severity: undefined, title: 'Made-up note text' })], clear: [], skipped: [], ignored: 0 } }))
    expect(text(r)).toContain('Note: Made-up note text')
    expect(wide(r)).toContain('Note: Made-up note text')
    expect(area(r, 'permissions')).toMatchObject({ notes: 1, followed: 7, checked: 7, total: 7, rating: 10 })
    const check = reportJson(r).dimensions.find((d) => d.id === 'permissions')!.checks.find((c) => c.id === 'r-n')!
    expect(check).toMatchObject({ status: 'note' })
    const disk = reportForDisk(reportJson(r), new Set(['r-n']))
    const onDisk = disk.dimensions.find((d) => d.id === 'permissions')!.checks.find((c) => c.id === 'r-n')!
    expect(onDisk).toEqual({ id: 'r-n', status: 'note' })
  })
  it('that did not fire (a clear row with no severity) says nothing and is not counted', () => {
    const r = buildReport(base({ tier: 'pro', rows: { open: [], clear: [clearRow('r-c')], skipped: [], ignored: 0 } }))
    expect(area(r, 'permissions')).toMatchObject({ notes: 0, followed: 7, checked: 7, total: 7 })
    expect(area(r, 'permissions').checks.some((c) => c.id === 'r-c')).toBe(false)
    expect(text(r)).not.toContain('Note:')
  })
})

describe('the policy layer check is a note', () => {
  it('a layer this run cannot see is said as a note, never counted, never not followed', () => {
    const r = buildReport(base({ localFacts: facts({ agents: [agent({ managedLayer: 'not-visible' })] }) }))
    const c = area(r, 'permissions').checks.find((x) => x.id === 'permissions.policy-layer')!
    expect(c).toMatchObject({ status: 'note', note: true })
    expect(area(r, 'permissions')).toMatchObject({ notes: 1, followed: 7, checked: 7, total: 7, notFollowed: 0, rating: 10 })
    expect(r.findings.some((f) => f.ids.includes('permissions.policy-layer'))).toBe(false)
    expect(text(r)).toContain('Note: Organization policy layer not visible')
    expect(wide(r)).toContain('Note: Organization policy layer not visible')
  })
  it('a layer that was read adds nothing: no count, no line', () => {
    const r = buildReport(base({ localFacts: facts({ agents: [agent({ managedLayer: 'read' })] }) }))
    expect(area(r, 'permissions').checks.some((x) => x.id === 'permissions.policy-layer')).toBe(false)
    expect(area(r, 'permissions')).toMatchObject({ notes: 0, total: 7 })
  })
  it('no agent: nothing to say about a layer', () => {
    const r = buildReport(base({ localFacts: facts({ agents: [] }) }))
    expect(area(r, 'permissions').checks.some((x) => x.id === 'permissions.policy-layer')).toBe(false)
  })
})

describe('a home-only key file note', () => {
  it('is on screen by its words', () => {
    const r = buildReport(base({ keyFiles: { project: [keyFile()], home: [keyFile({ id: 'k2', scope: 'home', name: '~/.ssh/id_x', exists: true, ownerOnly: true })] } }))
    expect(text(r)).toContain('Note: Home folder key files are listed, not counted')
  })
})
