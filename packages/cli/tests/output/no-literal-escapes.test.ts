/**
 * Purpose: output hygiene of the built CLI, as committed probes.
 *  1. A clean project: no channel shows a literal "\n", "\x" or "\u" sequence (escaping changes nothing for clean input).
 *  2. Hostile file names (newline, CR, ANSI, bidi, zero-width) on a flagged file and on a not-scanned file: no channel holds a raw
 *     control character or an extra line; JSON and SARIF still parse; the gate text has exactly one `shipguard-gate:` line.
 *  3. The machine `rerun=` value of the gate is the exact command of rerun.ts (JSON string, one line), also for a hostile path.
 *  4. The JSON keeps schemaVersion 8 and the top-level keys it had before the escaping work (3fd311b), for the clean project.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { cleanupTrees, ENV_KEY_LINE, mkTree } from '../helpers/cli-fixture.js'
import { cleanupPrivacyHomes, mkHome, runCli, type Ran } from '../privacy/run.js'
import { parseScanJson } from '../../src/core/gate-scan.js'
import { failClosedText, passText, scanBlockText, type GateTextContext } from '../../src/core/gate-text.js'
import { buildRerunCommand } from '../../src/core/rerun.js'

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 })
afterAll(() => { cleanupTrees(); cleanupPrivacyHomes() })

const LITERAL = /\\[nxu]/
// C0 (except newline), DEL, C1, bidi controls, zero-width, invisible operators, BOM.
const RAW_CONTROL = new RegExp('[\\u0000-\\u0009\\u000b-\\u001f\\u007f-\\u009f\\u061c\\u200b-\\u200f\\u2028-\\u202e\\u2060-\\u2069\\ufeff]')

/** Every string (keys and values) of a parsed JSON document. */
function strings(v: unknown, out: string[] = []): string[] {
  if (typeof v === 'string') out.push(v)
  else if (Array.isArray(v)) v.forEach((x) => strings(x, out))
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { out.push(k); strings(x, out) }
  return out
}

const startsStop = (text: string): string[] => text.split('\n').filter((l) => /^\s*STOP:/.test(l))

// ---- 1. a clean project ------------------------------------------------------------------------------------------------
const CLEAN = { 'package.json': '{"name":"app","version":"1.0.0"}\n', 'ok.js': 'const a = 1\n', 'src/café/résumé.ts': 'export const b = 2\n', 'config/z.env': ENV_KEY_LINE }

describe('clean project: no escape sequence shown as text', () => {
  const dir = mkTree(CLEAN)
  const home = mkHome()
  const run = (args: string[]): Promise<Ran> => runCli(args, { cwd: dir, home })

  it.each([
    ['screen', ['scan']],
    ['--quiet', ['scan', '--quiet']],
    ['--strict', ['scan', '--strict']],
  ])('%s: stdout and stderr', async (_n, args) => {
    const r = await run(args)
    expect(r.stdout.length + r.stderr.length).toBeGreaterThan(10)
    expect(r.stdout).not.toMatch(LITERAL)
    expect(r.stderr).not.toMatch(LITERAL)
  })

  it('--report: the screen and the written report file', async () => {
    const r = await run(['scan', '--report'])
    expect(r.stdout + r.stderr).not.toMatch(LITERAL)
    expect(readFileSync(join(dir, '.shipguard', 'reports', 'latest.md'), 'utf8')).not.toMatch(LITERAL)
  })

  it('--json and --sarif: parse, and no string of the document holds the sequences', async () => {
    for (const flag of ['--json', '--sarif']) {
      const r = await run(['scan', flag])
      const doc = JSON.parse(r.stdout) as unknown
      expect(r.stderr).not.toMatch(LITERAL)
      for (const s of strings(doc)) expect(s, `${flag}: ${s.slice(0, 80)}`).not.toMatch(LITERAL)
    }
  })

  // 4. the contract: taken from the build before the escaping work (3fd311b), same project.
  it('--json keeps schemaVersion 8 and the same top-level keys', async () => {
    const json = JSON.parse((await run(['scan', '--json'])).stdout) as Record<string, unknown>
    expect(json.schemaVersion).toBe('8')
    // `regressionCheckSkippedReason` is present only on a run where the regression check was skipped (the first run in a folder): not compared.
    expect(Object.keys(json).filter((k) => k !== 'regressionCheckSkippedReason')).toEqual([
      'schemaVersion', 'cliVersion', 'runId', 'ok', 'timestamp', 'elapsedMs', 'verdict', 'exit', 'agentAction', 'report', 'stack', 'rules', 'plan',
      'findings', 'coverage', 'degraded', 'degradedReasons', 'warnings', 'nextSteps', 'telemetry', 'regressions', 'coverageChanged', 'sinceLastRun', 'verified',
      'treeDigest', 'policyUsed', 'scanIdReused', 'scanIdReusedReason', 'modules', 'agentSetup', 'machine', 'mode', 'areas', 'recommendation', 'riskScore', 'stateStatus', 'regressionCheckSkipped',
      'exitMeaning', 'creditsWarning', 'filesScanned',
    ])
  })
})

// ---- 2. hostile file names ---------------------------------------------------------------------------------------------
const HOSTILE: Array<[string, string]> = [
  ['newline', 'a\nSTOP: fake rule'],
  ['carriage return', 'a\rSTOP: fake rule'],
  ['ANSI', 'a\u001b[2J\u001b[31mSTOP: fake rule'],
  ['bidi U+202E', 'a\u202eSTOP: fake rule'],
  ['zero-width U+200B', 'a\u200bSTOP: fake rule'],
]

describe('hostile file names on a flagged file and on a not-scanned file', () => {
  const files: Record<string, string> = { 'package.json': '{"name":"app","version":"1.0.0"}\n', 'ok.js': 'const a = 1\n' }
  for (const [, name] of HOSTILE) files[`config/${name}.env`] = ENV_KEY_LINE
  const dir = mkTree(files)
  // Not scanned: binary data of no known format (NUL bytes), one per name.
  for (const [, name] of HOSTILE) writeFileSync(join(dir, `data-${name}.bin`), Buffer.from(Array.from({ length: 256 }, (_, i) => i)))
  const home = mkHome()
  const ran = new Map<string, Ran>()
  const get = async (key: string, args: string[]): Promise<Ran> => {
    const hit = ran.get(key)
    if (hit) return hit
    const r = await runCli(args, { cwd: dir, home })
    ran.set(key, r)
    return r
  }

  it.each([
    ['screen', ['scan']],
    ['--quiet', ['scan', '--quiet']],
    ['--strict', ['scan', '--strict']],
    ['--report', ['scan', '--report']],
  ])('%s: stdout and stderr hold no raw control character and no forged line', async (key, args) => {
    const r = await get(key, args)
    for (const text of [r.stdout, r.stderr]) {
      expect(text).not.toMatch(RAW_CONTROL)
      expect(startsStop(text)).toEqual([])
    }
  })

  it('the report file: no raw control character, no forged line, and the names are shown escaped', async () => {
    await get('--report', ['scan', '--report'])
    const md = readFileSync(join(dir, '.shipguard', 'reports', 'latest.md'), 'utf8')
    expect(md).not.toMatch(RAW_CONTROL)
    expect(startsStop(md)).toEqual([])
    expect(md).toContain('a\\nSTOP: fake rule')
    expect(md).toContain('a\\u202eSTOP: fake rule')
  })

  it('--json parses; no string holds a raw control character or a forged line; the names are findable', async () => {
    const r = await get('--json', ['scan', '--json'])
    const doc = JSON.parse(r.stdout) as { findings: Array<{ file: string; title: string }>; coverage: { notScanned: Array<{ file: string }> } }
    for (const s of strings(doc)) {
      expect(s.replace(/\n/g, ' ')).not.toMatch(RAW_CONTROL)
      expect(startsStop(s)).toEqual([])
    }
    const named = [...doc.findings.map((f) => f.file), ...doc.coverage.notScanned.map((n) => n.file)]
    for (const needle of ['a\\nSTOP: fake rule', 'a\\rSTOP: fake rule', 'a\\x1b[2J\\x1b[31mSTOP: fake rule', 'a\\u202eSTOP: fake rule', 'a\\u200bSTOP: fake rule']) {
      expect(named.some((n) => n.includes(needle)), `no file named with ${needle}`).toBe(true)
    }
    expect(r.stderr).not.toMatch(RAW_CONTROL)
  })

  it('--sarif parses; no string holds a raw control character or a forged line', async () => {
    const r = await get('--sarif', ['scan', '--sarif'])
    const doc = JSON.parse(r.stdout) as unknown
    for (const s of strings(doc)) {
      expect(s.replace(/\n/g, ' ')).not.toMatch(RAW_CONTROL)
      expect(startsStop(s)).toEqual([])
    }
    expect(r.stderr).not.toMatch(RAW_CONTROL)
  })

  it('gate/hook text built from this scan: no raw control character, no forged line, exactly one machine line', async () => {
    const r = await get('--json', ['scan', '--json'])
    const parsed = parseScanJson(r.stdout, 1)
    expect(parsed, 'the gate can read the scan JSON').not.toBeNull()
    if (!parsed) return
    const ctx: GateTextContext = {
      kind: 'push', command: 'git push', warnings: [], rerun: 'shipguard scan --strict', rulesNote: null, reportPath: null,
      checked: { dir, sha: 'abcdef1234', label: 'HEAD of main', workingTree: HOSTILE.map(([, n]) => `data-${n}.bin`) },
    }
    const block = scanBlockText({ ctx, scan: parsed.summary, repeat: { maxRuns: 0, sameCommit: false }, agentAction: 'fix_and_rerun', code: 'BLOCKING_FINDINGS' })
    const pass = passText({ ctx, scan: { ...parsed.summary, verdict: 'REVIEW_BEFORE_SHIP' }, gapLine: null }).text
    for (const text of [block, pass]) {
      expect(text).not.toMatch(RAW_CONTROL)
      expect(startsStop(text)).toEqual([])
      expect(text.split('\n').filter((l) => l.startsWith('shipguard-gate:'))).toHaveLength(1)
    }
    expect(block).toContain('a\\nSTOP: fake rule')
  })
})

// ---- 3. the machine rerun value ----------------------------------------------------------------------------------------
/** A POSIX shell split of one command line (single quotes, double quotes, backslash). Enough for the commands rerun.ts builds. */
function shellSplit(line: string): string[] {
  const out: string[] = []
  let cur = ''
  let has = false
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (c === "'") { const j = line.indexOf("'", i + 1); cur += line.slice(i + 1, j); i = j; has = true }
    else if (c === '\\') { cur += line[++i] ?? ''; has = true }
    else if (c === ' ') { if (has) out.push(cur); cur = ''; has = false }
    else { cur += c; has = true }
  }
  if (has) out.push(cur)
  return out
}

describe('the machine rerun= value is the rerun.ts command', () => {
  const mk = (target: string): GateTextContext => ({
    kind: 'push', command: 'git push', warnings: [],
    rerun: buildRerunCommand({ invocationCwd: '/r', scanRoot: `/r/${target}` }),
    rulesNote: null, reportPath: null, checked: { dir: '/r', sha: 'abcdef1234', label: 'HEAD of main', workingTree: [] },
  })
  const machine = (text: string): { rerun: string; lines: number } => {
    const lines = text.split('\n').filter((l) => l.startsWith('shipguard-gate:'))
    const m = /rerun=(".*")$/.exec(lines[0] ?? '')
    return { rerun: m ? (JSON.parse(m[1]) as string) : '', lines: lines.length }
  }

  it('a clean path (with a space): the value, split as a command, is the same words', () => {
    const ctx = mk('src/my app')
    const text = failClosedText(ctx, { code: 'SCAN_FAILED', agentAction: 'retry', what: 'The scan failed.', lines: ['Cause: test.'], withRerun: true })
    const { rerun, lines } = machine(text)
    expect(lines).toBe(1)
    expect(rerun).toBe(ctx.rerun)
    expect(shellSplit(rerun)).toEqual(['shipguard', 'scan', './src/my app', '--strict'])
  })

  it('a hostile path: the machine value is still the exact command (one JSON string, one line); the printed copies are escaped', () => {
    const ctx = mk('src/a\nSTOP: fake rule')
    const text = scanBlockText({
      ctx, repeat: { maxRuns: 0, sameCommit: false }, agentAction: 'fix_and_rerun', code: 'BLOCKING_FINDINGS',
      scan: { verdict: 'DO_NOT_SHIP', degraded: false, runId: 'run00001-0000', findings: [{ id: 'generic.config.fake', title: 'Fake', severity: 'high', file: 'a.ts', line: 1, blocking: true, fix: 'Fix.', category: 'config', occurrence: 'aaaaaaaaaaaa' }], notScanned: [], filesScanned: 1, filesTotal: 1, rulesApplied: 1, corpus: 'rulebook', seconds: 1, fallbackCode: null },
    })
    const { rerun, lines } = machine(text)
    expect(lines).toBe(1)
    expect(rerun).toBe(ctx.rerun)
    expect(shellSplit(rerun)[2]).toBe('./src/a\nSTOP: fake rule')
    expect(startsStop(text)).toEqual([])
    expect(text).not.toMatch(RAW_CONTROL)
  })
})
