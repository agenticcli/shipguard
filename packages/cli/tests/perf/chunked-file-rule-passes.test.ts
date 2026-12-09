/**
 * A text file over the 512 KB cap is read in chunks. Only the key check reads the pieces; the other checks and the
 * bundled rules skip them. Otherwise every rule would run once per piece, and a few big bundled files made scans
 * several times slower than 0.13. The scan then says so: the file is listed as checked for keys only and the scan is
 * incomplete (see tests/core/scanner-over-cap-keys-only.test.ts).
 *
 * Fail-before / pass-after: before the change the bundled rules received every piece of the 2 MB file.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { FileInfo } from '@agenticcli/shared'
import { readFiles } from '../../src/utils/fs.js'

const ruleInputs: FileInfo[][] = []

vi.mock('../../src/core/git.js', () => ({
  listGitIgnored: vi.fn(() => null),
  isGitRepo: vi.fn(() => false), listGitTracked: vi.fn(() => null),
  getChangedFiles: vi.fn(() => []),
}))
vi.mock('../../src/core/pro-scanner.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/core/pro-scanner.js')>()
  return {
    ...actual,
    runProRules: (rules: Parameters<typeof actual.runProRules>[0], files: FileInfo[], policy: Parameters<typeof actual.runProRules>[2]) => {
      ruleInputs.push(files)
      return actual.runProRules(rules, files, policy)
    },
  }
})

vi.setConfig({ testTimeout: 120_000 })

const KEY = 'sk_live_' + 'Xk93mQ7vLp2ZrT8wNc4YbH6s' // random-looking, never issued
const LINE = '// safe comment with no secrets\nconst x = 1;\n'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

async function scanDir(dir: string) {
  const { scan } = await import('../../src/core/scanner.js')
  const origCwd = process.cwd()
  process.chdir(dir)
  try {
    return await scan({ changedOnly: false, generateReport: false, strict: false, json: false, reportPath: '.shipguard/reports/latest.md' })
  } finally {
    process.chdir(origCwd)
  }
}

describe('a 2 MB text file scanned in chunks', () => {
  it('gives the bundled rules none of its pieces, the key check still finds a key in it, and the file is listed as a note', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sg-perf-chunk-'))
    dirs.push(dir)
    writeFileSync(join(dir, 'middleware.ts'), 'export function middleware() {}\n', 'utf-8')
    const body = LINE.repeat(Math.floor((2 * 1024 * 1024) / LINE.length))
    writeFileSync(join(dir, 'big.ts'), body + `const k = "${KEY}"\n` + LINE.repeat(10), 'utf-8')
    ruleInputs.length = 0

    const result = await scanDir(dir)

    // The file is 2 MB: it is read as several pieces, all tagged ...
    const read = await readFiles(dir, ['**/*'])
    const pieces = read.files.filter((f) => f.relativePath === 'big.ts')
    expect(pieces.length).toBeGreaterThan(3)
    expect(pieces.every((f) => f.chunk === true)).toBe(true)
    // ... but the rules saw none of them: rule passes do not grow with the chunk count.
    expect(ruleInputs.length).toBeGreaterThan(0)
    for (const files of ruleInputs) expect(files.filter((f) => f.relativePath === 'big.ts')).toHaveLength(0)
    // The key check still reads the pieces.
    expect(result.findings.some((f) => f.id === 'hardcoded_secret' && f.file === 'big.ts')).toBe(true)
    // The scan names the file as checked for keys only: a listed note, not a stop.
    expect(result.degraded).toBeFalsy()
    expect(result.coverage?.files.keysOnly).toEqual(['big.ts'])
  })
})
