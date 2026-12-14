/**
 * The pieces of the scan screen, one by one: the width rule, the layout, the code areas and their levels, the findings order, the
 * summary and the view parser. Pure functions only; the whole-command screens are in screen-goldens.test.ts.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { Finding, QualityGateRule } from '@agenticcli/shared'
import { renderScreen, resolveWidth, textWidth } from '../../src/core/screen/layout.js'
import { areaOfRule, areaSure, buildCodeAreas, findingSure, markOf, ruleSure } from '../../src/core/screen/code-areas.js'
import { buildSummary, codeCards, countSeverities, topFindings, type CodeFindingFacts } from '../../src/core/screen/assemble.js'
import { loadBundledRules } from '../../src/core/bundled-rules.js'
import { SHIPPED_LEVELS } from '../../src/modules/report/levels.js'
import { parseScanArgs } from '../../src/commands/scan-mode.js'
import type { ScreenModel } from '../../src/core/screen/types.js'

const f = (o: Partial<Finding>): Finding => ({
  id: 'x', title: 't', severity: 'medium', category: 'config', file: 'a.ts', line: 1, explanation: 'e', recommendation: 'r', blocking: false, confidence: 'MEDIUM', ...o,
})
const facts = (finding: Finding, o: Partial<CodeFindingFacts> = {}): CodeFindingFacts => ({ finding, title: finding.title, fix: null, loc: `${finding.file}:1`, pro: false, ...o })

describe('the width rule', () => {
  it('under 100 columns and a pipe use the narrow layout at 72; 100 is drawn one short; wider is drawn at 100', () => {
    expect(resolveWidth(null)).toBe(72)
    expect(resolveWidth(40)).toBe(72)
    expect(resolveWidth(80)).toBe(72)
    expect(resolveWidth(99)).toBe(72)
    expect(resolveWidth(100)).toBe(99)
    expect(resolveWidth(101)).toBe(100)
    expect(resolveWidth(300)).toBe(100)
  })
})

describe('the layout', () => {
  const model = (o: Partial<ScreenModel> = {}): ScreenModel => ({
    view: 'code', plan: { plan: 'free', signedIn: false }, project: 'p'.repeat(200), found: ['3 files'], when: '14 Dec',
    cards: codeCards({ areas: buildCodeAreas({ findings: [], paths: ['package.json', 'a.ts'], generalRules: loadBundledRules(), servedRules: [], levels: SHIPPED_LEVELS }), rules: { kind: 'general' } }).cards,
    findings: { shown: [], total: 0, pointer: null }, extras: ['a long sentence that needs to wrap over the width of the screen because it is longer than seventy two columns for sure'],
    summary: buildSummary({ view: 'code', counts: { critical: 0, high: 0, medium: 0, low: 0 }, blocking: 0, strictWouldExit: 0, degraded: false, notChecked: false }),
    last: { plan: { plan: 'free', signedIn: false }, used: null, runUsed: null, promo: true }, ...o,
  })

  it('no line is longer than the width, wide or narrow, even with a very long project name', () => {
    for (const width of [72, 99, 100]) {
      for (const l of renderScreen(model(), { width, color: false, unicode: true })) expect(textWidth(l), l).toBeLessThanOrEqual(width)
    }
  })

  it('ASCII fallback: nothing outside ASCII on the screen; colour off: no escape byte', () => {
    const text = renderScreen(model(), { width: 100, color: false, unicode: false }).join('\n')
    expect(text).toMatch(/^[\x20-\x7e\n]*$/)
    expect(text).toContain('+- 1 - CODE')
  })

  it('never says pass, fail, safe, unsafe, verdict, score or grade, and uses no em or en dash', () => {
    const text = renderScreen(model(), { width: 100, color: true, unicode: true }).join('\n').replace(/\x1b\[[0-9;]*m/g, '')
    expect(text).not.toMatch(/\b(pass|passed|fail|failed|safe|unsafe|verdict|score|grade)\b/i)
    expect(text).not.toMatch(/[–—]/)
  })

  it('a control character in a name cannot reach the terminal', () => {
    const text = renderScreen(model({ project: 'evil\x1b[31mred' }), { width: 100, color: true, unicode: true }).join('\n')
    expect(text).not.toContain('evil\x1b[31m')
  })

  it('a text-direction override or a line separator in a name cannot reach the terminal', () => {
    const evil = 'a\u202Eb\u202Ac\u202Dd\u2066e\u2069f\u2028g\u2029h'
    const text = renderScreen(model({ project: evil }), { width: 100, color: false, unicode: true }).join('\n')
    expect(text).not.toMatch(/[\u202A-\u202E\u2066-\u2069\u2028\u2029]/)
  })

  it('a new line in a name cannot start a forged line on the screen', () => {
    const lines = renderScreen(model({ project: 'x\nSAFE TO SHIP\r\nSTOP' }), { width: 100, color: false, unicode: true })
    expect(lines.some((l) => /^(SAFE TO SHIP|STOP)/.test(l))).toBe(false)
    expect(lines.every((l) => !/[\r\n]/.test(l))).toBe(true)
  })

  it('all the shipped goldens are free of banned words and dashes', () => {
    const dir = join(dirname(fileURLToPath(import.meta.url)), 'screen-goldens')
    const names = readdirSync(dir)
    expect(names.length).toBeGreaterThanOrEqual(12)
    for (const n of names) {
      const text = readFileSync(join(dir, n), 'utf8').replace(/\x1b\[[0-9;]*m/g, '')
      expect(text, n).not.toMatch(/\b(pass|passed|fail|failed|safe|unsafe|verdict|score|grade)\b/i)
      expect(text, n).not.toMatch(/[–—]/)
      expect(text, n).not.toMatch(/○ check in Pro|checks? in Pro\s+\d/)
    }
  })
})

describe('code areas', () => {
  const general = loadBundledRules()
  const base = { findings: [] as Finding[], paths: ['package.json', 'app/a.ts'], generalRules: general, servedRules: [] as QualityGateRule[], levels: SHIPPED_LEVELS }

  it('Keys and secrets holds the 15 key checks; the five areas always show', () => {
    const areas = buildCodeAreas(base)
    expect(areas.map((a) => a.id)).toEqual(['keys', 'auth', 'payments', 'database', 'deploy', 'packages'].filter((i) => i !== 'packages'))
    expect(areas.find((a) => a.id === 'keys')!.checks).toHaveLength(15)
    expect(areas.find((a) => a.id === 'auth')!.checks).toHaveLength(2)
    expect(areas.find((a) => a.id === 'payments')!.checks).toHaveLength(3)
    expect(areas.find((a) => a.id === 'database')!.checks).toHaveLength(8)
    expect(areas.find((a) => a.id === 'deploy')!.checks).toHaveLength(15)
  })

  it('a check with no file to look at shows "-": the docker checks on a repo with no Dockerfile', () => {
    const deploy = buildCodeAreas(base).find((a) => a.id === 'deploy')!
    expect(deploy.checks.find((c) => c.id === 'deployment_docker_root_user')!.applied).toBe(false)
    expect(markOf(deploy.checks.find((c) => c.id === 'deployment_docker_root_user')!)).toBe('none')
    const withDocker = buildCodeAreas({ ...base, paths: [...base.paths, 'Dockerfile'] }).find((a) => a.id === 'deploy')!
    expect(markOf(withDocker.checks.find((c) => c.id === 'deployment_docker_root_user')!)).toBe('ok')
  })

  it('a measured level shows plainly; a declared one carries the star (missing_idempotency is low, unmeasured)', () => {
    const measured = ruleSure('generic.secrets.aws-access-key', 'medium', SHIPPED_LEVELS)
    expect(measured).toEqual({ level: 'high', measured: true })
    expect(ruleSure('missing_idempotency', 'low', SHIPPED_LEVELS)).toEqual({ level: 'low', measured: false })
    const payments = buildCodeAreas({ ...base, paths: ['app/api/checkout/route.ts'] }).find((a) => a.id === 'payments')!
    expect(areaSure(payments.checks)).toEqual({ level: 'low', measured: false })
  })

  it('an area with no check that ran has an empty level', () => {
    expect(areaSure([{ id: 'a', sure: { level: 'high', measured: true }, applied: false, findings: [], served: false }])).toBeNull()
  })

  it('the lowest level wins, and the star stays when any check is unmeasured', () => {
    const mk = (level: 'high' | 'medium' | 'low', measured: boolean) => ({ id: level, sure: { level, measured }, applied: true, findings: [], served: false })
    expect(areaSure([mk('high', true), mk('medium', true)])).toEqual({ level: 'medium', measured: true })
    expect(areaSure([mk('high', true), mk('high', false)])).toEqual({ level: 'high', measured: false })
  })

  it('a finding the rule declares low is never shown above low, even for a measured rule', () => {
    expect(findingSure({ id: 'generic.secrets.aws-access-key', confidence: 'LOW' }, SHIPPED_LEVELS)).toEqual({ level: 'low', measured: false })
    expect(findingSure({ id: 'generic.secrets.aws-access-key', confidence: 'MEDIUM' }, SHIPPED_LEVELS)).toEqual({ level: 'high', measured: true })
  })

  it('served rules go to their area by id: package advisories and vulnerable-version rules to packages, the rest by category', () => {
    expect(areaOfRule('generic.advisory.mcp-remote', undefined)).toBe('packages')
    expect(areaOfRule('nextjs.config.vulnerable-zz-version', 'config')).toBe('packages')
    expect(areaOfRule('nextjs.config.outdated-zz-cache-advisories', 'config')).toBe('packages')
    expect(areaOfRule('nextjs.config.other-thing', 'config')).toBe('deploy')
    expect(areaOfRule('generic.injection.sqli', undefined)).toBe('other')
    expect(areaOfRule('generic.secrets.x', 'secrets')).toBe('keys')
  })

  it('an "Other checks" row appears only when a rule that ran fits none of the five', () => {
    const base2 = { ...base, paths: ['a.ts'] }
    const inj = { ...general[0]!, id: 'generic.injection.sqli', category: 'injection', matcher: { ...general[0]!.matcher, fileGlob: '**/*.ts' } } as QualityGateRule
    expect(buildCodeAreas(base2).some((a) => a.id === 'other')).toBe(false)
    expect(buildCodeAreas({ ...base2, servedRules: [inj] }).some((a) => a.id === 'other')).toBe(true)
  })

  it('a finding of a check the registry does not list is still shown, in its own area; severity maps to the mark (critical H, info L)', () => {
    const areas = buildCodeAreas({ ...base, findings: [f({ id: 'deployment_pkg_debug_true_start', category: 'deployment', severity: 'critical' }), f({ id: 'hardcoded_secret', category: 'secrets', severity: 'info' })] })
    const deploy = areas.find((a) => a.id === 'deploy')!
    expect(deploy.checks.map((c) => markOf(c))).toContain('H')
    const keys = areas.find((a) => a.id === 'keys')!
    expect(markOf(keys.checks.find((c) => c.id === 'hardcoded_secret')!)).toBe('L')
  })

  it('Free shows the packages card as a sentence, never a count or a hollow dot', () => {
    const cards = codeCards({ areas: buildCodeAreas(base), rules: { kind: 'general' } }).cards
    expect(cards[1]!.lines!.map((l) => l.text)).toEqual(['Package flaw checks come with Pro.', 'The general rules have no known-flaw checks for packages.'])
    expect(cards[0]!.note).toBe('5 areas · general rules')
  })

  it('the code card words follow what ran, not the plan: a rulebook that did not run says general rules and the packages did not run', () => {
    const fb = codeCards({ areas: buildCodeAreas(base), rules: { kind: 'fallback', code: 'RULEBOOK_UNREACHABLE' } })
    expect(fb.cards[0]!.note).toBe('5 areas · general rules')
    expect(fb.cards[1]!.lines![0]!.text).toBe('Package flaw checks did not run: the full rulebook was not used.')
    const ran = codeCards({ areas: buildCodeAreas(base), rules: { kind: 'rulebook', count: 5, proCount: 2 } })
    expect(ran.cards[0]!.note).toBe('5 areas · general rules + full rulebook')
  })

  it('areas[] for the JSON carries counts only, with checksPro null', () => {
    const { areas } = codeCards({ areas: buildCodeAreas(base), rules: { kind: 'general' } })
    expect(areas.every((a) => a.checksPro === null)).toBe(true)
    expect(areas.find((a) => a.id === 'keys')).toMatchObject({ part: 'code', tier: 'free', rating: null })
    expect(areas.find((a) => a.id === 'packages')).toMatchObject({ part: 'packages', tier: 'pro', checksRun: 0 })
  })
})

describe('top findings and the summary', () => {
  it('order: blocking first, then severity, then how sure, then code before agent setup, then the run order; never by Pro-only', () => {
    const a = facts(f({ id: 'a', severity: 'medium', file: 'a.ts', confidence: 'HIGH' }), { pro: true })
    const b = facts(f({ id: 'b', severity: 'high', file: 'b.ts', confidence: 'LOW' }))
    const c = facts(f({ id: 'c', severity: 'medium', file: 'c.ts', confidence: 'LOW' }))
    const d = facts(f({ id: 'd', severity: 'low', blocking: true, file: 'd.ts' }))
    const rows = topFindings([a, b, c, d], [], SHIPPED_LEVELS)
    expect(rows.map((r) => r.loc)).toEqual(['d.ts:1', 'b.ts:1', 'a.ts:1', 'c.ts:1'])
    expect(rows.find((r) => r.loc === 'a.ts:1')!.pro).toBe(true)
  })

  it('counts critical apart, and an info finding counts with low', () => {
    expect(countSeverities([f({ severity: 'critical' }), f({ severity: 'info' }), f({ severity: 'low' })], [])).toEqual({ critical: 1, high: 0, medium: 0, low: 2 })
  })

  it('"Blocks a push" follows what --strict would do: none, the count, an unfinished scan, or too many high findings together', () => {
    const base = { view: 'code' as const, counts: { critical: 0, high: 0, medium: 0, low: 0 }, blocking: 0, degraded: false, notChecked: false }
    expect(buildSummary({ ...base, strictWouldExit: 0 }).blocks).toBe('none')
    expect(buildSummary({ ...base, blocking: 2, strictWouldExit: 1 }).blocks).toBe('2 findings')
    expect(buildSummary({ ...base, blocking: 1, strictWouldExit: 1 }).blocks).toBe('1 finding')
    expect(buildSummary({ ...base, degraded: true, strictWouldExit: 1 }).blocks).toBe('the scan did not finish')
    expect(buildSummary({ ...base, strictWouldExit: 1 }).blocks).toBe('too many high findings together')
    expect(buildSummary({ ...base, view: 'agents', strictWouldExit: null }).blocks).toBe('none')
  })

  it('the agents summary counts what is not followed; the code views count findings with the severity split', () => {
    expect(buildSummary({ view: 'agents', counts: { critical: 0, high: 1, medium: 0, low: 0 }, blocking: 0, strictWouldExit: null, degraded: false, notChecked: false }).head).toBe('1 not followed')
    expect(buildSummary({ view: 'full', counts: { critical: 0, high: 0, medium: 0, low: 1 }, blocking: 0, strictWouldExit: 0, degraded: false, notChecked: false })).toMatchObject({ head: '1 finding', showSplit: true, next: 'review the report' })
  })
})

describe('which view was asked for', () => {
  const none = (): boolean => false
  const folder = (name: string) => (n: string): boolean => n === name
  it('no word: code here; a path: code there; a view word: that view here; two words: view and path', () => {
    expect(parseScanArgs([], none)).toEqual({ ok: true, mode: 'code', path: undefined, hint: null })
    expect(parseScanArgs(['./app'], none)).toEqual({ ok: true, mode: 'code', path: './app', hint: null })
    expect(parseScanArgs(['full'], none)).toEqual({ ok: true, mode: 'full', path: undefined, hint: null })
    expect(parseScanArgs(['agents', './app'], none)).toEqual({ ok: true, mode: 'agents', path: './app', hint: null })
    expect(parseScanArgs(['pr'], none)).toMatchObject({ mode: 'pr' })
  })
  it('a one-word view that is also a folder here is the folder, with a hint', () => {
    expect(parseScanArgs(['agents'], folder('agents'))).toEqual({ ok: true, mode: 'code', path: 'agents', hint: 'to check agent setup: shipguard scan agents .' })
    expect(parseScanArgs(['full'], folder('agents'))).toMatchObject({ mode: 'full', path: undefined })
  })
  it('two words with a first word that is no view, or three words, are refused', () => {
    expect(parseScanArgs(['bogus', './app'], none).ok).toBe(false)
    expect(parseScanArgs(['full', 'a', 'b'], none).ok).toBe(false)
  })
})
