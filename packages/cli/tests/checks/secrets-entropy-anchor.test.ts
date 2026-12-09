/**
 * The High-Entropy Secret String check runs its regex only where a keyword (secret, token, password, api key...) sits,
 * not across a whole long line. This file proves:
 *   1. the anchored search returns exactly what the regex returns on the whole line (generated lines, edge cases);
 *   2. a key at a keyword position inside a long minified line is still found, in a full scan;
 *   3. on a big minified-like file the regex is fed a small part of the text (a count of characters fed, not a wall time).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RE2JS } from 're2js'
import type { FileInfo, Policy } from '@agenticcli/shared'
import { checkSecretsWithStats, HIGH_ENTROPY_RE, highEntropyMatches } from '../../src/checks/secrets.js'
import { foldContent, prefilterControl } from '../../src/core/rule-prefilter.js'

vi.setConfig({ testTimeout: 120_000 })

const POLICY = {
  version: 1,
  project: { name: 't', framework: 'next', risk_profile: 'standard' },
  scan: { changed_files_only: false, generate_report: false },
  block: ['hardcoded_secret', 'exposed_env'],
  report: {},
} as unknown as Policy

afterEach(() => {
  prefilterControl.enabled = true
  vi.restoreAllMocks()
})

function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
const pick = (r: () => number, n: number, alphabet = ALNUM): string => {
  let s = ''
  for (let i = 0; i < n; i++) s += alphabet[Math.floor(r() * alphabet.length)]
  return s
}
const oneOf = <T>(r: () => number, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]

const KEYWORDS = ['api_key', 'apiKey', 'api-key', 'apikey', 'secret', 'token', 'password', 'passwd', 'auth_key', 'auth-key', 'authkey', 'access_key', 'access-key', 'accesskey', 'SECRET', 'Token', 'PassWord']
// Letters that fold to a keyword letter under Unicode case rules: the Kelvin sign (k) and the long s.
const ODD = ['K', 'ſ']

function oddKeyword(r: () => number): string {
  let w = oneOf(r, KEYWORDS)
  if (r() < 0.5) w = w.replace('k', ODD[0]).replace('s', ODD[1])
  return w
}

/** One piece of a minified-looking line: junk, a keyword with no assignment, or a keyword assignment of a random shape. */
function piece(r: () => number): string {
  const roll = r()
  const ws = (): string => oneOf(r, ['', ' ', '  ', '\t', ' '.repeat(30)])
  if (roll < 0.3) return `${pick(r, 4)}(${pick(r, 3)},${pick(r, 5)})`
  if (roll < 0.45) return `${oneOf(r, KEYWORDS)}${oneOf(r, ['(x)', '.y', ',', ' ', ''])}`
  if (roll < 0.5) return 'secretoken' + oneOf(r, ['=', ':', ' = ']) + `"${pick(r, 40)}"`
  const q = oneOf(r, ['"', "'", '`', ''])
  const len = oneOf(r, [31, 32, 33, 40, 63, 64, 65, 66, 80])
  const value = pick(r, len, ALNUM + '/+_-' + (r() < 0.2 ? '.' : ''))
  return `${oddKeyword(r)}${ws()}${oneOf(r, ['=', ':', '=', ':='])}${ws()}${q}${value}${q}${oneOf(r, ['', ';', ' + x', '.trim()', '  .x', ',', ' .y'])}`
}

function line(r: () => number, pieces: number): string {
  return Array.from({ length: pieces }, () => piece(r)).join(oneOf(r, ['', ';', ' ', ',']))
}

describe('High-Entropy key check: anchored search', () => {
  it('gives the same matches as the regex on the whole line (generated lines)', () => {
    let total = 0
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const r = rng(seed)
      for (let i = 0; i < 300; i++) {
        const l = line(r, 1 + Math.floor(r() * 30))
        const expected = HIGH_ENTROPY_RE.matchAll(l)
        expect(highEntropyMatches(l, foldContent(l))).toEqual(expected)
        total += expected.length
      }
    }
    // The lines must really hold matches, or the comparison proves nothing.
    expect(total).toBeGreaterThan(1500)
  })

  it('gives the same matches on edge cases', () => {
    const k = 'k'.repeat(32)
    const cases = [
      '',
      'token',
      `token=${k}`,
      `token = ${k}`,
      `token:${k}`,
      `TOKEN\t=\t"${k}"`,
      `secretoken=${k}`, // the second keyword starts inside the first
      `tokentoken=${k}`,
      `token=${k}token=${k}`, // two matches, the second right after the first
      `token="${k}"token="${k}"`,
      `token=${'k'.repeat(31)}`, // one short
      `token=${'k'.repeat(64)}`,
      `token=${'k'.repeat(65)}`, // the class stops at 64, a 65th is left over
      `token="${'k'.repeat(64)}"x`,
      `token = ${'k'.repeat(64)}.x`, // a dot after the match: not a leak
      `token = ${'k'.repeat(64)}   + x`,
      `token${' '.repeat(5000)}=${' '.repeat(5000)}"${k}"`,
      `x${' '.repeat(5000)}token`,
      `Key=1 api_Key=${k}`, // Kelvin sign
      `baſe secret=${k}`, // long s
      `passſwd=${k} ſecret=${k}`,
      `İ token=${k}`, // upper-case I with a dot: its lower case is two characters
      `İ${'x'.repeat(20)} api_key = "${k}"`,
      `token=${k}\ntoken=${k}`,
      `api_key=${k};api-key=${k};apikey=${k};auth_key=${k};authkey=${k};access-key=${k}`,
      `${'a'.repeat(100000)}secret=${k}${'b'.repeat(100000)}`,
    ]
    for (const c of cases) expect(highEntropyMatches(c, foldContent(c))).toEqual(HIGH_ENTROPY_RE.matchAll(c))
  })

  it('still finds a key at a keyword position inside a long minified line', () => {
    const r = rng(11)
    const key = pick(r, 40)
    const filler = (): string => Array.from({ length: 2000 }, () => `${pick(r, 6)}(${pick(r, 3)},${pick(r, 4)})`).join(';')
    const minified = `${filler()};var cfg={a:1,auth_token:"${key}",b:2};${filler()};t=tokenize(a);${filler()}`
    const files: FileInfo[] = [{ path: '/x/app.min.js', relativePath: 'app.min.js', content: `var x=1;\n${minified}\nvar y=2;` }]
    const on = checkSecretsWithStats(files, POLICY)
    prefilterControl.enabled = false
    const off = checkSecretsWithStats(files, POLICY)
    prefilterControl.enabled = true
    const hits = on.findings.filter((f) => f.title === 'High-Entropy Secret String')
    expect(hits.length).toBe(1)
    expect(hits[0].line).toBe(2)
    expect(on).toEqual(off)
  })

  it('feeds the regex a small part of a minified-like line that is full of keywords', () => {
    // 3000 keyword words on one 2.5 MB line, none of them an assignment of a long value: nothing to find.
    const r = rng(5)
    const parts: string[] = []
    for (let i = 0; i < 3000; i++) {
      const filler = Array.from({ length: 80 }, () => `${pick(r, 5)}(${pick(r, 3)})`).join(';')
      parts.push(`${filler};${oneOf(r, ['token', 'secret', 'password', 'api_key', 'access'])}(${pick(r, 4)})`)
    }
    const content = parts.join(';')
    expect(content.length).toBeGreaterThan(2_000_000)

    const fed = (fn: () => unknown): number => {
      let chars = 0
      const orig = RE2JS.prototype.matcher
      const spy = vi.spyOn(RE2JS.prototype, 'matcher').mockImplementation(function (this: RE2JS, input: unknown) {
        chars += typeof input === 'string' ? input.length : 0
        return orig.call(this, input as string)
      })
      try {
        fn()
      } finally {
        spy.mockRestore()
      }
      return chars
    }
    const folded = foldContent(content)
    let anchored: unknown[] = []
    let whole: unknown[] = []
    const anchoredChars = fed(() => { anchored = highEntropyMatches(content, folded) })
    const wholeChars = fed(() => { whole = HIGH_ENTROPY_RE.matchAll(content) })
    expect(anchored).toEqual(whole)
    // Anchored: about 3000 windows of at most a few hundred characters. Whole line: all of it.
    expect(anchoredChars).toBeLessThan(content.length * 0.2)
    expect(wholeChars).toBeGreaterThan(anchoredChars * 5)
  })

  it('a keyword-dense long line (a keyword every 10 characters) is searched whole, never read more than once', () => {
    const r = rng(9)
    const k = pick(r, 40)
    const content = Array.from({ length: 30_000 }, (_, i) => (i === 20_000 ? `secret="${k}"` : `${pick(r, 4)}tok${oneOf(r, ['en', 'ens'])}`)).join(';')
    const folded = foldContent(content)
    let chars = 0
    const orig = RE2JS.prototype.matcher
    const spy = vi.spyOn(RE2JS.prototype, 'matcher').mockImplementation(function (this: RE2JS, input: unknown) {
      chars += typeof input === 'string' ? input.length : 0
      return orig.call(this, input as string)
    })
    let anchored: unknown[] = []
    try {
      anchored = highEntropyMatches(content, folded)
    } finally {
      spy.mockRestore()
    }
    expect(anchored).toEqual(HIGH_ENTROPY_RE.matchAll(content))
    expect(anchored.length).toBe(1)
    expect(chars).toBeLessThanOrEqual(content.length) // the windows would have added up to about 7 times the line
  })
})
