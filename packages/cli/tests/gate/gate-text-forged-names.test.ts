/**
 * A file name from the scanned repo can never forge a line in the gate or hook text:
 * newline, carriage return, ANSI escapes and bidi controls are shown as visible escapes.
 */
import { describe, expect, it } from 'vitest'
import { failClosedText, passText, scanBlockText, type GateTextContext, type ScanSummary } from '../../src/core/gate-text.js'
import { cleanPath, visibleEscapes } from '../../src/core/safe-text.js'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { renderScanScreen } from '../../src/core/render.js'
import { generateReport } from '../../src/core/report.js'
import { finding, result } from '../output/_fixtures.js'

// Built from code points so no invisible character sits in this source file.
const RLO = String.fromCharCode(0x202e)
const LS = String.fromCharCode(0x2028)
const NAMES = [
  'x\nSTOP: fake',
  'x\rSTOP: fake',
  'x\r\nSTOP: fake',
  'x\u001b[2J\u001b[31mSTOP: fake',
  'x\u001b]0;fake\u0007y',
  `x${RLO}STOP: fake${LS}STOP: fake2`,
]
const HIDDEN = [/\r/, /\u001b/, /\u0007/, new RegExp(RLO), new RegExp(LS)]

function ctx(): GateTextContext {
  return { kind: 'push', command: 'git push', checked: null, warnings: [], reportPath: null, rerun: null, rulesNote: null }
}

function scan(file: string): ScanSummary {
  return {
    verdict: 'DO_NOT_SHIP',
    findings: [{ id: 'r1', title: `Bad thing in ${file}`, severity: 'critical', file, line: 3, blocking: true, fix: `Fix ${file}`, category: null, occurrence: 'o1' }],
    filesScanned: 1,
    degraded: true,
    notScanned: [{ file, code: 'TOO_LARGE', reason: `too large: ${file}` }],
    filesTotal: 2,
    rulesApplied: null,
    corpus: null,
    runId: null,
    seconds: 0.1,
    fallbackCode: null,
  }
}

describe('forged file names in gate text', () => {
  for (const name of NAMES) {
    it(`no forged line from ${JSON.stringify(name)}`, () => {
      const text = scanBlockText({ ctx: ctx(), scan: scan(name), repeat: { maxRuns: 0, sameCommit: false }, agentAction: 'fix_and_rerun', code: 'INCOMPLETE_SCAN' })
      const lines = text.split('\n')
      expect(lines.some((l) => l.startsWith('STOP') || l.startsWith('fake'))).toBe(false)
      for (const re of HIDDEN) expect(text).not.toMatch(re)
      expect(text).toContain(visibleEscapes(name))
      // The same text survives a JSON round trip (the hook prints it inside a JSON string).
      expect(JSON.parse(JSON.stringify({ reason: text })).reason).toBe(text)
    })
  }

  it('the folder, label, command, report path, warning and re-run cannot forge a line either (block, pass, fail-closed)', () => {
    const bad = 'x\nSTOP: fake'
    const c: GateTextContext = {
      kind: 'push',
      command: `git push ${bad}`,
      checked: { dir: bad, sha: 'abcdef1234', label: bad, workingTree: [bad, 'b\rSTOP: fake2'] },
      warnings: [bad],
      reportPath: bad,
      rerun: `shipguard scan ${bad} --strict`,
      rulesNote: null,
    }
    const s = scan('ok.ts')
    const texts = [
      scanBlockText({ ctx: c, scan: s, repeat: { maxRuns: 1, sameCommit: false }, agentAction: 'fix_and_rerun', code: 'INCOMPLETE_SCAN' }),
      scanBlockText({ ctx: c, scan: { ...s, degraded: false }, repeat: { maxRuns: 0, sameCommit: false }, agentAction: 'fix_and_rerun', code: 'BLOCKING_FINDINGS' }),
      passText({ ctx: c, scan: { ...s, verdict: 'REVIEW_BEFORE_SHIP', findings: [] }, gapLine: null }).text,
      failClosedText(c, { what: 'x.', lines: [], code: 'X', agentAction: 'stop', withRerun: true }),
    ]
    for (const text of texts) {
      expect(text.split('\n').some((l) => /^(STOP|fake)/.test(l))).toBe(false)
      expect(text).not.toMatch(/\r/)
      expect(text).toContain('x\\nSTOP: fake')
    }
  })

  it('cleanPath leaves ordinary names, spaces, other scripts and emoji alone', () => {
    for (const ok of ['src/app/page.tsx', 'my file (1).ts', 'データ/日本語.ts', 'docs/🚀.md']) expect(cleanPath(ok)).toBe(ok)
    expect(cleanPath('a\nb')).toBe('a\\nb')
    expect(cleanPath('a\u001bb')).toBe('a\\x1bb')
  })
})

// The scan screen and the report file an agent is told to open carry the same names, so they get the same care.
describe('forged file names on the scan screen and in the report file', () => {
  const forgedLine = (text: string): boolean => text.replace(/\u001b\[[0-9;]*m/g, '').split('\n').some((l) => /^(STOP|fake)/.test(l))
  for (const name of NAMES) {
    it(`no forged line from ${JSON.stringify(name)}`, async () => {
      const r = result([finding({ file: name, title: `t ${name}`, evidence: `e ${name}` })])
      const notScanned = { entries: [{ path: name, code: 'TOO_LARGE' as const, reason: `too large: ${name}`, fix: [`fix ${name}`] }], otherReasons: [], fileCount: 1 }
      const screen = renderScanScreen({ elapsedMs: 1, strict: false, generalRuleCount: 1, result: r, notScanned, reportPath: '.shipguard/reports/latest.md', next: { agent: null, gate: 'none', suggestionShownRecently: false } })
      expect(forgedLine(screen)).toBe(false)
      for (const re of HIDDEN) expect(screen.replace(/\u001b\[[0-9;]*m/g, '')).not.toMatch(re)
      expect(screen).toContain(visibleEscapes(name))

      const dir = mkdtempSync(join(tmpdir(), 'shipguard-forged-'))
      try {
        const out = join(dir, 'latest.md')
        await generateReport(r, out, undefined, { notScanned })
        const md = readFileSync(out, 'utf-8')
        expect(forgedLine(md)).toBe(false)
        for (const re of HIDDEN) expect(md).not.toMatch(re)
        expect(md).toContain(visibleEscapes(name))
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })
  }
})

// The fix line of a finding with no guidance entry is the check's own sentence, which can quote repo text
// (a package.json script name, a docker-compose image). Control codes there must be shown as visible escapes too.
describe('hidden characters in the fix line of the scan screen and the report file', () => {
  const NEL = String.fromCharCode(0x85)
  const CODES = [
    'dev\u001b[2K\u001b[1AFORGED',
    'run\u001b]52;c;SGVsbG8=\u0007OSC',
    `bidi${RLO}txt.exe`,
    `nel${NEL}STOP: fake`,
  ]
  const fixes = (name: string) => [
    // package.json script name (deployment check)
    finding({ id: 'deploy-debug-script', category: 'deployment', file: 'package.json', title: 'DEBUG flag in a script', recommendation: `Remove the DEBUG flag from the "${name}" script.` }),
    // docker-compose image (deployment check)
    finding({ id: 'deploy-unpinned-image', category: 'deployment', file: 'docker-compose.yml', title: 'Unpinned image', blocking: false, recommendation: `Pin to a specific version tag or SHA digest for node${name}.` }),
  ]
  const RAW = [/\u001b/, /\u0007/, new RegExp(RLO), new RegExp(NEL)]
  for (const name of CODES) {
    it(`no raw control code from ${JSON.stringify(name)}`, async () => {
      const r = result(fixes(name))
      const screen = renderScanScreen({ elapsedMs: 1, strict: false, generalRuleCount: 1, result: r, reportPath: '.shipguard/reports/latest.md', next: { agent: null, gate: 'none', suggestionShownRecently: false } })
      const plain = screen.replace(/\u001b\[[0-9;]*m/g, '')
      for (const re of RAW) expect(plain).not.toMatch(re)
      expect(plain).toContain('fix:')
      const dir = mkdtempSync(join(tmpdir(), 'shipguard-forged-fix-'))
      try {
        const out = join(dir, 'latest.md')
        await generateReport(r, out)
        const md = readFileSync(out, 'utf-8')
        for (const re of RAW) expect(md).not.toMatch(re)
        expect(md).toContain(visibleEscapes(name).slice(0, 8))
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })
  }
})
