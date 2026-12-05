/**
 * No file we ship or document tells anyone to fetch ShipGuard unpinned.
 *
 * `npx --yes @agenticcli/shipguard scan ...` with no version downloads and RUNS whatever we publish next, on
 * every CI run or commit. For a supply-chain scanner that is the exact risk we sell protection against.
 * The workflow `shipguard setup --agent ci` writes was already pinned (ciWorkflowText); the README, the CI
 * guide, the placement kit and the pre-commit hook definition were not. They are now, and this test keeps it so.
 *
 * FAIL-BEFORE: README.md, docs/ci-setup.md, packages/cli/docs/placement-kit.md and .pre-commit-hooks.yaml each
 * contained an unpinned fetch (7 places).
 *
 * `npx --no-install` is not a fetch (it only runs an installed copy) and is allowed.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { describe, it, expect } from 'vitest'
import { ciWorkflowText } from '../../src/core/setup-templates.js'

const __dirname = dirname(fileURLToPath(import.meta.url))
const pkgRoot = resolve(__dirname, '../../')
const repoRoot = resolve(pkgRoot, '../../')
const pkgVersion = (JSON.parse(readFileSync(resolve(pkgRoot, 'package.json'), 'utf-8')) as { version: string }).version

const FILES = ['README.md', 'docs/ci-setup.md', 'packages/cli/docs/placement-kit.md', '.pre-commit-hooks.yaml']
// `npx -y` / `npx --yes` + the package: the non-interactive fetch that CI and hooks run. (The README quick start
// `npx @agenticcli/shipguard scan` is a person at a keyboard, and npx asks before it downloads; not covered here.)
const FETCH = /npx\s+(?:-y|--yes)\s+@agenticcli\/shipguard(@[^\s`'"]*)?/g

const semver = (v: string): number[] => v.split('.').map((n) => Number(n))
const olderOrEqual = (a: string, b: string): boolean => {
  const x = semver(a)
  const y = semver(b)
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i]
  return true
}

describe('every documented or shipped `npx @agenticcli/shipguard` fetch is pinned to an exact version', () => {
  for (const f of FILES) {
    it(f, () => {
      const text = readFileSync(resolve(repoRoot, f), 'utf-8')
      const hits = [...text.matchAll(FETCH)]
      expect(hits.length, `${f} should show at least one npx fetch (a guard that matches nothing is blind)`).toBeGreaterThan(0)
      for (const m of hits) {
        const pin = m[1]
        expect(pin, `${f}: unpinned fetch "${m[0]}"`).toBeDefined()
        const v = (pin as string).slice(1)
        expect(v, `${f}: "${m[0]}" must pin an exact x.y.z, not a range or tag`).toMatch(/^\d+\.\d+\.\d+$/)
        expect(olderOrEqual(v, pkgVersion), `${f}: pin ${v} is newer than this package ${pkgVersion}`).toBe(true)
      }
    })
  }

  it('the CI workflow that setup writes is pinned too', () => {
    const t = ciWorkflowText(pkgVersion)
    expect(t).toContain(`npx --yes @agenticcli/shipguard@${pkgVersion} scan`)
    expect([...t.matchAll(FETCH)].every((m) => m[1] !== undefined)).toBe(true)
  })
})
