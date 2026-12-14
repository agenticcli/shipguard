import { describe, expect, it } from 'vitest'
import { buildReport, renderReport, reportJson, confidenceOf, JSON_ABOUT, SCREEN_CLOSING } from '../../../src/modules/report/index.js'
import { REASON } from '../../../src/modules/report/constants.js'
import type { Report, ReportInput } from '../../../src/modules/report/types.js'
import { agent, base, clearRow, facts, keyFile, noDoors, openRow, servers, skippedRow } from './fixtures.js'

const area = (r: Report, id: string) => r.dimensions.find((d) => d.id === id)!
const BANNED = /\b(pass(ed|es)?|fail(ed|s|ure)?|safe(ly|ty)?|unsafe|verdict|score)\b/i
// Control characters, bidirectional controls and zero-width characters must never reach a screen.
const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩﻿]/
const render = (r: Report) => renderReport(r, { columns: 46 })
const silent = (axis: 'runPrograms' | 'network' = 'runPrograms') => ({
  ...agent().axes, [axis]: { judged: true, value: 'silent' as const },
})
const twoAgents = () => facts({ agents: [agent(), agent({ id: 'codex', name: 'Codex' })] })
const door = (id: 'a' | 'b') => ({ id, agent: 'claude', target: id === 'b' ? 'codex' : null, headline: 'h', way: 'directly', files: ['.claude/settings.json'], edges: [] }) as never

describe('rating: floor(10 x followed / checked), only checks that ran count', () => {
  it('all followed gives 10 of 10', () => {
    const r = buildReport(base())
    // a pattern check that did not fire counts as followed at its starting confidence
    expect(area(r, 'permissions')).toMatchObject({ followed: 8, checked: 8, notFollowed: 0, uncovered: 0, total: 8, rating: 10 })
    expect(area(r, 'mcp')).toMatchObject({ followed: 4, checked: 4, uncovered: 0, total: 4, rating: 10 })
    expect(area(r, 'hooks')).toMatchObject({ followed: 1, checked: 1, uncovered: 0, total: 1, rating: 10 })
    expect(area(r, 'keys')).toMatchObject({ followed: 1, checked: 1, rating: 10 })
  })

  it('7 of 9 gives 7', () => {
    const f = twoAgents()
    f.agents[0] = agent({ axes: silent(), mode: 'bypassPermissions' })
    const r = buildReport(base({ localFacts: f }))
    expect(area(r, 'permissions')).toMatchObject({ total: 9, checked: 9, followed: 7, notFollowed: 2, uncovered: 0, rating: 7 })
  })

  it('a pattern check that fires is not followed and listed at its starting confidence; quiet is followed', () => {
    const clean = buildReport(base({ localFacts: twoAgents() }))
    expect(area(clean, 'permissions')).toMatchObject({ checked: 9, followed: 9, uncovered: 0, rating: 10 })
    const risky = buildReport(base({ localFacts: twoAgents(), doors: { ...noDoors(), doors: [door('a'), door('b')] } }))
    expect(area(risky, 'permissions')).toMatchObject({ checked: 9, followed: 7, notFollowed: 2, rating: 7 })
    expect(risky.findings.map((f) => [f.id, f.confidence, f.confidenceBasis, f.shown])).toEqual([
      ['permissions.door.a', 75, 'starting', true], ['permissions.door.b', 75, 'starting', true],
    ])
    expect(render(risky).join('\n')).toContain('MED 75% Claude Code can change its own')
  })

  it('a measure replaces the starting confidence and keeps its sample in the findings file', () => {
    const measures = { 'permissions.door.a': { confidence: 90, sample: 50 } }
    const r = buildReport(base({ localFacts: twoAgents(), doors: { ...noDoors(), doors: [door('a')] }, options: { measures } }))
    expect(r.findings[0]).toMatchObject({ confidence: 90, confidenceBasis: 'measured', sample: 50, shown: true })
    expect(reportJson(r).findings[0]).toMatchObject({ confidence: 90, confidenceBasis: 'measured', sample: 50 })
    // a measure with no sample still counts
    const bare = buildReport(base({ localFacts: twoAgents(), doors: { ...noDoors(), doors: [door('a')] }, options: { measures: { 'permissions.door.a': { confidence: 80 } } } }))
    expect(bare.findings[0]).toMatchObject({ confidence: 80, confidenceBasis: 'measured', shown: true })
    expect(bare.findings[0]!.sample).toBeUndefined()
  })

  it('a risky setup rates lower than a clean one and lists its findings', () => {
    const planted = servers({
      servers: [{ name: 'made-up', versionNotFixed: true, launchUnknown: false, tokenTypedIn: true }],
      hooks: [{ name: 'made-up-hook', fetchPipe: true }], approvedWithoutAsking: true,
    })
    const risky = buildReport(base({ localFacts: facts({ servers: planted }) }))
    const clean = buildReport(base())
    const a = area(risky, 'mcp')
    const b = area(clean, 'mcp')
    expect(a).toMatchObject({ followed: 1, notFollowed: 3, uncovered: 0, checked: 4, total: 4, rating: 2 })
    expect(b).toMatchObject({ followed: 4, notFollowed: 0, uncovered: 0, checked: 4, total: 4, rating: 10 })
    expect(a.rating!).toBeLessThan(b.rating!)
    expect(area(risky, 'hooks')).toMatchObject({ followed: 0, notFollowed: 1, checked: 1, total: 1, rating: 0 })
    // the two pattern hits are listed with their starting confidence
    expect(risky.findings.filter((f) => f.shown).map((f) => [f.id, f.confidence, f.confidenceBasis])).toEqual(
      expect.arrayContaining([['servers.token-typed-in', 75, 'starting'], ['servers.hook-fetch-pipe', 75, 'starting']]),
    )
    expect(render(risky).join('\n')).toContain('75%')
  })

  it('a pattern row with no measure starts at the default and counts, open or clear', () => {
    const rows = {
      open: [openRow('r1', { match: { kind: 'fact', key: 'skill-a' } }), openRow('r2', { match: { kind: 'fact', key: 'skill-b' } })],
      clear: [openRow('r3', { status: 'clear', match: { kind: 'fact', key: 'skill-c' } })],
      skipped: [], ignored: 0,
    }
    const r = buildReport(base({ tier: 'pro', rows }))
    expect(area(r, 'plugins')).toMatchObject({ checked: 3, followed: 1, notFollowed: 2, uncovered: 0, total: 3, rating: 3 })
    expect(r.findings.filter((f) => f.dimension === 'plugins').map((f) => [f.confidence, f.confidenceBasis])).toEqual([[75, 'starting'], [75, 'starting']])
  })

  it('an area is not rated only when nothing in it could be checked', () => {
    const r = buildReport(base({ tier: 'pro', rows: { open: [], clear: [], skipped: [skippedRow('r1', 'fact not read', { match: { kind: 'fact', key: 'skill-a' } })], ignored: 0 } }))
    expect(area(r, 'plugins')).toMatchObject({ checked: 0, notRun: 1, total: 1, rating: null, notRatedReason: 'no check ran' })
    expect(render(r).join('\n')).toContain('not rated: no check ran')
    expect(render(r).join('\n')).toContain('Not checked: skipped: fact not read')
  })

  it('a skipped row says why it was skipped: the engine reason is passed through, one line per reason', () => {
    const skipped = [
      skippedRow('r1', 'fact not read', { match: { kind: 'fact', key: 'skill-a' } }),
      skippedRow('r2', 'mode not read', { match: { kind: 'fact', key: 'skill-b' } }),
      skippedRow('r3', 'version not read', { match: { kind: 'fact', key: 'skill-c' } }),
      skippedRow('r4', 'version not read', { match: { kind: 'fact', key: 'skill-d' } }),
    ]
    const d = area(buildReport(base({ tier: 'pro', rows: { open: [], clear: [], skipped, ignored: 0 } })), 'plugins')
    expect(d.checks.map((c) => c.reason).sort()).toEqual(['skipped: fact not read', 'skipped: mode not read', 'skipped: version not read', 'skipped: version not read'])
    expect(d.notChecked).toEqual(expect.arrayContaining([
      { reason: 'skipped: fact not read', checks: 1 }, { reason: 'skipped: mode not read', checks: 1 }, { reason: 'skipped: version not read', checks: 2 },
    ]))
    expect(d.notChecked.reduce((n, e) => n + e.checks, 0)).toBe(4)
  })

  it('a skipped note practice (every row without a severity) adds nothing to the area totals', () => {
    const { severity: _s1, ...noteA } = skippedRow('n1', 'fact not read', { match: { kind: 'fact', key: 'skill-note-a' } })
    const { severity: _s2, ...noteB } = skippedRow('n2', 'version not read', { match: { kind: 'fact', key: 'skill-note-b' } })
    const before = area(buildReport(base({ tier: 'pro', rows: { open: [], clear: [], skipped: [], ignored: 0 } })), 'plugins')
    const r = buildReport(base({ tier: 'pro', rows: { open: [], clear: [], skipped: [noteA, noteB], ignored: 0 } }))
    const d = area(r, 'plugins')
    expect(d).toMatchObject({ checked: before.checked, followed: before.followed, notFollowed: before.notFollowed, uncovered: before.uncovered, notRun: before.notRun, total: before.total, rating: before.rating })
    expect(d.checks).toEqual(before.checks)
    expect(d.notChecked).toEqual(before.notChecked)
  })

  it('a skipped note practice beside a skipped rated practice: only the rated one is counted', () => {
    const { severity: _s, ...note } = skippedRow('n1', 'fact not read', { match: { kind: 'fact', key: 'skill-note' } })
    const skipped = [note, skippedRow('r1', 'fact not read', { match: { kind: 'fact', key: 'skill-rated' } })]
    const d = area(buildReport(base({ tier: 'pro', rows: { open: [], clear: [], skipped, ignored: 0 } })), 'plugins')
    expect(d).toMatchObject({ checked: 0, notRun: 1, total: 1, rating: null })
    expect(d.notChecked).toEqual([{ reason: 'skipped: fact not read', checks: 1 }])
  })

  it('rows of one practice that are skipped, one rated and one a note, count once as a rated practice', () => {
    const { severity: _s, ...note } = skippedRow('n1', 'fact not read', { practice: 'made-up-shared-practice', area: 'plugins' })
    const rated = skippedRow('r1', 'fact not read', { practice: 'made-up-shared-practice', area: 'plugins' })
    const d = area(buildReport(base({ tier: 'pro', rows: { open: [], clear: [], skipped: [note, rated], ignored: 0 } })), 'plugins')
    expect(d).toMatchObject({ notRun: 1, total: 1 })
  })

  it('an area rated on one check says so beside the rating', () => {
    const line = render(buildReport(base())).find((l) => l.startsWith('4 Keys'))!
    expect(line).toMatch(/10\/10 on 1 of 1$/)
  })

  it('an area nothing could read is not rated, with the reason', () => {
    const r = buildReport(base({ localFacts: facts({ servers: servers({ read: false, unreadable: ['.mcp.json'] }) }) }))
    expect(area(r, 'mcp')).toMatchObject({ checked: 0, notRun: 4, total: 4, rating: null, notRatedReason: 'no check ran' })
    expect(area(r, 'hooks')).toMatchObject({ checked: 0, notRun: 1, total: 1, rating: null, notRatedReason: 'no check ran' })
  })

  it('a file of the area could not be read: the area is rated on what was checked, and the not-checked line names the file and the reason', () => {
    const s = servers({
      unreadable: ['.mcp.json'], approvedWithoutAsking: true,
      servers: [{ name: 'made-up', versionNotFixed: true, launchUnknown: false, tokenTypedIn: false }],
      hooks: [{ name: 'made-up-hook', fetchPipe: true }],
    })
    const r = buildReport(base({ localFacts: facts({ servers: s }) }))
    const d = area(r, 'mcp')
    expect(d).toMatchObject({ checked: 2, notFollowed: 2, followed: 0, notRun: 2, total: 4, rating: 0 })
    expect(d.notRatedReason).toBeUndefined()
    expect(d.notChecked).toContainEqual({ reason: 'could not read', file: '.mcp.json', checks: 2 })
    expect(area(r, 'hooks')).toMatchObject({ checked: 1, notFollowed: 1, notRun: 0, total: 1, rating: 0 })
    expect(render(r).join('\n')).toContain('Not checked: could not read .mcp.json')
  })

  it('one file of the area could not be read but other checks ran: rated from those, the unread part shown as not checked with its reason', () => {
    const r = buildReport(base({ localFacts: facts({ agents: [agent({ unreadable: ['settings.json'] })] }) }))
    const d = area(r, 'permissions')
    expect(d.checked).toBeGreaterThan(0)
    expect(d.rating).toBe(Math.floor((10 * d.followed) / d.checked))
    expect(d.notRatedReason).toBeUndefined()
    expect(d.notChecked).toContainEqual({ reason: 'could not read', file: 'settings.json', checks: 7 })
    const text = render(r).join('\n')
    expect(text).toContain('Not checked: could not read settings.json')
    expect(text).not.toMatch(/not rated/)
  })

  it('few checks read, no file unreadable: rated on what ran, with the basis beside the rating; there is no coverage floor', () => {
    // Four of the five tool-server checks cannot run here: the launch of one server is not understood, so its version cannot be judged.
    const s = servers({ approvedWithoutAsking: true, servers: [{ name: 'made-up', versionNotFixed: false, launchUnknown: true, tokenTypedIn: false }] })
    const input = base({ localFacts: facts({ servers: s }) })
    const d1 = area(buildReport(input), 'mcp')
    expect(d1.rating).not.toBeNull()
    expect(d1.checked).toBeLessThan(d1.total)
    expect(d1.rating).toBe(Math.floor((10 * d1.followed) / d1.checked))
    // A coverage floor or a cap handed in as an option is not a thing any more: it changes nothing.
    const stale = { ...input, options: { minCoverage: 1, highCap: 5 } } as unknown as typeof input
    expect(area(buildReport(stale), 'mcp').rating).toBe(d1.rating)
    expect(Object.keys(buildReport(input).options)).toEqual(['threshold'])
  })

  it('Codex full access with never-ask opens the mode check; asking or a narrower sandbox does not', () => {
    const modeOf = (mode: string) => buildReport(base({ localFacts: facts({ agents: [agent({ id: 'codex', name: 'Codex', mode })] }) })).findings.some((x) => x.id === 'permissions.mode')
    expect(modeOf('danger-full-access + never')).toBe(true)
    expect(modeOf('danger-full-access + on-request')).toBe(false)
    expect(modeOf('workspace-write + never')).toBe(false)
  })

  it('an area with a listed high finding is rated followed divided by checked: no cap', () => {
    const f = facts({ agents: [agent({ mode: 'bypassPermissions' })] })
    const d = area(buildReport(base({ localFacts: f })), 'permissions')
    expect(d.high).toBeGreaterThan(0)
    expect(d.rating).toBe(8)
    expect(d.rating).toBe(Math.floor((10 * d.followed) / d.checked))
    const stale = base({ localFacts: f, options: { highCap: 5 } }) as unknown as ReturnType<typeof base>
    expect(area(buildReport(stale), 'permissions').rating).toBe(8)
  })

  it('a finding below the threshold is uncovered: neither followed nor not followed, and not listed', () => {
    const f = twoAgents()
    const input = base({ localFacts: f, doors: { ...noDoors(), doors: [door('a')] } })
    const low = buildReport({ ...input, options: { measures: { 'permissions.door.a': { confidence: 40, sample: 50 } } } })
    const d = area(low, 'permissions')
    expect(d).toMatchObject({ uncovered: 1, notFollowed: 0, followed: 8, checked: 8, total: 9, rating: 10 })
    expect(low.findings[0]).toMatchObject({ id: 'permissions.door.a', shown: false, status: 'uncovered', reason: 'below-threshold', confidence: 40, confidenceBasis: 'measured' })
    expect(render(low).join('\n')).not.toContain('can change its own settings')
    const high = buildReport({ ...input, options: { measures: { 'permissions.door.a': { confidence: 85, sample: 50 } } } })
    expect(area(high, 'permissions')).toMatchObject({ uncovered: 0, notFollowed: 1, followed: 8, checked: 9, rating: 8 })
    expect(high.findings[0]).toMatchObject({ shown: true, confidence: 85 })
  })
})

describe('confidence', () => {
  const o = { threshold: 60 }
  it('a direct read is 100', () => expect(confidenceOf('direct', undefined, o)).toEqual({ confidence: 100, confidenceBasis: 'starting', shown: true }))
  it('a pattern with no measure starts at 75 and is shown', () =>
    expect(confidenceOf('pattern', undefined, o)).toEqual({ confidence: 75, confidenceBasis: 'starting', shown: true }))
  it('a small sample still replaces the starting value', () =>
    expect(confidenceOf('pattern', { confidence: 90, sample: 3 }, o)).toEqual({ confidence: 90, confidenceBasis: 'measured', sample: 3, shown: true }))
  it('the clamp: a served 100 on a pattern row is not a measure, so the starting value stays', () => {
    expect(confidenceOf('pattern', { confidence: 100, sample: 500 }, o)).toEqual({ confidence: 75, confidenceBasis: 'starting', shown: true })
    const r = buildReport(base({ tier: 'pro', rows: { open: [openRow('r1', { match: { kind: 'fact', key: 'skill-made-up' }, confidence: 100, sample: 99 })], clear: [], skipped: [], ignored: 0 } }))
    expect(r.findings[0]).toMatchObject({ shown: true, confidence: 75, confidenceBasis: 'starting' })
  })
  it('at the threshold is shown, one under is not', () => {
    expect(confidenceOf('pattern', { confidence: 60 }, o).shown).toBe(true)
    expect(confidenceOf('pattern', { confidence: 59.9 })).toMatchObject({ confidence: 59, shown: false, reason: 'below-threshold' })
    expect(confidenceOf('pattern', undefined, { threshold: 80 })).toMatchObject({ confidence: 75, shown: false, reason: 'below-threshold' })
  })
  it('a direct row takes the confidence the server sent, and 100 when it sent none', () => {
    const sent = buildReport(base({ tier: 'pro', rows: { open: [openRow('r1', { confidence: 80, sample: 99 })], clear: [], skipped: [], ignored: 0 } }))
    expect(sent.findings[0]).toMatchObject({ shown: true, confidence: 80 })
    const low = buildReport(base({ tier: 'pro', rows: { open: [openRow('r1', { confidence: 20, sample: 99 })], clear: [], skipped: [], ignored: 0 } }))
    expect(low.findings[0]).toMatchObject({ shown: false, confidence: 20 })
    const none = buildReport(base({ tier: 'pro', rows: { open: [openRow('r1')], clear: [], skipped: [], ignored: 0 } }))
    expect(none.findings[0]).toMatchObject({ shown: true, confidence: 100 })
  })
})

describe('Guard 1: a check that did not run counts in the total and never in what ran', () => {
  it('case 1: an unreadable settings file', () => {
    const r = buildReport(base({ localFacts: facts({ agents: [agent({ unreadable: ['settings.json'] })] }) }))
    const d = area(r, 'permissions')
    expect(d.notRun).toBe(7)
    expect(d.total).toBeGreaterThan(d.checked)
    expect(d.notChecked).toContainEqual({ reason: 'could not read', file: 'settings.json', checks: 7 })
    const text = render(r).join('\n')
    expect(text).toContain('Not checked: could not read settings.json')
    expect(text).not.toMatch(/\b0 findings\b/)
    expect(r.findings).toEqual([])
  })

  it('case 2: a door the code cannot settle', () => {
    const notSeen = [{ door: 'a', agent: 'claude', rule: 'Bash(rule 1a2b3c4d)', why: 'made-up' }] as never
    const r = buildReport(base({ doors: { ...noDoors(), notSeen } }))
    const d = area(r, 'permissions')
    expect(d.checks.find((c) => c.id === 'permissions.door.a')).toMatchObject({ status: 'not-checked', reason: REASON.notSeen })
    expect(d).toMatchObject({ notRun: 1, checked: 7, total: 8 })
    expect(d.notChecked).toContainEqual({ reason: 'not seen', checks: 1 })
  })

  it('case 3: Pro with the rulebook not loaded prints it for every Pro area', () => {
    for (const rows of [null, 'not-loaded'] as const) {
      const r = buildReport(base({ tier: 'pro', rows }))
      const pro = r.dimensions.filter((d) => d.tier === 'pro')
      expect(pro).toHaveLength(5)
      for (const d of pro) {
        expect(d.rating).toBeNull()
        expect(d.notRatedReason).toBe('rulebook not loaded')
        expect(d.notChecked).toContainEqual({ reason: 'rulebook not loaded', checks: 0 })
      }
      const text = render(r).join('\n')
      expect(text.match(/rulebook not loaded/g)!.length).toBeGreaterThanOrEqual(5)
      expect(text).toContain('Rulebook: not loaded')
      expect(r.rows).toBeNull()
    }
  })

  it('a rulebook check count is printed only when the caller passes one', () => {
    const none = buildReport(base({ tier: 'pro', rows: 'not-loaded' }))
    expect(render(none).join('\n')).not.toMatch(/, \d+ checks/)
    const some = buildReport(base({ tier: 'pro', rows: 'not-loaded', options: { rulebookChecks: { sandbox: 9 } } }))
    expect(area(some, 'sandbox')).toMatchObject({ notRun: 9, total: 9, checked: 0, rulebookChecks: 9 })
    expect(render(some).join('\n')).toContain('rulebook not loaded, 9 checks')
  })

  it('the upgrade line prints the area and check counts only when the caller passes them (from the signed descriptor)', () => {
    // No counts given: nothing is computed from a local table, so there is no count line at all.
    expect(buildReport(base()).upgrade).toEqual({})
    expect(render(buildReport(base())).join('\n')).not.toContain('With Pro:')
    expect(render(buildReport(base({ options: { proAreas: 5 } }))).join('\n')).toContain('With Pro: 5 more areas')
    expect(render(buildReport(base({ options: { proAreas: 5 } }))).join('\n')).not.toMatch(/more checks/)
    expect(render(buildReport(base({ options: { proAreas: 5, proChecks: 70 } }))).join('\n')).toContain('With Pro: 5 more areas, 70 more checks')
    expect(render(buildReport(base({ options: { proChecks: 70 } }))).join('\n')).toContain('With Pro: 70 more checks')
    expect(buildReport(base({ tier: 'pro', rows: 'not-loaded' })).upgrade).toBeNull()
  })

  it('a Free report never shows a Pro area', () => {
    const r = buildReport(base())
    expect(r.dimensions.map((d) => d.id)).toEqual(['permissions', 'mcp', 'hooks', 'keys'])
  })

  it('keys: a project path that could not be checked is not a clean answer; home not read is said', () => {
    const r = buildReport(base({ keyFiles: { project: [keyFile({ exists: null })], home: null } }))
    expect(area(r, 'keys')).toMatchObject({ checked: 0, notRun: 1, rating: null })
    expect(area(r, 'keys').notChecked).toContainEqual({ reason: 'home folder not read', checks: 0 })
  })

  it('launch flags and tool descriptions are named as not read', () => {
    const s = servers({ servers: [{ name: 'made-up', versionNotFixed: false, launchUnknown: false, tokenTypedIn: false }] })
    const r = buildReport(base({ localFacts: facts({ servers: s }) }))
    expect(area(r, 'permissions').notChecked).toContainEqual({ reason: 'launch flags not read', checks: 0 })
    expect(area(r, 'mcp').notChecked).toContainEqual({ reason: 'tool descriptions not read', checks: 0 })
    const read = buildReport(base({ localFacts: facts({ servers: s, launchFlagsRead: true, toolDescriptionsRead: true }) }))
    expect(area(read, 'permissions').notChecked).toEqual([])
    // The one fixed line for what nothing reads yet stays, whatever else was read.
    expect(area(read, 'mcp').notChecked).toEqual([{ reason: REASON.pluginPartsNotRead, checks: 0 }])
    expect(area(read, 'hooks').notChecked).toEqual([])
  })
})

describe('rows', () => {
  const rows = (over: Partial<NonNullable<Extract<ReportInput['rows'], object>>> = {}) => ({ open: [], clear: [], skipped: [], ignored: 0, ...over })

  it('open + clear + skipped + ignored all reach the report; not-applicable skips are counted apart', () => {
    const r = buildReport(base({ tier: 'pro', rows: rows({
      open: [openRow('r1')], clear: [clearRow('r2')],
      skipped: [skippedRow('r3', 'fact not read'), skippedRow('r4', 'agent not found'), skippedRow('r5', 'out of scope')], ignored: 2,
    }) }))
    expect(r.rows).toEqual({ open: 1, clear: 1, skipped: 3, ignored: 2, notApplicable: 2 })
    const d = area(r, 'permissions')
    expect(d.checks.map((c) => c.id)).toEqual(expect.arrayContaining(['r1', 'r2', 'r3']))
    expect(d.checks.map((c) => c.id)).not.toContain('r4')
    expect(d.checks.find((c) => c.id === 'r3')).toMatchObject({ status: 'not-checked', reason: 'skipped: fact not read' })
    expect(d.notChecked).toContainEqual({ reason: 'skipped: fact not read', checks: 1 })
  })

  it('two rows with the same evidence merge into one finding with both ids', () => {
    const r = buildReport(base({ tier: 'pro', rows: rows({ open: [openRow('r-b'), openRow('r-a', { severity: 'high' })] }) }))
    expect(r.findings).toHaveLength(1)
    expect(r.findings[0]).toMatchObject({ ids: ['r-a', 'r-b'], id: 'r-a', severity: 'high' })
    // one question, one check
    expect(area(r, 'permissions').notFollowed).toBe(1)
    // different evidence stays apart
    const apart = buildReport(base({ tier: 'pro', rows: rows({ open: [openRow('r-a'), openRow('r-b', { match: { kind: 'setting', key: 'other' } })] }) }))
    expect(apart.findings).toHaveLength(2)
  })

  it('a row with no severity is a note: not a finding, not rated', () => {
    const r = buildReport(base({ tier: 'pro', rows: rows({ open: [openRow('r-n', { severity: undefined })] }) }))
    expect(r.findings).toEqual([])
    expect(area(r, 'permissions')).toMatchObject({ notes: 1, followed: 8, checked: 8, total: 8, rating: 10 })
    expect(render(r).join(' ').replace(/\s+/g, ' ')).toContain('· 1 note')
  })

  it('a clear row with no severity is a note too: it is not counted as followed', () => {
    const r = buildReport(base({ tier: 'pro', rows: rows({ clear: [clearRow('r-c')] }) }))
    expect(area(r, 'permissions')).toMatchObject({ notes: 1, followed: 8, checked: 8, total: 8 })
  })

  it('rows with the same evidence merge whether open or clear: one best practice, counted once', () => {
    const r = buildReport(base({ tier: 'pro', rows: rows({
      open: [openRow('r-open')],
      clear: [openRow('r-clear', { status: 'clear' }), openRow('r-clear-2', { status: 'clear' })],
      skipped: [skippedRow('r-skip', 'fact not read', { match: { kind: 'setting', key: 'madeUpSetting' } })],
    }) }))
    const d = area(r, 'permissions')
    expect(d.checks.filter((c) => c.id.startsWith('r-'))).toHaveLength(1)
    expect(d).toMatchObject({ notFollowed: 1, followed: 8, checked: 9, total: 9 })
    expect(r.findings[0]!.ids).toEqual(['r-clear', 'r-clear-2', 'r-open'])
    // clear rows alone merge as well
    const only = buildReport(base({ tier: 'pro', rows: rows({ clear: [openRow('c1', { status: 'clear' }), openRow('c2', { status: 'clear' })] }) }))
    expect(area(only, 'permissions')).toMatchObject({ followed: 9, checked: 9, total: 9 })
  })

  it('rows land in the area the dimension rule names; change-class rows leave the areas', () => {
    const where = (key: string, kind: 'fact' | 'setting' | 'agentFile' | 'changeClass' = 'fact', extra = {}) =>
      buildReport(base({ tier: 'pro', rows: rows({ open: [openRow('r1', { match: { kind, key }, ...extra })] }) })).findings[0]?.dimension
    expect(where('server-x')).toBe('mcp')
    expect(where('hook-x')).toBe('hooks')
    expect(where('skill-x')).toBe('plugins')
    expect(where('key-file-x')).toBe('keys')
    expect(where('anything', 'agentFile')).toBe('subagents')
    expect(where('sandbox.enabled', 'setting')).toBe('sandbox')
    expect(where('anything', 'setting', { axis: 'network' })).toBe('network')
    expect(where('anything', 'setting', { axis: 'writeOutsideProject' })).toBe('network')
    expect(where('anything', 'setting', { axis: 'runPrograms' })).toBe('permissions')
    expect(where('anything', 'setting', { match: undefined, packageName: 'made-up-pkg' })).toBe('flaws')
    expect(where('anything', 'changeClass')).toBeUndefined()
  })

  it('the served fix and advisory text go through the safe-text step; a missing fix stays missing', () => {
    const r = buildReport(base({ tier: 'pro', rows: rows({ open: [openRow('r1', { fix: undefined })] }) }))
    expect(r.findings[0]!.fix).toBeNull()
    expect(render(r).join('\n')).not.toContain('fix:')
    const bad = buildReport(base({ tier: 'pro', rows: rows({ open: [openRow('r1', { fix: 'Do this\u001b[31m now‮' })] }) }))
    expect(bad.findings[0]!.fix).not.toMatch(HIDDEN)
  })

  it('last run: new, still open, fixed', () => {
    const r = buildReport(base({ tier: 'pro', rows: rows({ open: [openRow('r-old'), openRow('r-new', { match: { kind: 'setting', key: 'other' } })] }), lastRun: { at: '2026-12-01', findingIds: ['r-old', 'r-gone'] } }))
    expect(Object.fromEntries(r.findings.map((f) => [f.id, f.state]))).toEqual({ 'r-new': 'new', 'r-old': 'still-open' })
    expect(r.lastRun).toEqual({ at: '2026-12-01', fixed: ['r-gone'] })
    expect(buildReport(base()).lastRun).toBeNull()
  })

  it('a finding under the threshold is counted as uncovered and carried in the JSON with a reason', () => {
    const r = buildReport(base({ tier: 'pro', rows: rows({ open: [
      openRow('r-low', { match: { kind: 'fact', key: 'skill-a' }, confidence: 20, sample: 80 }),
      openRow('r-none', { match: { kind: 'fact', key: 'skill-b' } }),
      openRow('r-ok', { match: { kind: 'fact', key: 'skill-c' }, confidence: 90, sample: 80 }),
    ] }) }))
    expect(area(r, 'plugins')).toMatchObject({ uncovered: 1, notFollowed: 2, checked: 2, rating: 0 })
    const j = reportJson(r)
    expect(j.findings.filter((f) => !f.shown).map((f) => [f.id, f.status, f.reason])).toEqual([['r-low', 'uncovered', 'below-threshold']])
    expect(j.findings.find((f) => f.id === 'r-none')).toMatchObject({ shown: true, confidence: 75, confidenceBasis: 'starting' })
    expect(j.findings.find((f) => f.id === 'r-ok')).toMatchObject({ shown: true, confidence: 90, confidenceBasis: 'measured', sample: 80 })
    const text = render(r).join('\n')
    expect(text).toContain('1 uncovered')
    expect(text).not.toContain('skill-a')
  })
})

describe('words and shape', () => {
  const reports = (): Report[] => {
    const f = twoAgents()
    f.agents[0] = agent({ axes: silent(), mode: 'bypassPermissions', runAnything: ['Bash(cp *)'] })
    return [
      buildReport(base()),
      buildReport(base({ localFacts: f, keyFiles: { project: [keyFile({ exists: true, mode: '0644', ownerOnly: false })], home: null }, changes: { state: 'headlines', approvedAt: 'x', headlines: [{}, {}] as never, quiet: { count: 3, items: [] }, cellChanges: [], unchanged: 0, surfaces: 0 }, options: { proChecks: 12, version: '1.2.3' } })),
      buildReport(base({ tier: 'pro', rows: 'not-loaded' })),
      buildReport(base({ tier: 'pro', rows: { open: [openRow('r1', { severity: 'high' })], clear: [], skipped: [skippedRow('r2', 'fact not read')], ignored: 0 } })),
    ]
  }

  it('no rendered line is wider than 46 columns', () => {
    for (const r of reports()) for (const line of render(r)) expect(Array.from(line).length).toBeLessThanOrEqual(46)
  })

  it('narrower screens wrap too', () => {
    for (const r of reports()) for (const line of renderReport(r, { columns: 30 })) expect(Array.from(line).length).toBeLessThanOrEqual(46)
  })

  it('rendered text never says pass, fail, safe, unsafe, verdict or score, and shows no overall number', () => {
    for (const r of reports()) {
      const text = render(r).join('\n')
      expect(text).not.toMatch(BANNED)
      expect(text).not.toMatch(/overall|total rating/i)
      expect(JSON.stringify(reportJson(r))).not.toMatch(/"overall"/)
    }
  })

  it('every screen report ends with the closing lines', () => {
    for (const r of reports()) expect(render(r).slice(-SCREEN_CLOSING.length)).toEqual([...SCREEN_CLOSING])
  })

  it('every findings file carries the statement and who validates it', () => {
    for (const r of reports()) expect(reportJson(r)).toMatchObject({ about: JSON_ABOUT, validateWith: 'your coding agent', version: 1 })
  })

  it('the findings file has the practice, status, evidence and fix on every finding, and a rating with its counts per area', () => {
    const j = reportJson(reports()[1]!)
    expect(j.findings.length).toBeGreaterThan(0)
    for (const f of j.findings) {
      expect(f).toMatchObject({ practice: expect.any(String), status: expect.stringMatching(/^(not-followed|uncovered)$/), evidence: { path: expect.any(String) } })
      expect('fix' in f).toBe(true)
    }
    for (const d of j.dimensions) expect(d).toEqual(expect.objectContaining({ followed: expect.any(Number), notFollowed: expect.any(Number), uncovered: expect.any(Number), notRun: expect.any(Number), total: expect.any(Number) }))
  })

  it('a permission rule is masked everywhere', () => {
    const f = facts({ agents: [agent({ runAnything: ['Bash(cp *)'] })] })
    const r = buildReport(base({ localFacts: f }))
    expect(JSON.stringify(reportJson(r)) + render(r).join('\n')).not.toContain('cp *')
    expect(render(r).join('\n')).toMatch(/Bash\(rule [0-9a-f]{8}\)/)
  })

  it('hostile names reach neither the screen nor the file as hidden characters', () => {
    const evil = 'Evil\u001b[31m‮Name\nsecond line\u0000'
    const f = facts({
      agents: [agent({ name: evil, axes: silent(), unreadable: [] })],
      servers: servers({
        servers: [{ name: evil, file: `.mcp‮.json`, versionNotFixed: true, launchUnknown: false, tokenTypedIn: true }],
        hooks: [{ name: evil, fetchPipe: true }],
      }),
    })
    const r = buildReport(base({ localFacts: f, keyFiles: { project: [keyFile({ exists: true, name: evil, mode: '0600', ownerOnly: true })], home: [] }, options: { measures: { 'servers.version-not-fixed': { confidence: 90, sample: 40 }, 'servers.token-typed-in': { confidence: 90, sample: 40 }, 'servers.hook-fetch-pipe': { confidence: 90, sample: 40 } } } }))
    expect(r.findings.length).toBeGreaterThan(2)
    const screen = render(r)
    for (const line of screen) { expect(line).not.toMatch(HIDDEN); expect(Array.from(line).length).toBeLessThanOrEqual(46) }
    expect(JSON.stringify(reportJson(r))).not.toMatch(HIDDEN)
    expect(screen.join('\n')).toContain('Evil')
  })

  it('a very long name is cut, not left to overflow', () => {
    const f = facts({ agents: [agent({ name: 'N'.repeat(500), axes: silent() })] })
    const r = buildReport(base({ localFacts: f }))
    for (const line of render(r)) expect(Array.from(line).length).toBeLessThanOrEqual(46)
    expect(JSON.stringify(reportJson(r)).length).toBeLessThan(20000)
  })
})
