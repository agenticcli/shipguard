/**
 * Regression: cli-facts.json `generatedAt` came from the wall clock, so two builds of the same commit
 * packed to different tarballs and an audited tarball could never equal the released one.
 * It must come from SOURCE_DATE_EPOCH, else the HEAD commit time.
 */
import { describe, it, expect } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const cliDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const gen = join(cliDir, 'scripts', 'gen-cli-facts.mjs')
const out = join(cliDir, 'dist', 'cli-facts.json')

function run(env: Record<string, string | undefined>) {
  const e = { ...process.env, ...env }
  for (const k of Object.keys(e)) if (e[k] === undefined) delete e[k]
  return spawnSync('node', [gen], { cwd: cliDir, env: e as NodeJS.ProcessEnv, encoding: 'utf-8' })
}
const generatedAt = () => JSON.parse(readFileSync(out, 'utf-8')).generatedAt as string

describe('gen-cli-facts generatedAt is reproducible', () => {
  it('same commit, two runs, same generatedAt equal to the HEAD commit time', () => {
    expect(run({ SOURCE_DATE_EPOCH: undefined }).status).toBe(0)
    const a = generatedAt()
    // wait past a second boundary so a wall-clock stamp would differ
    execFileSync('node', ['-e', 'setTimeout(()=>{},1100)'])
    expect(run({ SOURCE_DATE_EPOCH: undefined }).status).toBe(0)
    const b = generatedAt()
    expect(b).toBe(a)
    const head = execFileSync('git', ['log', '-1', '--format=%ct'], { cwd: cliDir, encoding: 'utf-8' }).trim()
    expect(a).toBe(new Date(Number(head) * 1000).toISOString())
  })

  it('honours SOURCE_DATE_EPOCH', () => {
    expect(run({ SOURCE_DATE_EPOCH: '1700000000' }).status).toBe(0)
    expect(generatedAt()).toBe('2023-11-14T22:13:20.000Z')
  })

  it('rejects a malformed SOURCE_DATE_EPOCH', () => {
    const r = run({ SOURCE_DATE_EPOCH: 'yesterday' })
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/SOURCE_DATE_EPOCH/)
  })

  it('published build with no epoch and no git fails loudly; dev build warns and still writes', () => {
    const noGit = { SOURCE_DATE_EPOCH: undefined, GIT_DIR: '/nonexistent-git-dir' }
    const pub = run({ ...noGit, SHIPGUARD_PUBLISHED_BUILD: '1' })
    expect(pub.status).toBe(1)
    expect(pub.stderr).toMatch(/published build needs SOURCE_DATE_EPOCH/)
    const dev = run({ ...noGit, SHIPGUARD_PUBLISHED_BUILD: undefined })
    expect(dev.status).toBe(0)
    expect(dev.stderr).toMatch(/not reproducible/)
  })
})
