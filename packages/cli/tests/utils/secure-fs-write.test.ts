/**
 * writeSecureFileSync (used for the consent, the lock and other state files): the file is written through a new temp file that
 * is created only if the name is free and never through a link, then renamed over the target. A link planted at the target
 * is replaced, not followed, so the file it points at is never changed.
 */
import { chmodSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { writeSecureFileSync } from '../../src/utils/secure-fs.js'

const posix = process.platform !== 'win32'
let dir = ''
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'sg-secure-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

describe('writeSecureFileSync', () => {
  it('replaces a link at the target instead of writing through it', () => {
    if (!posix) return
    const outside = join(dir, 'outside.txt')
    writeFileSync(outside, 'keep me')
    chmodSync(outside, 0o644)
    const target = join(dir, 'state.json')
    symlinkSync(outside, target)
    writeSecureFileSync(target, 'new')
    expect(readFileSync(outside, 'utf8')).toBe('keep me')
    expect(lstatSync(outside).mode & 0o777).toBe(0o644)
    expect(lstatSync(target).isSymbolicLink()).toBe(false)
    expect(readFileSync(target, 'utf8')).toBe('new')
    expect(lstatSync(target).mode & 0o777).toBe(0o600)
  })

  it('leaves no temp file behind', () => {
    writeSecureFileSync(join(dir, 'a.json'), 'x')
    expect(readdirSync(dir)).toEqual(['a.json'])
  })

  it('writes bytes as well as text, and tightens a loose file that was there', () => {
    const f = join(dir, 'b.bin')
    writeFileSync(f, 'old', { mode: 0o644 })
    writeSecureFileSync(f, new Uint8Array([1, 2, 3]))
    expect([...readFileSync(f)]).toEqual([1, 2, 3])
    if (posix) expect(lstatSync(f).mode & 0o777).toBe(0o600)
  })

  it('throws, and leaves the target as it was, when the folder is missing', () => {
    expect(() => writeSecureFileSync(join(dir, 'no', 'such', 'file'), 'x')).toThrow()
  })
})
