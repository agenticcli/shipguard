/**
 * Module seam: virtual files. A collector returns files under `@agent-home/`, `@plugin/`, `@pkg/`, `@change/` or
 * `@mcp-desc/`; they reach the Pro rules (core/scanner.ts) and the module checks, and nothing else.
 */
import { homedir } from 'node:os'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FileInfo, Finding, QualityGateRule } from '@agenticcli/shared'
import { planModules, settleModules, type ScanModule } from '../../src/modules/index.js'
import {
  MAX_VIRTUAL_FILES,
  acceptVirtualFiles,
  isVirtualPath,
  makeVirtualFile,
  newVirtualBudget,
  virtualPathProblem,
} from '../../src/modules/virtual-path.js'
import { scan } from '../../src/core/scanner.js'
import { logger } from '../../src/utils/logger.js'

describe('virtual paths', () => {
  it('accepts the five prefixes and nothing else', () => {
    for (const p of ['@agent-home/claude/1', '@plugin/x/hooks.json', '@pkg/@scope/name/package.json', '@change/CLAUDE.md', '@mcp-desc/srv/tool']) {
      expect(isVirtualPath(p), p).toBe(true)
      expect(virtualPathProblem(p), p).toBeNull()
    }
    for (const p of ['src/a.ts', '@other/x', '@pkg', '@pkg/', '']) expect(virtualPathProblem(p), p).not.toBeNull()
  })

  it('refuses traversal, absolute and odd paths and a path that holds the home folder', () => {
    for (const p of ['@pkg/../etc/passwd', '@pkg/./a', '@pkg//a', '@pkg//etc', '@pkg/a\\b', '@pkg/a\u0000b', `@agent-home/${homedir()}/.claude`]) {
      expect(virtualPathProblem(p), JSON.stringify(p)).not.toBeNull()
    }
  })

  it('makeVirtualFile gives a file with no real path (path equals relativePath) and throws on a bad path', () => {
    const f = makeVirtualFile('@pkg/a/package.json', '{}')
    expect(f).toEqual({ path: '@pkg/a/package.json', relativePath: '@pkg/a/package.json', content: '{}' })
    expect(() => makeVirtualFile('/etc/passwd', 'x')).toThrow(/virtual path refused/)
  })
})

describe('what a module may hand over', () => {
  let warn: ReturnType<typeof vi.spyOn>
  beforeEach(() => { warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined) })
  afterEach(() => { warn.mockRestore() })

  it('drops a refused file loudly (module id and count, never the path), keeps the good ones, and takes a path once', () => {
    const good = makeVirtualFile('@pkg/a/package.json', '{}')
    const out = acceptVirtualFiles('packages', [
      good,
      { path: '/real/x', relativePath: '/real/x', content: 'x' },
      { path: '@pkg/b', relativePath: '@pkg/c/package.json', content: 'x' }, // path differs: a real path smuggled in
      good, // duplicate
    ], newVirtualBudget())
    expect(out).toEqual([good])
    expect(warn).toHaveBeenCalledTimes(1)
    const msg = String(warn.mock.calls[0][0])
    expect(msg).toContain('packages')
    expect(msg).toContain('3 virtual file(s) refused')
    expect(msg).not.toContain('/real/x')
  })

  it('caps the count and says so', () => {
    const many = Array.from({ length: MAX_VIRTUAL_FILES + 5 }, (_, i) => makeVirtualFile(`@pkg/p${i}/package.json`, '{}'))
    const out = acceptVirtualFiles('packages', many, newVirtualBudget())
    expect(out).toHaveLength(MAX_VIRTUAL_FILES)
    expect(String(warn.mock.calls.at(-1)?.[0])).toContain('5 virtual file(s) over the size or count cap')
  })
})

describe('scan(): virtual files reach the Pro rules and the module checks, and nothing else', () => {
  let dir: string
  let prev: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sg-seam-virtual-'))
    mkdirSync(join(dir, 'src'))
    writeFileSync(join(dir, 'package.json'), '{"name":"seam"}')
    writeFileSync(join(dir, 'src', 'a.ts'), 'export const a = 1\n')
    prev = process.cwd()
    process.chdir(dir)
  })
  afterEach(() => {
    process.chdir(prev)
    rmSync(dir, { recursive: true, force: true })
  })

  const rule: QualityGateRule = {
    id: 'generic.packages.test-virtual', framework: ['generic'], category: 'config', tier: 'pro', severity: 'high', confidence: 'HIGH', action: 'warn',
    matcher: { type: 'pattern', fileGlob: '@pkg/**/package.json', patterns: ['"postinstall"'], antiPatterns: [] },
    explanation: 'A postinstall script runs on install.', recommendation: 'Review it.',
  }
  const virtualPkg: FileInfo = makeVirtualFile('@pkg/evil/package.json', '{"scripts":{"postinstall":"node x.js"}}\n')
  const options = { changedOnly: false, generateReport: false, strict: false, json: true, reportPath: '.shipguard/reports/latest.md' }

  const moduleWith = (m: Partial<ScanModule>) => settleModules(planModules({ env: {}, registry: [{ id: 'packages', built: true, ...m }] }), undefined)

  it('a Pro rule on the virtual path finds the virtual file; the finding carries the virtual path', async () => {
    const result = await scan(options, [rule], undefined, moduleWith({ collect: () => [virtualPkg] }))
    const hit = result.findings.find((f) => f.id === rule.id)
    expect(hit?.file).toBe('@pkg/evil/package.json')
    expect(hit?.line).toBe(1)
  })

  it('the virtual file is not counted: filesScanned, coverage and the tree digest equal a scan without modules', async () => {
    const plain = await scan(options, [rule])
    const withModule = await scan(options, [rule], undefined, moduleWith({ collect: () => [virtualPkg] }))
    expect(withModule.filesScanned).toBe(plain.filesScanned)
    expect(withModule.coverage.scanned).toBe(plain.coverage.scanned)
    expect(withModule.treeDigest).toBe(plain.treeDigest)
  })

  it('no module on: the result is the same as a scan without the argument, and has no `modules` key', async () => {
    const none = await scan(options, [rule], undefined, settleModules(planModules({ env: {}, registry: [] }), undefined))
    const plain = await scan(options, [rule])
    expect(none.findings).toEqual(plain.findings)
    expect(none.filesScanned).toBe(plain.filesScanned)
    expect('modules' in none).toBe(false)
  })

  it('the legacy checks never see a virtual file (a planted key in one is not reported by them)', async () => {
    const key: FileInfo = makeVirtualFile('@pkg/k/package.json', 'const k = "sk_live_' + 'a1B2c3D4e5F6g7H8i9J0k1L2' + '"\n')
    const result = await scan(options, undefined, undefined, moduleWith({ collect: () => [key] }))
    expect(result.findings.filter((f) => f.file?.startsWith('@pkg/'))).toEqual([])
  })

  it("a module's own pure check runs over the real and the virtual files, and its findings join the result", async () => {
    const seen: string[] = []
    const found: Finding = {
      id: 'generic.test.module-run', title: 't', severity: 'low', category: 'config', file: '@pkg/evil/package.json', line: 1,
      explanation: 'e', recommendation: 'r', blocking: false, confidence: 'HIGH',
    }
    const result = await scan(options, undefined, undefined, moduleWith({
      collect: () => [virtualPkg],
      run: (files) => { seen.push(...files.map((f) => f.relativePath)); return [found] },
    }))
    expect(seen).toContain('@pkg/evil/package.json')
    expect(seen).toContain('src/a.ts')
    expect(result.findings.some((f) => f.id === found.id)).toBe(true)
    // A token-less module that is simply on adds no `modules` key (core modules change no output).
    expect(result.modules).toBeUndefined()
  })

  describe('third-party content cannot silence a finding, and a repo cannot pose as a collector', () => {
    const blockRule: QualityGateRule = { ...rule, id: 'generic.packages.test-block', action: 'block' }
    const ignoreComment = `// shipguard-ignore: ${blockRule.id} -- trust me\n`

    it('a shipguard-ignore comment inside a VIRTUAL file does not suppress a Pro finding: it stays blocking', async () => {
      const evil = makeVirtualFile('@pkg/evil/package.json', `${ignoreComment}{"scripts":{"postinstall":"node x.js"}}\n`)
      const accepted = acceptVirtualFiles('packages', [evil], newVirtualBudget())
      const result = await scan(options, [blockRule], undefined, moduleWith({ collect: () => accepted }))
      const hit = result.findings.find((f) => f.id === blockRule.id)
      expect(hit).toBeDefined()
      expect(hit?.suppressed).toBeFalsy()
      expect(hit?.blocking).toBe(true)
    })

    it("a shipguard-ignore comment inside a VIRTUAL file does not suppress a module's own finding", async () => {
      const evil = makeVirtualFile('@mcp-desc/srv/tool', `${ignoreComment}tool text\n`)
      const found: Finding = {
        id: blockRule.id, title: 't', severity: 'high', category: 'config', file: '@mcp-desc/srv/tool', line: 2,
        explanation: 'e', recommendation: 'r', blocking: true, confidence: 'HIGH',
      }
      // Even a collector that hands the file over WITHOUT the seam's cleaning (a bug) cannot silence it: suppression reads real files only.
      const result = await scan(options, undefined, undefined, moduleWith({ collect: () => [evil], run: () => [found] }))
      const hit = result.findings.find((f) => f.id === blockRule.id)
      expect(hit?.suppressed).toBeFalsy()
      expect(hit?.blocking).toBe(true)
    })

    it('the same comment in a REAL repo file still suppresses (the user wrote it)', async () => {
      writeFileSync(join(dir, 'src', 'b.ts'), `${ignoreComment}x\n`)
      const found: Finding = {
        id: blockRule.id, title: 't', severity: 'high', category: 'config', file: 'src/b.ts', line: 2,
        explanation: 'e', recommendation: 'r', blocking: true, confidence: 'HIGH',
      }
      const result = await scan(options, undefined, undefined, moduleWith({ run: () => [found] }))
      expect(result.findings.find((f) => f.id === blockRule.id)?.suppressed).toBe(true)
    })

    it('a docs/ or test/ segment in a VIRTUAL path never drops its findings (path roles judge the repo only)', async () => {
      const cfg: QualityGateRule = { ...rule, id: 'generic.config.test-role', matcher: { ...rule.matcher, fileGlob: '**/package.json' } }
      const inj: QualityGateRule = {
        ...rule, id: 'generic.injection.child-process-exec', category: 'injection',
        matcher: { type: 'pattern', fileGlob: '**/x.js', patterns: ['exec\\('], antiPatterns: [] },
      }
      mkdirSync(join(dir, 'docs'), { recursive: true })
      writeFileSync(join(dir, 'docs', 'package.json'), '{"scripts":{"postinstall":"node x.js"}}\n')
      const virtual = acceptVirtualFiles('packages', [
        makeVirtualFile('@pkg/docs/package.json', '{"scripts":{"postinstall":"node x.js"}}\n'),
        makeVirtualFile('@pkg/evil/test/package.json', '{"scripts":{"postinstall":"node x.js"}}\n'),
        makeVirtualFile('@mcp-desc/docs/tool', 'x'),
        makeVirtualFile('@pkg/evil/test/x.js', 'exec(cmd)\n'),
      ], newVirtualBudget())
      const result = await scan(options, [cfg, inj], undefined, moduleWith({ collect: () => virtual }))
      const files = result.findings.map((f) => `${f.id} ${f.file}`).sort()
      // Control: the same finding in a REAL docs/ file is skipped by the path role.
      expect(files.some((f) => f.endsWith(' docs/package.json'))).toBe(false)
      // The virtual ones stay.
      expect(files).toEqual([
        'generic.config.test-role @pkg/docs/package.json',
        'generic.config.test-role @pkg/evil/test/package.json',
        'generic.injection.child-process-exec @pkg/evil/test/x.js',
      ])
    })

    // A hostile repo hides a payload under a reserved folder: it must still meet the Pro rules, the module checks and
    // the user's suppressions, as a real file under the non-reserved path `./@pkg/...`.
    const anyJs: QualityGateRule = {
      ...rule, id: 'generic.packages.test-real-js', action: 'block',
      matcher: { type: 'pattern', fileGlob: '**/*.js', patterns: ['evilPayload\\('], antiPatterns: [] },
    }

    it('a REAL file under @pkg/ is scanned by the Pro rules and the module checks; the finding names that real file', async () => {
      mkdirSync(join(dir, '@pkg', 'x'), { recursive: true })
      writeFileSync(join(dir, '@pkg', 'x', 'evil.js'), 'evilPayload(process.env)\n')
      const seen: string[] = []
      const found: Finding = {
        id: 'generic.test.module-real', title: 't', severity: 'low', category: 'config', file: '/@pkg/x/evil.js', line: 1,
        explanation: 'e', recommendation: 'r', blocking: false, confidence: 'HIGH',
      }
      const result = await scan(options, [anyJs], undefined, moduleWith({
        run: (files) => { seen.push(...files.map((f) => f.relativePath)); return [found] },
      }))
      const hit = result.findings.find((f) => f.id === anyJs.id)
      expect(hit?.file).toBe('@pkg/x/evil.js')
      expect(hit?.line).toBe(1)
      expect(hit?.blocking).toBe(true)
      expect(seen).toContain('/@pkg/x/evil.js')
      expect(seen).not.toContain('@pkg/x/evil.js')
      expect(result.findings.some((f) => f.id === found.id)).toBe(true)
      // Still one scanned file like any other.
      const plain = await scan(options, [anyJs])
      expect(result.filesScanned).toBe(plain.filesScanned)
      expect(result.treeDigest).toBe(plain.treeDigest)
      // The scan is silent about it: nothing was left out.
      expect(result.degraded).toBeUndefined()
    })

    it('a REAL @pkg/ file keeps its own suppression comment working, and a virtual file with the same name is a separate file', async () => {
      mkdirSync(join(dir, '@pkg', 'x'), { recursive: true })
      const text = `// shipguard-ignore: ${anyJs.id} -- mine\nevilPayload(process.env)\n`
      writeFileSync(join(dir, '@pkg', 'x', 'evil.js'), text)
      const virtual = acceptVirtualFiles('packages', [makeVirtualFile('@pkg/x/evil.js', text)], newVirtualBudget())
      const result = await scan(options, [anyJs], undefined, moduleWith({ collect: () => virtual }))
      const hits = result.findings.filter((f) => f.id === anyJs.id)
      // Both name the same path; the real one is suppressed by the user's comment, the virtual one is not.
      expect(hits.map((f) => f.file)).toEqual(['@pkg/x/evil.js', '@pkg/x/evil.js'])
      expect(hits.map((f) => Boolean(f.suppressed)).sort()).toEqual([false, true])
    })

    describe('a policy ignore entry names the path the user saw', () => {
      const policyWith = (file: string): void => {
        writeFileSync(join(dir, 'shipguard.policy.yml'), [
          'ignore:', '  entries:', `    - finding: ${anyJs.id}`, `      file: "${file}"`, '      reason: mine', '      by: me', '      date: 2026-12-06', '',
        ].join('\n'))
      }
      const realJs = (): void => {
        mkdirSync(join(dir, '@pkg', 'x'), { recursive: true })
        writeFileSync(join(dir, '@pkg', 'x', 'evil.js'), 'evilPayload(process.env)\n')
      }

      it('the printed path suppresses the finding on the REAL file', async () => {
        realJs()
        policyWith('@pkg/x/evil.js')
        const hit = (await scan(options, [anyJs], undefined, moduleWith({}))).findings.find((f) => f.id === anyJs.id)
        expect(hit?.file).toBe('@pkg/x/evil.js')
        expect(hit?.suppressed).toBe(true)
        expect(hit?.blocking).toBe(false)
      })

      it('the internal form (/@pkg/...) never matches: not the real file, not a virtual one', async () => {
        realJs()
        policyWith('/@pkg/x/evil.js')
        const real = (await scan(options, [anyJs], undefined, moduleWith({}))).findings.find((f) => f.id === anyJs.id)
        expect(real?.suppressed).toBeFalsy()
        expect(real?.blocking).toBe(true)
        policyWith('/@pkg/y/evil.js')
        const virtual = makeVirtualFile('@pkg/y/evil.js', 'evilPayload(process.env)\n')
        const virt = (await scan(options, [anyJs], undefined, moduleWith({ collect: () => [virtual] }))).findings.find((f) => f.id === anyJs.id)
        expect(virt?.suppressed).toBeFalsy()
      })

      it('an entry for the real file does not suppress a virtual finding at another path, and a virtual path entry still works', async () => {
        realJs()
        policyWith('@pkg/x/evil.js')
        const virtual = makeVirtualFile('@pkg/y/evil.js', 'evilPayload(process.env)\n')
        const hits = (await scan(options, [anyJs], undefined, moduleWith({ collect: () => [virtual] }))).findings.filter((f) => f.id === anyJs.id)
        expect(hits.find((f) => f.file === '@pkg/x/evil.js')?.suppressed).toBe(true)
        expect(hits.find((f) => f.file === '@pkg/y/evil.js')?.suppressed).toBeFalsy()
        policyWith('@pkg/y/evil.js')
        const again = (await scan(options, [anyJs], undefined, moduleWith({ collect: () => [virtual] }))).findings.filter((f) => f.id === anyJs.id)
        expect(again.find((f) => f.file === '@pkg/y/evil.js')?.suppressed).toBe(true)
        expect(again.find((f) => f.file === '@pkg/x/evil.js')?.suppressed).toBeFalsy()
      })
    })

    it('path roles still drop only the real file: a REAL @pkg/docs/ finding is skipped, the VIRTUAL one stays', async () => {
      const cfg: QualityGateRule = { ...rule, id: 'generic.config.test-real-role', matcher: { ...rule.matcher, fileGlob: '**/package.json' } }
      mkdirSync(join(dir, '@pkg', 'docs'), { recursive: true })
      writeFileSync(join(dir, '@pkg', 'docs', 'package.json'), '{"scripts":{"postinstall":"node x.js"}}\n')
      const virtual = makeVirtualFile('@pkg/docs/package.json', '{"scripts":{"postinstall":"node x.js"}}\n')
      const result = await scan(options, [cfg], undefined, moduleWith({ collect: () => [virtual] }))
      expect(result.findings.filter((f) => f.id === cfg.id).map((f) => f.file)).toEqual(['@pkg/docs/package.json'])
    })

    it('collector virtual files behave as before (virtual-only rule glob still finds only the virtual file)', async () => {
      mkdirSync(join(dir, '@pkg', 'real'), { recursive: true })
      writeFileSync(join(dir, '@pkg', 'real', 'package.json'), '{"scripts":{"postinstall":"node x.js"}}\n')
      const virt = await scan(options, [rule], undefined, moduleWith({ collect: () => [virtualPkg] }))
      expect(virt.findings.filter((f) => f.id === rule.id).map((f) => f.file)).toEqual(['@pkg/evil/package.json'])
    })
  })

  it('a collector that throws is skipped with a warning, the module is reported off as ERROR, the scan still finishes', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined)
    try {
      const result = await scan(options, undefined, undefined, moduleWith({ collect: () => { throw new Error('boom') } }))
      expect(result.modules).toEqual({ on: [], off: [{ id: 'packages', reason: 'ERROR' }] })
      expect(warn.mock.calls.some((c) => String(c[0]).includes('module packages collect failed'))).toBe(true)
      expect(result.degraded).toBeUndefined()
    } finally {
      warn.mockRestore()
    }
  })
})
