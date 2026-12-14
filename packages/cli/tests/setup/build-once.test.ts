/**
 * The built CLI is made once, before the test files start, so no test file builds the shared output folder while another uses it.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { ensureDist } from './build-once.js'

const dirs: string[] = []
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }) })
const fresh = (): string => { const d = mkdtempSync(join(tmpdir(), 'sg-build-once-')); dirs.push(d); return d }

describe('build once', () => {
  it('builds when the binary is missing, and not when it is there', () => {
    const root = fresh()
    let built = 0
    const build = (r: string): void => { built += 1; mkdirSync(join(r, 'dist')); writeFileSync(join(r, 'dist', 'cli.js'), '') }
    expect(ensureDist(root, build)).toBe(true)
    expect(ensureDist(root, build)).toBe(false)
    expect(built).toBe(1)
  })

  it('the test config runs it as a global setup', () => {
    const config = readFileSync(join(__dirname, '../../vitest.config.ts'), 'utf-8')
    expect(config).toMatch(/globalSetup:\s*\[[^\]]*build-once/)
  })
})
