/**
 * A provider key written backwards in a test, example or docs path still stops the push (it did in 0.13.3 through
 * the name-based rule; the path-role skip of 0.14.0 hid it). A random token that is no provider key stays skipped
 * there, and a reversed look-alike never stops. Keys are built at runtime from a seeded generator.
 *
 * Fail-before: no finding for a reversed key in tests/, examples/ or docs/.
 */
import { describe, expect, it } from 'vitest'
import type { FileInfo, Policy } from '@agenticcli/shared'
import { secretsCheck } from '../../src/checks/secrets.js'

const POLICY = {
  version: 1,
  project: { name: 't', framework: 'next', risk_profile: 'standard' },
  scan: { changed_files_only: false, generate_report: false },
  block: ['hardcoded_secret', 'exposed_env'],
  report: {},
} as unknown as Policy

let seed = 20261209
function rnd(): number {
  seed = (seed + 0x6d2b79f5) >>> 0
  let t = seed
  t = Math.imul(t ^ (t >>> 15), t | 1)
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
const pick = (alphabet: string, n: number): string => Array.from({ length: n }, () => alphabet[Math.floor(rnd() * alphabet.length)]).join('')
const reverse = (s: string): string => [...s].reverse().join('')
function crc32(text: string): number {
  let c = 0xffffffff
  for (let i = 0; i < text.length; i++) {
    c ^= text.charCodeAt(i)
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  }
  return (c ^ 0xffffffff) >>> 0
}
const B62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
const b62 = (n: number): string => {
  let out = ''
  for (let v = n; v > 0; v = Math.floor(v / 62)) out = B62[v % 62] + out
  return out.padStart(6, '0')
}

// An AWS access key id is 20 characters: below the 32-character floor of the name-based rule, so written backwards it
// is not matched at all, in any path (0.13.3 too). It is covered forwards only.
const providers: Array<{ name: string; key: () => string; forwardsOnly?: boolean }> = [
  { name: 'github classic', key: () => { const b = pick(ALNUM, 30); return `ghp_${b}${b62(crc32(b))}` } },
  { name: 'aws access key id', key: () => `AKIA${pick(B32, 16)}`, forwardsOnly: true },
  { name: 'stripe live', key: () => `sk_live_${pick(ALNUM, 32)}` },
  { name: 'openai project', key: () => `sk-proj-${pick(ALNUM, 80)}` },
  { name: 'anthropic', key: () => `sk-ant-api03-${pick(ALNUM, 93)}AA` },
  { name: 'hugging face', key: () => 'h' + `f_${pick(ALNUM, 34)}` },
  { name: 'npm', key: () => `npm_${pick(ALNUM, 36)}` },
]

const ROLE_PATHS = ['tests/unit/x.test.ts', 'examples/demo/config.ts', 'docs/guide/setup.md']

function scan(relativePath: string, line: string) {
  const file: FileInfo = { path: `/p/${relativePath}`, relativePath, content: line }
  return secretsCheck.run([file], POLICY).filter((f) => f.id === 'hardcoded_secret')
}
const stops = (relativePath: string, value: string): boolean =>
  scan(relativePath, `const HF_TOKEN = "${value}"`).some((f) => f.blocking && f.confidence !== 'LOW')

describe('reversed provider key in a test, example or docs path', () => {
  for (const p of providers) {
    for (const path of p.forwardsOnly ? [] : ROLE_PATHS) {
      it(`${p.name} reversed stops in ${path}`, () => {
        for (let n = 0; n < 20; n++) expect(stops(path, reverse(p.key()))).toBe(true)
      })
    }
    if (p.forwardsOnly !== true) {
      it(`${p.name} reversed still stops in src/`, () => {
        expect(stops('src/keys.ts', reverse(p.key()))).toBe(true)
      })
    }
    it(`${p.name} forwards in a test path still stops`, () => {
      expect(stops('tests/unit/x.test.ts', p.key())).toBe(true)
    })
  }

  it('a random token with no provider prefix, in either direction, stays skipped in a test path', () => {
    for (let n = 0; n < 50; n++) {
      const token = pick(ALNUM, 40)
      expect(scan('tests/unit/x.test.ts', `const HF_TOKEN = "${token}"`)).toEqual([])
      expect(scan('tests/unit/x.test.ts', `const HF_TOKEN = "${reverse(token)}"`)).toEqual([])
    }
  })

  it('a reversed look-alike (checksum wrong, repeated characters) does not stop in a test path', () => {
    const b = pick(ALNUM, 30)
    const badChecksum = `ghp_${b}${b62((crc32(b) + 1) >>> 0)}`
    const lookAlikes = [badChecksum, `h${'f_'}${'a'.repeat(34)}`, `AKIA${'A'.repeat(16)}`, `sk_live_${'x'.repeat(32)}`]
    for (const v of lookAlikes) expect(stops('tests/unit/x.test.ts', reverse(v))).toBe(false)
  })
})
