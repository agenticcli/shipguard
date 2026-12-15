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
import { headerName } from '../../src/commands/scan.js'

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

/** The project name on the third line of the screen (`<name> · N files · date`), plus everything printed (for the debug-line test). */
async function header(dir: string, env: Record<string, string> = {}): Promise<string> {
  const r = await runCli(['scan', dir], { env: { HOME: freshHome(), ...env } })
  return stripAnsi(r.stdout + r.stderr)
}
const nameOf = (out: string): string => (out.split('\n')[2] ?? '').split(' · ')[0]!
/** The name the header shows, straight from the function the scan uses (the screen cuts a long name to its width). */
const shown = (dir: string): string => headerName(dir, 'my-app')

describe('scan header: package.json is read through the guarded reader', () => {
  it('still shows the package name for a normal file', async () => {
    const dir = mkTree({ 'package.json': '{"name":"plain-app"}', 'ok.js': 'const ok = 1\n' })
    expect(nameOf(await header(dir))).toBe('plain-app')
  })

  it('does not open a symlinked package.json', async () => {
    const dir = mkTree({ 'ok.js': 'const ok = 1\n' })
    const elsewhere = mkTree({ 'real.json': '{"name":"linked-name"}' })
    symlinkSync(join(elsewhere, 'real.json'), join(dir, 'package.json'))
    const out = await header(dir)
    expect(out).not.toContain('linked-name')
    expect(nameOf(out)).toBe(folderOf(dir))
  })

  it('does not open a package.json that is not a regular file', async () => {
    const dir = mkTree({ 'ok.js': 'const ok = 1\n' })
    mkdirSync(join(dir, 'package.json'))
    writeFileSync(join(dir, 'package.json', 'name'), 'dir-name')
    const out = await header(dir)
    expect(nameOf(out)).toBe(folderOf(dir))
  })

  it('does not open an oversized package.json', async () => {
    const big = `{"name":"big-name","pad":"${'x'.repeat(600 * 1024)}"}`
    const dir = mkTree({ 'package.json': big, 'ok.js': 'const ok = 1\n' })
    const out = await header(dir)
    expect(out).not.toContain('big-name')
    expect(nameOf(out)).toBe(folderOf(dir))
  })

  it('keeps file content out of the debug line for a broken package.json', async () => {
    const dir = mkTree({ 'package.json': 'secret-marker-value is not json', 'ok.js': 'const ok = 1\n' })
    const out = await header(dir, { SHIPGUARD_DEBUG: '1' })
    expect(nameOf(out)).toBe(folderOf(dir))
    const line = out.split('\n').find((l) => l.includes('header name'))
    expect(line).toBeDefined()
    expect(line).not.toContain('secret-mar')
  })

  it('shows line breaks and a tab in the package name as visible escapes, on one line', async () => {
    const name = 'first\nFAKE SECOND LINE\r\tend'
    const dir = mkTree({ 'package.json': JSON.stringify({ name }), 'ok.js': 'const ok = 1\n' })
    const out = await header(dir)
    expect(shown(dir)).toBe('first\\nFAKE SECOND LINE\\r\\tend')
    expect(out.split('\n').some((l) => l.trim() === 'FAKE SECOND LINE\r\tend' || l.startsWith('FAKE SECOND LINE'))).toBe(false)
  })

  it('cuts a very long package name to 80 characters with a cut marker', async () => {
    const dir = mkTree({ 'package.json': JSON.stringify({ name: 'n'.repeat(400_000) }), 'ok.js': 'const ok = 1\n' })
    const out = await header(dir)
    expect(shown(dir)).toBe(`${'n'.repeat(79)}…`)
    expect(out.length).toBeLessThan(20_000)
    // On the screen the name gives way to the width: no line is longer than 72 columns.
    for (const l of out.split('\n').filter((x) => !x.startsWith('wrote '))) expect(Array.from(l).length).toBeLessThanOrEqual(72)
  })

  const shownFor = async (name: string): Promise<string> => {
    const dir = mkTree({ 'package.json': JSON.stringify({ name }), 'ok.js': 'const ok = 1\n' })
    return shown(dir)
  }
  const lonelyHalf = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/

  it('the cut never splits an emoji: it falls before it when it does not fit, and keeps it when it does', async () => {
    // The emoji is the 79th character: it fits, and the cut follows it.
    const fits = await shownFor(`${'n'.repeat(78)}😀${'x'.repeat(30)}`)
    expect(fits).toBe(`${'n'.repeat(78)}😀…`)
    expect(fits).not.toMatch(lonelyHalf)
    // The emoji would be the 80th character with more text after it: the cut falls before it.
    const after = await shownFor(`${'n'.repeat(79)}😀${'x'.repeat(30)}`)
    expect(after).toBe(`${'n'.repeat(79)}…`)
    expect(after).not.toMatch(lonelyHalf)
    expect(Array.from(after).length).toBeLessThanOrEqual(80)
  })

  it('the cut never splits a visible escape of a hidden character', async () => {
    // \u001b shows as \x1b (4 characters): it fits whole, or it is left out whole.
    const fits = await shownFor(`${'n'.repeat(75)}\u001b${'x'.repeat(30)}`)
    expect(fits).toBe(`${'n'.repeat(75)}\\x1b…`)
    const left = await shownFor(`${'n'.repeat(77)}\u001b${'x'.repeat(30)}`)
    expect(left).toBe(`${'n'.repeat(77)}…`)
    const bidi = await shownFor(`${'n'.repeat(77)}‮${'x'.repeat(30)}`)
    expect(bidi).toBe(`${'n'.repeat(77)}…`)
  })

  it('a name of exactly 80 characters is shown whole', async () => {
    expect(await shownFor('n'.repeat(80))).toBe('n'.repeat(80))
    expect(await shownFor(`${'n'.repeat(79)}😀`)).toBe(`${'n'.repeat(79)}😀`)
  })
})
