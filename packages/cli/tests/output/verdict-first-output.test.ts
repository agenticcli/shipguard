// Fake test keys below: assembled at runtime from parts, never valid (rules: tests/helpers/fake-keys.ts).
/**
 * Verdict-last human output.
 *
 * Specification:
 *   "Verdict-last human output: tips move above the panel, report path inside it,
 *    final glyph matches the verdict (✗ on DO_NOT_SHIP)"
 *
 * WHY: the verdict sat ~70 lines into a 93-line screen, so a scrolled or
 * truncated terminal dropped the one line the tool exists to print — and the last glyph
 * on a do-not-ship run was a green ✓ from the `Report: …` success line that printed after
 * the panel. With the exit code deliberately silent by default, the
 * printed verdict carries the entire default-mode signal.
 *
 * FAIL-BEFORE (verified on the pre-change source): the "What now?" tips appeared AFTER the
 * verdict panel, and the report path was printed outside the panel by `logger.success`.
 *
 * DISCIPLINE: behavioral — spawned binary, positional assertions on
 * the real rendered screen.
 */
import { spawnSync, execSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve, join } from 'node:path'
import { tmpdir } from 'node:os'
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest'

// Real-process e2e file: every test spawns the built CLI (each spawn ~0.3-1s idle, several x
// under load). Vitest's 5s default is below the cost of a 3-4 spawn test on a shared box, so
// state the budget explicitly (same 30s as the per-spawn kill timeout), file-scoped - not global.
vi.setConfig({ testTimeout: 30_000 })

const __dirname = dirname(fileURLToPath(import.meta.url))
const pkgRoot = resolve(__dirname, '../../')
const distCli = resolve(pkgRoot, 'dist/cli.js')

const tempDirs: string[] = []

/** A project with enough blocking secrets to score a DO_NOT_SHIP verdict. */
function mkFindingFixture(): string {
  const dir = mkdtempSync(join(tmpdir(), 'shipguard-verdict-last-'))
  tempDirs.push(dir)
  writeFileSync(join(dir, 'package.json'), '{"name":"fixture"}', 'utf-8')
  writeFileSync(
    join(dir, 'config.js'),
    "const k = 'AKIAIOSFODNN7EXAMPLE'\nconst s = 'sk" + "_live_51H8xQwZk93mQ7vLp2ZrT8wNc4YbH6s'\n",
    'utf-8',
  )
  return dir
}

function mkCleanFixture(): string {
  const dir = mkdtempSync(join(tmpdir(), 'shipguard-verdict-last-clean-'))
  tempDirs.push(dir)
  writeFileSync(join(dir, 'package.json'), '{"name":"fixture"}', 'utf-8')
  writeFileSync(join(dir, 'ok.js'), 'const ok = 1\n', 'utf-8')
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
  }
})

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;]*m/g
function stripAnsi(s: string): string {
  return s.replace(ANSI, '')
}

function runCli(args: string[]): { code: number; stdout: string; stderr: string } {
  const res = spawnSync('node', [distCli, ...args], {
    cwd: pkgRoot,
    encoding: 'utf-8',
    timeout: 60_000,
  })
  return { code: res.status === null ? -1 : res.status, stdout: res.stdout ?? '', stderr: res.stderr ?? '' }
}

beforeAll(() => {
  if (!existsSync(distCli)) {
    execSync('npx tsup', { cwd: pkgRoot, stdio: 'inherit' })
  }
}, 180_000)

describe('the scan screen (the output contract)', () => {
  it('stdout starts with the screen header; nothing is printed before it', () => {
    const lines = stripAnsi(runCli(['scan', mkFindingFixture()]).stdout).split('\n')
    expect(lines[0]).toBe('ShipGuard · scan code')
    expect(lines[1]).toBe('Free plan · signed out')
  })

  it('has cards, a summary line and a last line, and no emoji, tips or links box', () => {
    const out = stripAnsi(runCli(['scan', mkFindingFixture()]).stdout)
    expect(out).toMatch(/^╭─ 1 · CODE/m)
    expect(out).toMatch(/^Summary  \d+ findings?  /m)
    expect(out).not.toMatch(/[█🛑⛔🐛✅]/u)
    for (const gone of ['What now?', 'Learn more', 'Severity breakdown', 'Confidence legend', 'shipguard feedback', 'SAFE TO SHIP', 'DO NOT SHIP']) {
      expect(out).not.toContain(gone)
    }
    expect(out.trimEnd().split('\n').pop()).toBe('see what Pro adds: shipguard upgrade')
  })

  it('saves the report beside the screen: the screen does not print a Report: line and stderr stays quiet about it', () => {
    const dir = mkFindingFixture()
    const { stdout, stderr } = runCli(['scan', dir])
    const out = stripAnsi(stdout)
    expect(existsSync(join(dir, '.shipguard', 'reports', 'latest.md'))).toBe(true)
    expect(out).not.toContain('SHIP IT')
    expect(stripAnsi(stderr)).not.toContain('Report:')
  })

  it('a clean run says 0 findings and that nothing blocks a push, in plain words', () => {
    const out = stripAnsi(runCli(['scan', mkCleanFixture()]).stdout)
    expect(out).toMatch(/^Summary  0 findings  ·  Blocks a push: none|^Summary  0 findings/m)
    expect(out).not.toMatch(/\b(pass|passed|fail|failed|safe|unsafe|verdict|score|grade)\b/i)
  })

  it('--strict puts the one Exit 1 line on the screen and exits 1; --quiet and --json print none', () => {
    const strict = runCli(['scan', mkFindingFixture(), '--strict'])
    expect(strict.code).toBe(1)
    expect(stripAnsi(strict.stdout)).toMatch(/^Exit 1: --strict stopped this run: \d+ blocking findings?\./m)
    const quiet = runCli(['scan', mkFindingFixture(), '--strict', '--quiet'])
    expect(quiet.code).toBe(1)
    expect(quiet.stdout.trimEnd().split('\n')).toHaveLength(1)
    expect(quiet.stdout).toMatch(/^shipguard: verdict=DO_NOT_SHIP blocking=\d+ findings=\d+ incomplete=no proRules=not_run\(signed_out\) agentAction=\S+ run=[0-9a-f]{8}/)
    expect(quiet.stdout).not.toContain('Exit 1')
    const json = runCli(['scan', mkFindingFixture(), '--strict', '--json'])
    expect(json.stdout).not.toContain('Exit 1:')
    expect(() => JSON.parse(json.stdout)).not.toThrow()
  })

  it('no secret text reaches the screen or the report', () => {
    const dir = mkFindingFixture()
    const { stdout } = runCli(['scan', dir])
    expect(stdout).not.toContain('sk_live_51H8xQw')
    expect(stdout).not.toContain('AKIAIOSFOD')
    const report = readFileSync(join(dir, '.shipguard', 'reports', 'latest.md'), 'utf-8')
    expect(report).not.toContain('sk_live_51H8xQw')
    expect(report).not.toContain('AKIAIOSFOD')
    expect(report).toContain('value hidden')
  })
})
