/**
 * The scan header reads package.json through the guarded manifest reader.
 *
 * FAIL-BEFORE: the header opened package.json with a plain read, so a symlinked or oversized file was opened and
 * its name shown, and the debug line for a broken file repeated a piece of the file text.
 * PASS-AFTER: a symlinked, non-regular or oversized package.json is not opened (the folder name is shown), and the
 * debug line never carries file content.
 */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanupTrees, mkTree, runCli } from '../helpers/cli-fixture.js'

vi.setConfig({ testTimeout: 30_000 })

const homes: string[] = []
function freshHome(): string {
  const h = mkdtempSync(join(tmpdir(), 'sg-home-'))
  homes.push(h)
  return h
}
afterEach(() => {
  cleanupTrees()
  for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true })
})

// eslint-disable-next-line no-control-regex
const stripAnsi = (s: string): string => s.replace(/\x1b\[[0-9;]*m/g, '')
const folderOf = (dir: string): string => dir.split('/').pop() as string

async function header(dir: string, env: Record<string, string> = {}): Promise<string> {
  const r = await runCli(['scan', dir], { env: { HOME: freshHome(), ...env } })
  return stripAnsi(r.stdout + r.stderr)
}

describe('scan header: package.json is read through the guarded reader', () => {
  it('still shows the package name for a normal file', async () => {
    const dir = mkTree({ 'package.json': '{"name":"plain-app"}', 'ok.js': 'const ok = 1\n' })
    expect(await header(dir)).toContain('scanning plain-app')
  })

  it('does not open a symlinked package.json', async () => {
    const dir = mkTree({ 'ok.js': 'const ok = 1\n' })
    const elsewhere = mkTree({ 'real.json': '{"name":"linked-name"}' })
    symlinkSync(join(elsewhere, 'real.json'), join(dir, 'package.json'))
    const out = await header(dir)
    expect(out).not.toContain('linked-name')
    expect(out).toContain(`scanning ${folderOf(dir)}`)
  })

  it('does not open a package.json that is not a regular file', async () => {
    const dir = mkTree({ 'ok.js': 'const ok = 1\n' })
    mkdirSync(join(dir, 'package.json'))
    writeFileSync(join(dir, 'package.json', 'name'), 'dir-name')
    const out = await header(dir)
    expect(out).toContain(`scanning ${folderOf(dir)}`)
  })

  it('does not open an oversized package.json', async () => {
    const big = `{"name":"big-name","pad":"${'x'.repeat(600 * 1024)}"}`
    const dir = mkTree({ 'package.json': big, 'ok.js': 'const ok = 1\n' })
    const out = await header(dir)
    expect(out).not.toContain('big-name')
    expect(out).toContain(`scanning ${folderOf(dir)}`)
  })

  it('keeps file content out of the debug line for a broken package.json', async () => {
    const dir = mkTree({ 'package.json': 'secret-marker-value is not json', 'ok.js': 'const ok = 1\n' })
    const out = await header(dir, { SHIPGUARD_DEBUG: '1' })
    expect(out).toContain(`scanning ${folderOf(dir)}`)
    const line = out.split('\n').find((l) => l.includes('header name'))
    expect(line).toBeDefined()
    expect(line).not.toContain('secret-mar')
  })

  it('shows line breaks and a tab in the package name as visible escapes, on one line', async () => {
    const name = 'first\nFAKE SECOND LINE\r\tend'
    const dir = mkTree({ 'package.json': JSON.stringify({ name }), 'ok.js': 'const ok = 1\n' })
    const out = await header(dir)
    const line = out.split('\n').find((l) => l.includes('scanning '))
    expect(line).toContain('first\\nFAKE SECOND LINE\\r\\tend')
    expect(out.split('\n').some((l) => l.trim() === 'FAKE SECOND LINE\r\tend' || l.startsWith('FAKE SECOND LINE'))).toBe(false)
  })

  it('cuts a very long package name to 80 characters with a cut marker', async () => {
    const dir = mkTree({ 'package.json': JSON.stringify({ name: 'n'.repeat(400_000) }), 'ok.js': 'const ok = 1\n' })
    const out = await header(dir)
    const line = out.split('\n').find((l) => l.includes('scanning ')) as string
    const shown = line.slice(line.indexOf('scanning ') + 'scanning '.length)
    expect(shown).toBe(`${'n'.repeat(79)}…`)
    expect(out.length).toBeLessThan(20_000)
  })
})
