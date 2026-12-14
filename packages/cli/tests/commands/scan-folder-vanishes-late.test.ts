/**
 * A scan folder removed AFTER the scan's "folder still there" check, right before the report folder is created, must end the
 * scan with exit 3 (runtime error), say on stderr that the folder is gone, and print no result that reads as a pass.
 * Fail-before: the relative recursive mkdir of the report folder never ended (the run hit its kill timeout).
 */
import { describe, it, expect, afterEach, beforeAll } from 'vitest'
import { execSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnNode } from '../helpers/spawn-cli.js'

const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../')
const distCli = resolve(pkgRoot, 'dist/cli.js')
const preload = resolve(pkgRoot, 'tests/helpers/vanish-late-preload.cjs')
const dirs: string[] = []

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

beforeAll(() => {
  if (!existsSync(distCli)) execSync('npx tsup', { cwd: pkgRoot, stdio: 'inherit' })
}, 180_000)

async function scanThatLosesItsFolder(args: string[]) {
  const dir = mkdtempSync(join(tmpdir(), 'sg-vanish-late-'))
  dirs.push(dir)
  mkdirSync(join(dir, 'src'), { recursive: true })
  writeFileSync(join(dir, 'package.json'), '{"name":"x"}')
  writeFileSync(join(dir, 'src', 'a.js'), 'const a = 1\n')
  // Its own empty home: the run never reads this machine's real home (a signed-in login would make it wait on a token refresh).
  const home = mkdtempSync(join(tmpdir(), 'sg-vanish-late-home-'))
  dirs.push(home)
  return spawnNode(distCli, ['scan', ...args], {
    cwd: dir,
    timeoutMs: 20_000, // kills the child process group if the bug is back
    env: { PATH: process.env.PATH, HOME: home, NODE_OPTIONS: `--require=${preload}`, SG_VANISH_DIR: dir },
  })
}

describe('scan folder removed just before the report folder is created', () => {
  it('ends with exit 3, says the folder is gone and prints no pass', async () => {
    const res = await scanThatLosesItsFolder([])
    expect(res.timedOut, 'scan hung after its folder was removed late').toBe(false)
    expect(res.code).toBe(3)
    expect(res.stderr).toContain('no longer exists')
    expect(res.stdout + res.stderr).not.toMatch(/SAFE_TO_SHIP|SAFE/)
  }, 30_000)

  it('--json: exit 3 and an error object, no result that reads as a pass', async () => {
    const res = await scanThatLosesItsFolder(['--json'])
    expect(res.timedOut, 'scan hung after its folder was removed late').toBe(false)
    expect(res.code).toBe(3)
    expect(res.stderr).toContain('no longer exists')
    expect(res.stdout).not.toMatch(/SAFE_TO_SHIP|"recommendation"|"verdict"/)
    const out = JSON.parse(res.stdout) as { ok?: boolean; error?: { code?: string } }
    expect(out.ok).toBe(false)
    expect(out.error?.code).toBe('INTERNAL_ERROR')
  }, 30_000)
})
