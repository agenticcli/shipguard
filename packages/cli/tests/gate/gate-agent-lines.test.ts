/**
 * 0.15 (M1 b): the agent lines of the gate text come in proof order: every stop, then every proven fact (confidence
 * HIGH), then at most 5 others, then the files listed as not scanned. The rest stays in the report file.
 */
import { describe, expect, it } from 'vitest'
import { OTHERS_CAP, passText, proofClasses, scanBlockText, type GateFinding, type GateTextContext, type ScanSummary } from '../../src/core/gate-text.js'
import { parseScanJson } from '../../src/core/gate-scan.js'

const finding = (id: string, over: Partial<GateFinding> = {}): GateFinding => ({
  id, title: `title ${id}`, severity: 'high', file: `${id}.ts`, line: 1, blocking: false, fix: `fix ${id}`, category: 'auth', confidence: 'MEDIUM', occurrence: id, ...over,
})

const ctx: GateTextContext = {
  kind: 'push', command: 'git push', warnings: [], rerun: 'shipguard scan --strict', rulesNote: null, reportPath: '.shipguard/reports/latest.md',
  checked: { dir: '/r', sha: 'abcdef1234', label: 'HEAD of main', workingTree: [] },
}

const scan = (findings: GateFinding[], over: Partial<ScanSummary> = {}): ScanSummary => ({
  verdict: findings.some((f) => f.blocking) ? 'DO_NOT_SHIP' : findings.length > 0 ? 'REVIEW_BEFORE_SHIP' : 'SAFE_TO_SHIP',
  findings, filesScanned: 10, degraded: false, notScanned: [], filesTotal: 10, rulesApplied: 36, corpus: 'general', runId: 'run00001', seconds: 1, fallbackCode: null, ...over,
})

const idsIn = (text: string): string[] => [...text.matchAll(/ (\w+)\.ts:1 /g)].map((m) => m[1])

describe('proofClasses', () => {
  it('stops are the blocking findings, proven facts the HIGH ones that do not stop, others the rest', () => {
    const c = proofClasses([
      finding('o1'), finding('p1', { confidence: 'HIGH' }), finding('s1', { blocking: true, confidence: 'LOW' }), finding('o2', { confidence: 'LOW' }), finding('n1', { confidence: null }),
    ])
    expect(c.stops.map((f) => f.id)).toEqual(['s1'])
    expect(c.proven.map((f) => f.id)).toEqual(['p1'])
    expect(c.others.map((f) => f.id).sort()).toEqual(['n1', 'o1', 'o2'])
  })
})

describe('the blocked text', () => {
  it('lists ALL stops, then the proven facts, then at most 5 others with a count, in that order', () => {
    const stops = Array.from({ length: 6 }, (_, i) => finding(`s${i}`, { blocking: true, severity: 'critical' }))
    const proven = Array.from({ length: 3 }, (_, i) => finding(`p${i}`, { confidence: 'HIGH' }))
    const others = Array.from({ length: 8 }, (_, i) => finding(`o${i}`, { severity: 'low' }))
    const text = scanBlockText({ ctx, scan: scan([...others, ...proven, ...stops]), repeat: { maxRuns: 0, sameCommit: false }, agentAction: 'fix_and_rerun', code: 'BLOCKING_FINDINGS' })
    const ids = idsIn(text)
    expect(ids.slice(0, 6)).toEqual(stops.map((f) => f.id).sort())
    expect(ids.slice(6, 9).sort()).toEqual(['p0', 'p1', 'p2'])
    expect(ids.slice(9)).toHaveLength(OTHERS_CAP)
    expect(ids).toHaveLength(6 + 3 + OTHERS_CAP)
    expect(text).toContain('+3 more: see the report')
    expect(text.indexOf('Fix these 6')).toBeLessThan(text.indexOf('Also found, not blocking'))
  })

  it('names the notes after the findings and says they do not block', () => {
    const s = scan([finding('s0', { blocking: true })], { notScanned: [{ file: 'public/a.bin', code: 'UNSCANNED_UNKNOWN_BINARY', reason: 'binary data, unknown format', note: true }] })
    const text = scanBlockText({ ctx, scan: s, repeat: { maxRuns: 0, sameCommit: false }, agentAction: 'fix_and_rerun', code: 'BLOCKING_FINDINGS' })
    expect(text).toContain('Not scanned, not blocking (1 file')
    expect(text).toContain('public/a.bin  binary data, unknown format')
    expect(text.indexOf('s0.ts:1')).toBeLessThan(text.indexOf('public/a.bin'))
  })
})

describe('the pass text (REVIEW BEFORE SHIP)', () => {
  it('lists proven facts, at most 5 others and the notes, and says what is in the report', () => {
    const findings = [...Array.from({ length: 2 }, (_, i) => finding(`p${i}`, { confidence: 'HIGH' })), ...Array.from({ length: 7 }, (_, i) => finding(`o${i}`))]
    const s = scan(findings, { notScanned: [{ file: 'a.bin', code: 'UNSCANNED_UNKNOWN_BINARY', reason: 'binary data, unknown format', note: true }] })
    const { text, code } = passText({ ctx, scan: s, gapLine: null })
    expect(code).toBe('REVIEW_BEFORE_SHIP')
    const ids = idsIn(text)
    expect(ids.slice(0, 2)).toEqual(['p0', 'p1'])
    expect(ids).toHaveLength(2 + OTHERS_CAP)
    expect(text).toContain('+2 more: see the report')
    expect(text.indexOf('Also found')).toBeLessThan(text.indexOf('Not scanned, not blocking'))
    expect(text).toContain('a.bin  binary data, unknown format')
    expect(text.trimEnd().split('\n').pop()).toMatch(/^shipguard-gate: code=REVIEW_BEFORE_SHIP agentAction=proceed/)
  })

  it('a clean scan with nothing unscanned adds no lines', () => {
    const { text } = passText({ ctx, scan: scan([]), gapLine: null })
    expect(text).not.toContain('Also found')
    expect(text).not.toContain('Not scanned')
  })

  it('a scan with a note and no finding is REVIEW BEFORE SHIP with the file named', () => {
    const s = scan([], { verdict: 'REVIEW_BEFORE_SHIP', notScanned: [{ file: 'a.bin', code: 'UNSCANNED_UNKNOWN_BINARY', reason: 'binary data, unknown format', note: true }] })
    const { text } = passText({ ctx, scan: s, gapLine: null })
    expect(text).toContain('Verdict: REVIEW BEFORE SHIP')
    expect(text).toContain('a.bin')
  })
})

describe('reading the scan JSON', () => {
  const json = (over: Record<string, unknown>): string => JSON.stringify({
    recommendation: 'REVIEW_BEFORE_SHIP', verdict: { value: 'REVIEW_BEFORE_SHIP', complete: true }, degraded: false, filesScanned: 4, findings: [{ id: 'x', title: 'x', severity: 'low', file: 'x.ts', line: 1, confidence: 'HIGH' }], ...over,
  })

  it('a class note entry is a listed note and does not degrade; confidence is read', () => {
    const p = parseScanJson(json({ coverage: { discovered: 5, notScanned: [
      { file: 'a.bin', code: 'UNSCANNED_UNKNOWN_BINARY', bytes: null, counts: false, class: 'note' },
      { file: 'k.png', code: 'BINARY', bytes: null, counts: false, class: 'info' },
    ] } }), 1)!
    expect(p.summary.degraded).toBe(false)
    expect(p.summary.notScanned).toEqual([{ file: 'a.bin', code: 'UNSCANNED_UNKNOWN_BINARY', reason: 'binary data, unknown format', note: true }])
    expect(p.summary.findings[0].confidence).toBe('HIGH')
  })

  it('a stop entry is listed without the note flag; an entry from a 0.13 scan (no class) follows counts', () => {
    const p = parseScanJson(json({ degraded: true, verdict: { value: 'DO_NOT_SHIP', complete: false }, recommendation: 'DO_NOT_SHIP', coverage: { notScanned: [
      { file: 'l', code: 'SYMLINK_OUTSIDE_ROOT', bytes: null, counts: true, class: 'stop' },
      { file: 'old.bin', code: 'UNSCANNED_UNKNOWN_BINARY', bytes: null, counts: true },
      { file: 'img.png', code: 'BINARY', bytes: null, counts: false },
    ] } }), 1)!
    expect(p.summary.degraded).toBe(true)
    expect(p.summary.notScanned.map((n) => [n.file, Boolean(n.note)])).toEqual([['l', false], ['old.bin', false]])
  })
})
