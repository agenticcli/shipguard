/**
 * Guard: no test file may hold a literal real-format provider key. GitHub secret scanning and push
 * protection flag them even when fake. Build fixtures at runtime from parts, e.g. 'AI' + 'za' + body.
 * Allow-listed: the AWS documentation example key.
 */
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const TESTS_DIR = join(fileURLToPath(new URL('.', import.meta.url)), '..')

const SHAPES: RegExp[] = [
  /AIza[0-9A-Za-z_-]{20,}/,
  /[sr]k_live_[0-9A-Za-z]{10,}/,
  /ghp_[0-9A-Za-z]{20,}/,
  /github_pat_[0-9A-Za-z_]{20,}/,
  /xox[bpas]-[0-9A-Za-z-]{10,}/,
  /AKIA(?!IOSFODNN7EXAMPLE(?![0-9A-Z]))[0-9A-Z]{16}/,
  /sk-ant-[0-9A-Za-z_-]{10,}/,
  /sk-proj-[0-9A-Za-z_-]{10,}/,
  /glpat-[0-9A-Za-z_-]{15,}/,
  /npm_[0-9A-Za-z]{30,}/,
  /SG\.[0-9A-Za-z_-]{16,}/,
]

function walk(dir: string, out: string[]): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules') continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p, out)
    else if (/\.(ts|tsx|js|mjs|cjs|json|md|txt|env|yml|yaml)$/.test(name)) out.push(p)
  }
  return out
}

describe('no literal provider keys in the tests tree', () => {
  it('finds none (build them at runtime from parts)', () => {
    const hits: string[] = []
    for (const f of walk(TESTS_DIR, [])) {
      const lines = readFileSync(f, 'utf-8').split('\n')
      lines.forEach((line, i) => {
        if (SHAPES.some((re) => re.test(line))) hits.push(`${relative(TESTS_DIR, f)}:${i + 1}`)
      })
    }
    expect(hits).toEqual([])
  })

  it('the shapes catch a known literal (guard is not vacuous)', () => {
    const sample = 'AI' + 'za' + 'A'.repeat(35)
    expect(SHAPES.some((re) => re.test(sample))).toBe(true)
    expect(SHAPES.some((re) => re.test('AKIAIOSFODNN7EXAMPLE'))).toBe(false)
  })
})
