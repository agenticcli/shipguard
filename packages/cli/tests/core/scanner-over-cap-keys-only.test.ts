/**
 * A text file over the per-file size cap is checked for keys only (its pieces skip the other checks, for speed).
 * That must never make a scan look complete: the file is named as not fully scanned, the scan is incomplete, and it
 * is never SAFE_TO_SHIP. Padding a source file past the cap must not hide an injection from the gate.
 *
 * Fail-before / pass-after: before the change the padded file gave SAFE_TO_SHIP with degraded=false.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

vi.mock('../../src/core/git.js', () => ({
  listGitIgnored: vi.fn(() => null),
  isGitRepo: vi.fn(() => false),
  getChangedFiles: vi.fn(() => []),
}))

vi.setConfig({ testTimeout: 60_000 })

const SERVER = [
  "const { exec } = require('child_process')",
  "const express = require('express')",
  'const app = express()',
  "app.get('/run', (req, res) => { exec(req.query.cmd); res.send('ok') })",
  "app.post('/eval', (req, res) => { res.send(String(eval(req.body.code))) })",
  "app.use(require('cors')({ origin: '*', credentials: true }))",
  '',
].join('\n')
const PAD = '// padding line that holds nothing at all\n'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function repo(padBytes: number): string {
  const dir = mkdtempSync(join(tmpdir(), 'sg-overcap-'))
  dirs.push(dir)
  mkdirSync(join(dir, 'src'))
  writeFileSync(join(dir, 'src', 'server.js'), SERVER + PAD.repeat(Math.ceil(padBytes / PAD.length)), 'utf-8')
  return dir
}

async function scanDir(dir: string, strict = false) {
  const { scan } = await import('../../src/core/scanner.js')
  const origCwd = process.cwd()
  process.chdir(dir)
  try {
    return await scan({ changedOnly: false, generateReport: false, strict, json: false, reportPath: '.shipguard/reports/latest.md' })
  } finally {
    process.chdir(origCwd)
  }
}

describe('a source file padded past the size cap', () => {
  it('control: the same file under the cap is fully scanned and its findings are reported (REVIEW_BEFORE_SHIP: nothing in it stops in 0.15)', async () => {
    const result = await scanDir(repo(0))
    expect(result.recommendation).toBe('REVIEW_BEFORE_SHIP')
    expect(result.findings.length).toBeGreaterThan(0)
  })

  it('is never SAFE_TO_SHIP: the scan is incomplete and names the file', async () => {
    const result = await scanDir(repo(600 * 1024), true)
    expect(result.recommendation).not.toBe('SAFE_TO_SHIP')
    expect(result.degraded).toBe(true)
    const reason = result.degradedReasons?.find((r) => r.code === 'FILE_KEYS_ONLY')
    expect(reason?.detail).toContain('src/server.js')
    expect(result.coverage?.files.keysOnly).toEqual(['src/server.js'])
  })

  it('still checks the file for keys', async () => {
    const dir = repo(600 * 1024)
    const key = 'sk_live_' + 'Xk93mQ7vLp2ZrT8wNc4YbH6s'
    writeFileSync(join(dir, 'src', 'server.js'), SERVER + PAD.repeat(20000) + `const k = "${key}"\n` + PAD.repeat(20000), 'utf-8')
    const result = await scanDir(dir)
    expect(result.findings.some((f) => f.id === 'hardcoded_secret' && f.file === 'src/server.js')).toBe(true)
    expect(result.degraded).toBe(true)
  })
})
