/**
 * The key check looks at each line with a plain text search first and runs the regex only on a line that holds the
 * text every match must contain. This file proves two things:
 *   1. the findings are exactly the same with the text search on and off (generated corpus, fake keys built from parts);
 *   2. on a big file with no keys the regex is fed a small part of the text (a structural count, not a wall time).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RE2JS } from 're2js'
import type { FileInfo, Policy } from '@agenticcli/shared'
import { checkSecretsWithStats } from '../../src/checks/secrets.js'
import { prefilterControl } from '../../src/core/rule-prefilter.js'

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

// Every key is built at run time from parts: no whole key literal sits in this file.
function keyLines(r: () => number): string[] {
  const q = (): string => oneOf(r, ['"', "'", '`', ''])
  const ws = (): string => oneOf(r, ['', ' ', '  ', '\t', ' '.repeat(40)])
  const name = (a: string): string => oneOf(r, [a, a.toUpperCase(), a[0].toUpperCase() + a.slice(1)])
  const kw = ['api_key', 'apiKey', 'api-key', 'secret', 'token', 'password', 'passwd', 'auth_key', 'access_key', 'accessKey', 'authToken']
  const out: string[] = []
  out.push(`const k = ${q()}sk-${'proj'}-${pick(r, 40, ALNUM + '_-')}${q()}`)
  out.push(`k = '${'sk'}-${'ant'}-${'api03'}-${pick(r, 40)}'`)
  out.push(`STRIPE = "${'sk'}_${oneOf(r, ['live', 'test'])}_${pick(r, 28)}"`)
  out.push(`// ${'AK'}${'IA'}${pick(r, 16, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789')} left in a comment`)
  out.push(`${name('aws_secret_access_key')}${ws()}${oneOf(r, ['=', ':'])}${ws()}${q()}${pick(r, 40, ALNUM + '/+')}${q()}`)
  out.push(`${name('jwt_secret')}${ws()}${oneOf(r, ['=', ':'])}${ws()}${q()}${pick(r, 20)}${q()}`)
  out.push(`${name(oneOf(r, kw))}${ws()}${oneOf(r, ['=', ':'])}${ws()}${q()}${pick(r, 32 + Math.floor(r() * 33), ALNUM + '/+_-')}${q()}${oneOf(r, ['', ';', ' + x', '.trim()', '  .x'])}`)
  out.push(`${oneOf(r, ['DATABASE_URL', 'db_url', 'connectionString', ''])}${ws()}${oneOf(r, ['=', ':', ' '])}${ws()}${q()}${oneOf(r, ['postgres', 'mysql', 'mongodb+srv', 'redis', 'amqp'])}://u:${pick(r, 9)}@host:5432/db${q()}`)
  out.push(`const g = "${'gh'}p_${pick(r, 36)}"`)
  out.push(`apiKey: "${'AI'}za${pick(r, 35, ALNUM + '-_')}"`)
  out.push(`SUPABASE = "${'sb'}_secret_${pick(r, 30)}"`)
  out.push(`const rz = "${'rzp'}_live_${pick(r, 20)}"`)
  return out
}
const NOISE = [
  'function tokenize(input) { return input.split(" ") }',
  'const access = require("./access"); // auth helper',
  'export const apiBase = process.env.API_URL',
  'const password = process.env.PASSWORD',
  'if (a:b) { x = y }',
  'secret',
  '',
  '   ',
  'url = "https://example.com/path"',
  'const token = await getToken()',
]

function corpus(seed: number): FileInfo[] {
  const r = rng(seed)
  const files: FileInfo[] = []
  const paths = ['src/app/a.ts', 'src/lib/b.js', '.env', 'config/c.json', 'tests/d.test.ts', 'README.md', 'src/components/e.tsx']
  for (let f = 0; f < 60; f++) {
    const lines: string[] = []
    const n = 5 + Math.floor(r() * 40)
    for (let i = 0; i < n; i++) {
      const roll = r()
      if (roll < 0.35) lines.push(...keyLines(r).filter(() => r() < 0.3))
      else if (roll < 0.45) lines.push(Array.from({ length: 1 + Math.floor(r() * 6) }, () => oneOf(r, keyLines(r))).join(oneOf(r, [';', ' ', ' | '])))
      else lines.push(oneOf(r, NOISE))
    }
    const eol = r() < 0.2 ? '\r\n' : '\n'
    const relativePath = `${f}/${oneOf(r, paths)}`
    files.push({ path: `/x/${relativePath}`, relativePath, content: lines.join(eol) })
  }
  return files
}

function run(files: FileInfo[], gate: boolean) {
  prefilterControl.enabled = gate
  try {
    return checkSecretsWithStats(files, POLICY)
  } finally {
    prefilterControl.enabled = true
  }
}

describe('key check: line text search', () => {
  it('gives the same findings with the text search on and off (generated corpus)', () => {
    let total = 0
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const files = corpus(seed)
      const on = run(files, true)
      const off = run(files, false)
      expect(on).toEqual(off)
      total += on.findings.length
      
    }
    // The corpus must really contain keys, or the comparison proves nothing.
    expect(total).toBeGreaterThan(200)
  })

  it('gives the same findings for a key on the last line, after a long line, and in a CRLF file', () => {
    const r = rng(99)
    const files: FileInfo[] = [
      { path: '/x/a.ts', relativePath: 'a.ts', content: 'x'.repeat(5000) + '\n' + keyLines(r).join('\r\n') },
      { path: '/x/b.js', relativePath: 'b.js', content: 'token ' + ' '.repeat(3000) + ' = "' + pick(r, 40) + '"\n' },
    ]
    expect(run(files, true)).toEqual(run(files, false))
    expect(run(files, true).findings.length).toBeGreaterThan(5)
  })

  it('feeds the regex a small part of a 5 MB minified-like file that holds no key', () => {
    // Long lines, the word "token" and "access" on a few of them, no assignment: nothing to find.
    const r = rng(7)
    const parts: string[] = []
    let size = 0
    while (size < 5 * 1024 * 1024) {
      const line = Array.from({ length: 40 }, () => `${pick(r, 6)}(${pick(r, 3)},${pick(r, 4)})`).join(';')
      const l = r() < 0.03 ? line + ';var t=tokenize(a)' : line
      parts.push(l)
      size += l.length + 1
    }
    const content = parts.join('\n')
    const files: FileInfo[] = [{ path: '/x/big.js', relativePath: 'big.js', content }]

    const fed = (gate: boolean): number => {
      prefilterControl.enabled = gate
      let chars = 0
      const orig = RE2JS.prototype.matcher
      const spy = vi.spyOn(RE2JS.prototype, 'matcher').mockImplementation(function (this: RE2JS, input: unknown) {
        chars += typeof input === 'string' ? input.length : 0
        return orig.call(this, input as string)
      })
      try {
        expect(checkSecretsWithStats(files, POLICY).findings).toEqual([])
      } finally {
        spy.mockRestore()
        prefilterControl.enabled = true
      }
      return chars
    }
    const withGate = fed(true)
    const withoutGate = fed(false)
    // Without the search every pattern that passes the file-level test reads the whole file; with it, only the few lines that hold its text.
    expect(withGate).toBeLessThan(content.length * 0.25)
    expect(withoutGate).toBeGreaterThan(withGate * 4)
  })
})
