/**
 * A scan folder removed AFTER the scan's "folder still there" check, right before the report folder is created, must end the
 * scan, never hang, and must say that the folder is gone. Fail-before: the relative recursive mkdir of the report folder never ended.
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

describe('scan folder removed just before the report folder is created', () => {
  it('ends (no hang) and reports that the folder no longer exists', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sg-vanish-late-'))
    dirs.push(dir)
    mkdirSync(join(dir, 'src'), { recursive: true })
    writeFileSync(join(dir, 'package.json'), '{"name":"x"}')
    writeFileSync(join(dir, 'src', 'a.js'), 'const a = 1\n')
    const res = await spawnNode(distCli, ['scan', '--json'], {
      cwd: dir,
      timeoutMs: 20_000, // kills the child process group if the bug is back
      env: { PATH: process.env.PATH, NODE_OPTIONS: `--require=${preload}`, SG_VANISH_DIR: dir },
    })
    expect(res.timedOut, 'scan hung after its folder was removed late').toBe(false)
    // The scan itself finished before the folder went away, and a failed report write never changes its result (scan.ts);
    // what must hold is that it ends, and says out loud that the folder is gone.
    expect([0, 3]).toContain(res.code)
    expect(res.stderr).toContain('no longer exists')
  }, 30_000)
})
