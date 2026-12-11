// ".env file tracked in git" is said only when git really tracks the file. A project folder that is not a
// git repo (or a repo where git does not track the file) gets an honest wording; severity and blocking stay.
import { afterEach, describe, expect, it } from 'vitest'
import { execSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Finding } from '@agenticcli/shared'
import { listGitTracked } from '../../src/core/git.js'
import { wordEnvFindingsByGit } from '../../src/core/tidy-findings.js'
import { scan } from '../../src/core/scanner.js'

const envFinding = (file = '.env'): Finding => ({
  id: 'exposed_env', title: '.env file tracked in git', severity: 'high', category: 'secrets', file, line: 1,
  confidence: 'HIGH', explanation: 'A .env file is tracked in the repository. More.',
  recommendation: 'Add .env to .gitignore. Remove the file from git history using `git rm --cached .env`.', blocking: true,
} as Finding)

// Fake test key, assembled at runtime so no key-shaped literal sits in the source.
const liveKey = 'sk_live_' + 'Xk93mQ7vLp2ZrT8wNc4YbH6s'

const dirs: string[] = []
const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), 'sg-envword-')); dirs.push(d); return d }
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

describe('wordEnvFindingsByGit', () => {
  it('not a git repo (tracked = null): no "tracked in git", severity and blocking unchanged', () => {
    const f = envFinding()
    expect(wordEnvFindingsByGit([f], null)).toBe(1)
    expect(f.title).toBe('.env file present in the project (may be committed)')
    expect(f.title).not.toMatch(/tracked in git/)
    expect(f.explanation).not.toMatch(/is tracked in the repository/)
    expect(f.recommendation).not.toMatch(/git rm --cached/)
    expect(f.severity).toBe('high')
    expect(f.blocking).toBe(true)
  })

  it('git repo that does not track the file: honest wording too', () => {
    const f = envFinding()
    wordEnvFindingsByGit([f], new Set(['src/a.ts']))
    expect(f.title).toBe('.env file present in the project (not tracked by git yet)')
    expect(f.blocking).toBe(true)
  })

  it('git tracks the file: wording unchanged', () => {
    const f = envFinding()
    expect(wordEnvFindingsByGit([f], new Set(['.env']))).toBe(0)
    expect(f.title).toBe('.env file tracked in git')
  })

  it('leaves other findings alone', () => {
    const other = { ...envFinding(), title: 'STRIPE_SECRET_KEY referenced in client-side file' } as Finding
    expect(wordEnvFindingsByGit([other], null)).toBe(0)
    expect(other.title).toBe('STRIPE_SECRET_KEY referenced in client-side file')
  })
})

describe('listGitTracked', () => {
  it('null outside a git repo', () => {
    const d = tmp()
    writeFileSync(join(d, '.env'), 'A=1\n')
    expect(listGitTracked(d)).toBeNull()
  })

  it('lists tracked files only', () => {
    const d = tmp()
    execSync('git init -q', { cwd: d })
    writeFileSync(join(d, '.env'), 'A=1\n')
    writeFileSync(join(d, 'a.ts'), 'x\n')
    execSync('git add a.ts', { cwd: d })
    const t = listGitTracked(d)
    expect(t?.has('a.ts')).toBe(true)
    expect(t?.has('.env')).toBe(false)
  })
})

describe('scan() end to end', () => {
  const run = async (dir: string) => {
    const orig = process.cwd()
    process.chdir(dir)
    try {
      return await scan({ changedOnly: false, generateReport: false, strict: false, json: false, reportPath: '.shipguard/reports/latest.md' })
    } finally { process.chdir(orig) }
  }
  const envTitles = (r: Awaited<ReturnType<typeof run>>) => r.findings.filter((f) => f.id === 'exposed_env').map((f) => f.title)

  it('folder that is NOT a git repo: never says "tracked in git"; the finding still blocks', async () => {
    const d = tmp()
    writeFileSync(join(d, '.env'), 'STRIPE_SECRET_KEY=' + liveKey + '\n')
    const r = await run(d)
    expect(envTitles(r)).toEqual(['.env file present in the project (may be committed)'])
    expect(r.findings.find((f) => f.id === 'exposed_env')?.blocking).toBe(true)
  })

  it('git repo where git tracks the file: keeps "tracked in git"', async () => {
    const d = tmp()
    execSync('git init -q', { cwd: d })
    writeFileSync(join(d, '.env'), 'STRIPE_SECRET_KEY=' + liveKey + '\n')
    execSync('git add .env', { cwd: d })
    expect(envTitles(await run(d))).toEqual(['.env file tracked in git'])
  })
})

