/**
 * A skipped test counts as a pass in the summary, so every place a test can skip is on a checked list with a reason.
 * A new skip, a removed skip, or a skip with no reason fails here until the list is changed in the same commit.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

const pkgRoot = join(__dirname, '../..')
const SELF = ['tests/meta/skip-list.test.ts']
const SKIP_WORDS = new RegExp(['\\.skip\\b', '\\.skipIf\\b', '\\.runIf\\b'].join('|'), 'g')

function testFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) testFiles(p, out)
    else if (p.endsWith('.ts')) out.push(relative(pkgRoot, p))
  }
  return out
}

function found(): Map<string, number> {
  const m = new Map<string, number>()
  for (const f of testFiles(join(pkgRoot, 'tests'))) {
    if (SELF.includes(f)) continue
    const n = (readFileSync(join(pkgRoot, f), 'utf-8').match(SKIP_WORDS) ?? []).length
    if (n > 0) m.set(f, n)
  }
  return m
}

const list = JSON.parse(readFileSync(join(__dirname, 'skip-list.json'), 'utf-8')) as { skips: Array<{ file: string; count: number; reason: string }> }

describe('skipped tests are on the checked list', () => {
  it('every skip in the tests is listed with its count', () => {
    const listed = new Map(list.skips.map((s) => [s.file, s.count]))
    expect([...found()].sort()).toEqual([...listed].sort())
  })

  it('every listed skip has a reason', () => {
    for (const s of list.skips) expect(s.reason.trim().length, s.file).toBeGreaterThan(10)
  })

  it('a planted skip is caught', () => {
    const text = `${['it', 'skip'].join('.')}('x', () => undefined)`
    expect((text.match(SKIP_WORDS) ?? []).length).toBe(1)
    expect(('it(\'x\', () => undefined)'.match(SKIP_WORDS) ?? []).length).toBe(0)
  })
})
