/**
 * packages module through the seam and the scanner: a lockfile in the scan root becomes ONE virtual file `@pkg/resolved`;
 * an existing regex rule on that path finds a version the package.json only declares as a range.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { QualityGateRule } from '@agenticcli/shared'
import { REGISTRY, planModules, settleModules } from '../../../src/modules/index.js'
import { lockfileCollector as packages, module as registered } from '../../../src/modules/packages/index.js'
import { scan } from '../../../src/core/scanner.js'

describe('registry entry', () => {
  it('is OFF in 0.15.0: the registry holds a stub, so a scan reads no lockfile and emits nothing from it', () => {
    expect(REGISTRY.find((m) => m.id === 'packages')).toBe(registered)
    expect(registered).toEqual({ id: 'packages', built: false })
    expect(planModules({ env: {} }).candidates.some((m) => m.id === 'packages')).toBe(false)
  })

  it('the kept collector is built, has no token (core module: no switch rule, no new output key) and a collector, no check, no command', () => {
    expect(packages).toMatchObject({ id: 'packages', built: true })
    expect(packages.token).toBeUndefined()
    expect(packages.collect).toBeTypeOf('function')
    expect(packages.collectUserLevel).toBeUndefined()
    expect(packages.run).toBeUndefined()
    expect(packages.command).toBeUndefined()
  })
})

describe('in a scan', () => {
  let dir: string
  let prev: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sg-pkgscan-'))
    prev = process.cwd()
    process.chdir(dir)
  })
  afterEach(() => {
    process.chdir(prev)
    rmSync(dir, { recursive: true, force: true })
  })

  // A test rule for a made-up bad range of next (the real versions live in the rulebook, not here).
  const rule: QualityGateRule = {
    id: 'nextjs.config.test-resolved-next', framework: ['nextjs'], category: 'config', tier: 'pro', severity: 'medium', confidence: 'MEDIUM', action: 'warn',
    matcher: { type: 'pattern', fileGlob: '@pkg/resolved', patterns: ['^next@15\\.0\\.[0-4]$'], antiPatterns: [], flags: 'm' },
    explanation: 'This next version has a known flaw: upgrade it.', recommendation: 'Upgrade next.',
  }
  const options = { changedOnly: false, generateReport: false, strict: false, json: true, reportPath: '.shipguard/reports/latest.md' }
  const shipped = () => settleModules(planModules({ env: {}, registry: [packages] }), undefined)
  const shippedDefault = () => settleModules(planModules({ env: {} }), undefined)
  const lock = (v: string) => JSON.stringify({ lockfileVersion: 3, packages: { '': {}, 'node_modules/next': { version: v } } })

  it('collect returns one virtual file `@pkg/resolved` with the resolved lines', async () => {
    writeFileSync(join(dir, 'package.json'), '{"dependencies":{"next":"^15.0.3"}}')
    writeFileSync(join(dir, 'package-lock.json'), lock('15.0.4'))
    const out = await packages.collect!({ root: dir, mode: 'full', files: [] })
    expect(out).toEqual([{ path: '@pkg/resolved', relativePath: '@pkg/resolved', content: 'next@15.0.4\n' }])
  })

  it('collect returns nothing when there is no listed package or no lockfile', async () => {
    expect(await packages.collect!({ root: dir, mode: 'full', files: [] })).toEqual([])
    writeFileSync(join(dir, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages: { 'node_modules/lodash': { version: '4.17.21' } } }))
    expect(await packages.collect!({ root: dir, mode: 'full', files: [] })).toEqual([])
  })

  it('with the registry as shipped in 0.15.0 a bad resolved version is NOT reported (the reader is off)', async () => {
    writeFileSync(join(dir, 'package.json'), '{"dependencies":{"next":"^15.0.3"}}')
    writeFileSync(join(dir, 'package-lock.json'), lock('15.0.4'))
    const result = await scan(options, [rule], undefined, shippedDefault())
    expect(result.findings.some((f) => f.id === rule.id)).toBe(false)
  })

  it('a range "^15.0.3" whose lockfile resolves to a bad version is found (the package.json alone misses it)', async () => {
    writeFileSync(join(dir, 'package.json'), '{"dependencies":{"next":"^15.0.3"}}')
    writeFileSync(join(dir, 'package-lock.json'), lock('15.0.4'))
    const result = await scan(options, [rule], undefined, shipped())
    const hit = result.findings.find((f) => f.id === rule.id)
    expect(hit?.file).toBe('@pkg/resolved')
  })

  it('clean twin: the same range resolving to a fixed version is not flagged', async () => {
    writeFileSync(join(dir, 'package.json'), '{"dependencies":{"next":"^15.0.3"}}')
    writeFileSync(join(dir, 'package-lock.json'), lock('15.2.4'))
    const result = await scan(options, [rule], undefined, shipped())
    expect(result.findings.some((f) => f.id === rule.id)).toBe(false)
  })

  it('the lockfile stays out of the general scan: not counted, no virtual file counted, the `modules` report is the same', async () => {
    writeFileSync(join(dir, 'package.json'), '{"dependencies":{"next":"^15.0.3"}}')
    const plain = await scan(options, [rule], undefined, shipped())
    writeFileSync(join(dir, 'package-lock.json'), lock('15.0.4'))
    const withLock = await scan(options, [rule], undefined, shipped())
    expect(withLock.filesScanned).toBe(plain.filesScanned)
    expect(withLock.coverage.scanned).toBe(plain.coverage.scanned)
    expect(withLock.treeDigest).toBe(plain.treeDigest)
    expect(withLock.modules).toEqual(plain.modules)
  })
})
