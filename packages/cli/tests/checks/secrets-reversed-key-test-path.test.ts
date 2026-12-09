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
const HEX = '0123456789abcdef'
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

// An AWS access key id is 20 characters, below the 32-character floor of the High-Entropy rule, so its reversed form is
// found through a rule with a lower floor (the JWT secret one): that variable name is used for it here.
const providers: Array<{ name: string; key: () => string; varName?: string; noBareRule?: boolean }> = [
  { name: 'github classic', key: () => { const b = pick(ALNUM, 30); return `ghp_${b}${b62(crc32(b))}` } },
  { name: 'aws access key id', key: () => `AKIA${pick(B32, 16)}`, varName: 'JWT_SECRET' },
  { name: 'stripe live', key: () => `sk_live_${pick(ALNUM, 32)}` },
  { name: 'openai project', key: () => `sk-proj-${pick(ALNUM, 80)}` },
  { name: 'anthropic', key: () => `sk-ant-api03-${pick(ALNUM, 93)}AA` },
  { name: 'hugging face', key: () => 'h' + `f_${pick(ALNUM, 34)}` },
  { name: 'npm', key: () => `npm_${pick(ALNUM, 36)}`, noBareRule: true },
  { name: 'stripe webhook secret', key: () => `whsec_${pick(ALNUM, 32)}` },
  { name: 'twilio api key', key: () => `SK${pick(HEX, 32)}` },
]

const URLSAFE_BODY = `${ALNUM}-_`
const ROLE_PATHS = ['tests/unit/x.test.ts', 'examples/demo/config.ts', 'docs/guide/setup.md']

function scan(relativePath: string, line: string) {
  const file: FileInfo = { path: `/p/${relativePath}`, relativePath, content: line }
  return secretsCheck.run([file], POLICY).filter((f) => f.id === 'hardcoded_secret')
}
const stops = (relativePath: string, value: string, varName = 'HF_TOKEN'): boolean =>
  scan(relativePath, `const ${varName} = "${value}"`).some((f) => f.blocking && f.confidence !== 'LOW')

describe('reversed provider key in a test, example or docs path', () => {
  for (const p of providers) {
    for (const path of ROLE_PATHS) {
      it(`${p.name} reversed stops in ${path}`, () => {
        for (let n = 0; n < 20; n++) expect(stops(path, reverse(p.key()), p.varName)).toBe(true)
      })
    }
    it(`${p.name} reversed still stops in src/`, () => {
      expect(stops('src/keys.ts', reverse(p.key()), p.varName)).toBe(true)
    })
    it(`${p.name} forwards in a test path still stops`, () => {
      expect(stops('tests/unit/x.test.ts', p.key(), p.varName)).toBe(true)
    })
    // npm_ keys are found through the rule bundle, not a built-in value pattern, so only a named variable is covered here.
    if (p.noBareRule !== true) {
      it(`${p.name} forwards, bare in a call, stops in a test path`, () => {
        expect(scan('tests/unit/x.test.ts', `client.auth("${p.key()}")`).some((f) => f.blocking && f.confidence !== 'LOW')).toBe(true)
      })
    }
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

  it('a random token ending in a backwards provider prefix does not stop in a test path', () => {
    const URLSAFE = `${ALNUM}-_`
    const ends = ['-ks', '_er', '_fh', '_mpn', '-xox', '_ver', '-tapg']
    for (const end of ends) {
      for (let n = 0; n < 20; n++) {
        const token = pick(ALNUM, 8) + '-' + pick(URLSAFE, 31 - end.length) + end // always one symbol inside
        expect(stops('tests/unit/x.test.ts', token), end).toBe(false)
      }
    }
  })

  it('a backwards value with the right prefix but wrong length or symbols does not stop', () => {
    const wrong = [
      reverse('h' + `f_${pick(ALNUM, 40)}`), // too long for a Hugging Face token
      reverse('h' + `f_${pick(ALNUM, 33)}!`), // a symbol inside
      reverse(`sk-${pick(ALNUM, 30)}`), // too short for a legacy OpenAI key
      reverse(`sk-${pick(ALNUM, 40)}!@#$%^&*`), // symbols after the prefix
      reverse(`npm_${pick(ALNUM, 30)}`),
      reverse(`SK${pick(HEX, 31)}Z`),
      reverse(`whsec_${pick(ALNUM, 20)}`),
    ]
    for (const v of wrong) expect(stops('tests/unit/x.test.ts', v)).toBe(false)
  })

  it('whsec_ and Twilio look-alikes (repeated characters, upper-case hex) do not stop in a test path', () => {
    const lookAlikes = [`whsec_${'a'.repeat(32)}`, `SK${'0'.repeat(32)}`, `SK${pick('0123456789ABCDEF', 32)}`]
    for (const v of lookAlikes) {
      expect(stops('tests/unit/x.test.ts', v)).toBe(false)
      expect(stops('tests/unit/x.test.ts', reverse(v))).toBe(false)
    }
  })

  it('a Twilio placeholder made of a hex run does not stop in a test path', () => {
    const runs = [
      `SK${'0123456789abcdef'.repeat(2)}`,
      `SK0123456789abcdef${pick(HEX, 16)}`,
      `SK${pick(HEX, 10)}fedcba98765432${pick(HEX, 8)}`,
    ]
    for (const v of runs) {
      expect(stops('tests/unit/x.test.ts', v), v.slice(0, 6)).toBe(false)
      expect(stops('tests/unit/x.test.ts', reverse(v)), v.slice(0, 6)).toBe(false)
    }
  })

  it('reversed full-length OpenAI project (164 characters) and service-account (167) keys stop in test, example and docs paths', () => {
    const body = (): string => `${pick(URLSAFE_BODY, 74)}T3BlbkFJ${pick(URLSAFE_BODY, 74)}`
    for (const path of ROLE_PATHS) {
      for (let n = 0; n < 10; n++) {
        const project = `sk-proj-${body()}`
        const service = `sk-svcacct-${body()}`
        expect(project.length).toBe(164)
        expect(service.length).toBe(167)
        expect(stops(path, reverse(project)), `${path} sk-proj`).toBe(true)
        expect(stops(path, reverse(service)), `${path} sk-svcacct`).toBe(true)
      }
    }
  })

  it('a Stripe test key stays skipped in a test path, forwards and backwards', () => {
    const key = `sk_test_${pick(ALNUM, 32)}`
    expect(stops('tests/unit/x.test.ts', reverse(key))).toBe(false)
    expect(stops('tests/unit/x.test.ts', key)).toBe(false)
  })

  it('a 64 KB line of chained token= values in a test path scans in under 2 s', () => {
    const line = Array.from({ length: 1600 }, () => `token=${pick(ALNUM, 40)}`).join('')
    expect(line.length).toBeGreaterThan(64_000)
    const start = Date.now()
    scan('tests/unit/big.test.ts', line)
    expect(Date.now() - start).toBeLessThan(2000)
  })
})
