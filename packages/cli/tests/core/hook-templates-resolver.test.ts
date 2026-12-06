/**
 * Hook templates must resolve the SCOPED package, never the unrelated unscoped npm `shipguard`,
 * and must never block a push without saying how to fix it.
 *
 * The behaviour of the shell itself (local bin first, PATH, npx, fail closed, the clock) is tested
 * against stub binaries in tests/gate/shim.test.ts; this file keeps the package-identity rules.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CLI_EXACT_VERSION, NPX_SPEC, ciWorkflowYaml, claudeShimScript, gitHookScript } from '../../src/core/hook-templates.js'

const pkgVersion = (JSON.parse(readFileSync(join(__dirname, '../../package.json'), 'utf-8')) as { version: string }).version

describe('hook templates: scoped package + resolver', () => {
  it('never mentions the unscoped package or --no-install shipguard', () => {
    for (const t of [gitHookScript('pre-push'), gitHookScript('pre-merge-commit'), claudeShimScript()]) {
      expect(t).not.toMatch(/npx --no-install shipguard/)
      expect(t).not.toMatch(/npx (--yes )?shipguard\b/)
      expect(t).toContain(`@agenticcli/shipguard@${pkgVersion}`)
      expect(t).not.toMatch(/@agenticcli\/shipguard@\d+\.\d+\s/)
    }
  })

  it('the fetch pin is the exact version of this package, read from package.json (never hand-typed)', () => {
    expect(NPX_SPEC).toBe(`@agenticcli/shipguard@${pkgVersion}`)
    expect(NPX_SPEC).toMatch(/@\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/)
    expect(CLI_EXACT_VERSION).toBe(pkgVersion)
  })

  it('every npx fetch in every hook and workflow template carries the exact pin', () => {
    const texts = [gitHookScript('pre-push'), gitHookScript('pre-merge-commit'), claudeShimScript(), ciWorkflowYaml()]
    for (const t of texts) {
      const fetches = [...t.matchAll(/npx --yes (\S+)/g)].map((m) => m[1])
      expect(fetches.length).toBeGreaterThan(0)
      for (const f of fetches) expect(f).toBe(NPX_SPEC)
    }
  })

  it('every cannot-start text names the install command, the reason and the manual removal', () => {
    for (const t of [gitHookScript('pre-push'), claudeShimScript()]) {
      expect(t).toContain('npm i -D @agenticcli/shipguard')
      expect(t).toContain('npm i -g @agenticcli/shipguard')
      expect(t).toContain('so nothing was scanned')
      expect(t).toContain('remove it by hand')
    }
  })
})
