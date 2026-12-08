/**
 * `scan --changed` must not report a file as missing just because it is not in the changed set.
 *
 * A real git repo (no mocks): middleware.ts is committed and untouched, an unrelated app-router file is edited. Only the
 * edited file is read in --changed mode, so any check that treats "not in the file list" as "not in the repo"
 * would raise a "no middleware.ts" finding. None may.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { scan } from '../../src/core/scanner.js'

const tempDirs: string[] = []
afterEach(() => {
  for (const d of tempDirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function git(dir: string, ...args: string[]): void {
  execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { stdio: 'ignore' })
}

function nextRepoWithUnrelatedEdit(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sg-changed-absence-'))
  tempDirs.push(dir)
  mkdirSync(join(dir, 'app', 'api', 'health'), { recursive: true })
  mkdirSync(join(dir, 'lib'), { recursive: true })
  writeFileSync(join(dir, 'package.json'), '{"dependencies":{"next":"15.0.0"}}\n')
  writeFileSync(join(dir, 'middleware.ts'), 'export function middleware() {}\n')
  writeFileSync(join(dir, 'app', 'api', 'health', 'route.ts'), 'export async function GET() { return Response.json({ ok: true }) }\n')
  writeFileSync(join(dir, 'lib', 'a.ts'), 'export const a = 1\n')
  execFileSync('git', ['init', '-q', '-b', 'main', dir], { stdio: 'ignore' })
  git(dir, 'add', '.')
  git(dir, 'commit', '-q', '-m', 'init')
  // An app-router file is edited: it tells the auth check "this is a Next.js app" while middleware.ts is not in the changed set.
  writeFileSync(join(dir, 'app', 'api', 'health', 'route.ts'), 'export async function GET() { return Response.json({ ok: false }) }\n')
  return dir
}

async function scanChanged(dir: string, changedOnly: boolean) {
  const origCwd = process.cwd()
  process.chdir(dir)
  try {
    return await scan({ changedOnly, generateReport: false, strict: false, json: false, reportPath: '.shipguard/reports/latest.md' })
  } finally {
    process.chdir(origCwd)
  }
}

describe('scan --changed: an unchanged file is not a missing file', () => {
  it('reports no "middleware" finding when middleware.ts exists but was not changed', async () => {
    const dir = nextRepoWithUnrelatedEdit()
    const result = await scanChanged(dir, true)
    expect(result.filesScanned).toBe(1) // only the route file: the --changed set really excludes middleware.ts
    const hits = result.findings.filter((f) => /middleware/i.test(f.title) || f.file === 'middleware.ts')
    expect(hits.map((f) => f.title)).toEqual([])
  })

  it('gives the same middleware answer as the full scan', async () => {
    const dir = nextRepoWithUnrelatedEdit()
    const full = await scanChanged(dir, false)
    const changed = await scanChanged(dir, true)
    const mw = (r: typeof full) => r.findings.filter((f) => /middleware/i.test(f.title) || f.file === 'middleware.ts').length
    expect(mw(changed)).toBe(mw(full))
  })
})
