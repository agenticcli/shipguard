/**
 * F2 review fix: a real-format key is never demoted. 3000 random keys per provider, all in one file, one per
 * line: every one must stop the push (a blocking finding on its own line), none shown as a look-alike.
 *
 * Fail-before: the prefix strip cut at a `-` or `_` inside the random part (about 4% of sk-proj- keys,
 * 0.6% of sb_secret_, 0.1% of AIza) and the key was judged on the short rest.
 */
import { describe, expect, it, vi } from 'vitest'
import type { FileInfo, Policy } from '@agenticcli/shared'
import { secretsCheck } from '../../src/checks/secrets.js'

vi.setConfig({ testTimeout: 120_000 })

const POLICY = {
  version: 1,
  project: { name: 't', framework: 'next', risk_profile: 'standard' },
  scan: { changed_files_only: false, generate_report: false },
  block: ['hardcoded_secret', 'exposed_env'],
  report: {},
} as unknown as Policy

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
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
const URLSAFE = ALNUM + '-_'
const pick = (r: () => number, alphabet: string, n: number): string => {
  let s = ''
  for (let i = 0; i < n; i++) s += alphabet[Math.floor(r() * alphabet.length)]
  return s
}
function crc32(text: string): number {
  let c = 0xffffffff
  for (let i = 0; i < text.length; i++) {
    c ^= text.charCodeAt(i)
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  }
  return (c ^ 0xffffffff) >>> 0
}
const B62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
const base62 = (n: number): string => {
  let out = ''
  for (let v = n; v > 0; v = Math.floor(v / 62)) out = B62[v % 62] + out
  return out.padStart(6, '0')
}

const N = 3000
const r = rng(20261207)
const providers: Array<{ name: string; key: () => string }> = [
  { name: 'github classic', key: () => { const b = pick(r, ALNUM, 30); return `ghp_${b}${base62(crc32(b))}` } },
  { name: 'github fine-grained', key: () => `github_pat_${pick(r, ALNUM, 22)}_${pick(r, ALNUM, 59)}` },
  { name: 'aws access key id', key: () => `AKIA${pick(r, B32, 16)}` },
  { name: 'stripe live', key: () => `sk_live_${pick(r, ALNUM, 24 + Math.floor(r() * 75))}` },
  { name: 'openai project', key: () => `sk-proj-${pick(r, URLSAFE, 60 + Math.floor(r() * 90))}` },
  { name: 'anthropic', key: () => `sk-ant-api03-${pick(r, URLSAFE, 93)}AA` },
  { name: 'google', key: () => `AIza${pick(r, URLSAFE, 35)}` },
  { name: 'supabase secret', key: () => `sb_secret_${pick(r, URLSAFE, 20 + Math.floor(r() * 40))}` },
  { name: 'hugging face', key: () => 'h' + `f_${pick(r, ALNUM, 34)}` },
]

describe(`real-format keys are never demoted (${N} random keys per provider)`, () => {
  for (const p of providers) {
    it(p.name, () => {
      const keys = Array.from({ length: N }, () => p.key())
      const file: FileInfo = { path: '/p/src/keys.ts', relativePath: 'src/keys.ts', content: keys.map((k, i) => `const k${i} = "${k}"`).join('\n') }
      const findings = secretsCheck.run([file], POLICY).filter((f) => f.id === 'hardcoded_secret')
      const stopped = new Set(findings.filter((f) => f.blocking && f.confidence !== 'LOW').map((f) => f.line))
      const missed = keys.map((k, i) => ({ k, line: i + 1 })).filter((x) => !stopped.has(x.line)).map((x) => `${x.line}`)
      expect(missed.map((l) => keys[Number(l) - 1]), `demoted or missed keys`).toEqual([])
    })
  }
})
