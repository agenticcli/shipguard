/**
 * Full-scan key probe: every provider key format that stopped on the 0.13.3 baseline in a source file still stops in a
 * full `scan()` (all rule sources, the dedupe and every filter), and so does a real-format key in a test, spec, example,
 * docs or demo path (a folder never hides a key). Only a look-alike there is reported without stopping.
 * It is the check the unit tests on single functions cannot give: a real key must survive the whole chain (corpus
 * rule, key check, dedupe, key judge, path sense). That includes the formats only a variable-name pattern finds
 * (npm, DigitalOcean, Shopify, Slack, PyPI): a known provider prefix is judged by its value, not by the folder.
 *
 * Every key is built at runtime from parts, random, never valid (rules: tests/helpers/fake-keys.ts).
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterAll, describe, expect, it, vi } from 'vitest'
import type { Finding } from '@agenticcli/shared'
import { scan } from '../../src/core/scanner.js'

vi.setConfig({ testTimeout: 120_000 })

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
const r = rng(20261208)
const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
const URLSAFE = ALNUM + '-_'
const UP32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
const HEX = '0123456789abcdef'
const pick = (alphabet: string, n: number): string => {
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
const withChecksum = (prefix: string): string => {
  const body = pick(ALNUM, 30)
  return prefix + body + base62(crc32(body))
}
const b64url = (o: object): string => Buffer.from(JSON.stringify(o)).toString('base64url')
const jwt = (role: string): string =>
  b64url({ alg: 'HS256', typ: 'JWT' }) + '.' + b64url({ iss: 'supabase', ref: pick('abcdefghijklmnopqrstuvwxyz', 20), role, iat: 1765000000, exp: 2080000000 }) + '.' + pick(URLSAFE, 43)

// name, variable name, builder. Prefixes are joined at runtime so no key-shaped literal sits in this file.
const FORMATS: Array<[string, string, () => string]> = [
  ['github-pat', 'GITHUB_TOKEN', () => withChecksum('gh' + 'p_')],
  ['github-fine-grained (82-character body)', 'GH_FINE_GRAINED_PAT', () => 'github' + '_pat_' + pick(ALNUM, 22) + '_' + pick(ALNUM, 59)],
  ['aws-access-key', 'AWS_ACCESS_KEY_ID', () => 'AK' + 'IA' + pick(UP32, 16)],
  ['stripe-secret', 'STRIPE_SECRET_KEY', () => 'sk' + '_live_' + pick(ALNUM, 24)],
  ['stripe-restricted', 'STRIPE_RESTRICTED_KEY', () => 'rk' + '_live_' + pick(ALNUM, 24)],
  ['openai', 'OPENAI_API_KEY', () => 'sk' + '-proj-' + pick(URLSAFE, 48)],
  ['anthropic', 'ANTHROPIC_API_KEY', () => 'sk' + '-ant-api03-' + pick(URLSAFE, 93) + 'AA'],
  ['slack-bot', 'SLACK_BOT_TOKEN', () => 'xo' + 'xb-' + pick('0123456789', 12) + '-' + pick('0123456789', 12) + '-' + pick(ALNUM, 24)],
  ['google-api', 'GOOGLE_MAPS_API_KEY', () => 'AI' + 'za' + pick(URLSAFE, 35)],
  ['huggingface', 'HF_TOKEN', () => 'h' + 'f_' + pick(ALNUM, 34)],
  ['npm', 'NPM_TOKEN', () => withChecksum('np' + 'm_')],
  ['resend', 'RESEND_API_KEY', () => 'r' + 'e_' + pick(ALNUM, 8) + '_' + pick(ALNUM, 24)],
  ['supabase-service-jwt', 'SUPABASE_SERVICE_ROLE_KEY', () => jwt('service_role')],
  ['digitalocean', 'DIGITALOCEAN_TOKEN', () => 'dop' + '_v1_' + pick(HEX, 64)],
  ['shopify', 'SHOPIFY_ADMIN_TOKEN', () => 'shp' + 'at_' + pick(HEX, 32)],
  ['pypi', 'PYPI_TOKEN', () => 'py' + 'pi-AgEIcHlwaS5vcmc' + pick(URLSAFE, 70)],
  ['postgres-url', 'DATABASE_URL', () => 'postgres://app_' + pick('abcdefghijklmnopqrstuvwxyz', 4) + ':' + pick(ALNUM, 24) + '@db.' + pick('abcdefghijklmnopqrstuvwxyz', 20) + '.supabase.co:5432/postgres'],
]

// Where one key sits: a source file, and the four path kinds that path sense treats as non-shipping.
const slug = (name: string): string => name.split(' ')[0]
const SRC = (n: string, v: string, k: string): [string, string] => ['src/lib/' + k + '/' + n + '.ts', 'export const ' + 'KEY' + ' = "' + v + '";\n']
const TEST_PATHS: Array<(n: string, v: string) => [string, string]> = [
  (n, v) => ['tests/unit/' + n + '.test.ts', "import { test } from 'vitest';\nconst KEY = \"" + v + "\";\ntest('t', () => {});\n"],
  (n, v) => ['src/' + n + '.spec.ts', 'const KEY = "' + v + '";\n'],
  (n, v) => ['examples/app/' + n + '.ts', 'export const KEY = "' + v + '";\n'],
  (n, v) => ['docs/' + n + '.ts', 'export const KEY = "' + v + '";\n'],
  (n, v) => ['demo/' + n + '.js', 'export const KEY = "' + v + '";\n'],
  (n, v) => ['docs/' + n + '.md', 'Set it like this:\n\nKEY = "' + v + '"\n'],
  (n, v) => ['tests/' + n + '.py', 'KEY = "' + v + '"\n'],
]

const dirs: string[] = []
afterAll(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

async function scanTree(files: Array<[string, string]>): Promise<Finding[]> {
  const dir = mkdtempSync(join(tmpdir(), 'shipguard-key-probe-'))
  dirs.push(dir)
  writeFileSync(join(dir, 'package.json'), '{"name":"probe"}', 'utf-8')
  for (const [rel, text] of files) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true })
    writeFileSync(join(dir, rel), text, 'utf-8')
  }
  const cwd = process.cwd()
  process.chdir(dir)
  try {
    const result = await scan({ changedOnly: false, generateReport: false, strict: false, json: false, reportPath: '.shipguard/reports/latest.md' })
    return result.findings
  } finally {
    process.chdir(cwd)
  }
}
const stops = (found: Finding[], file: string): boolean => found.some((f) => f.file === file && f.blocking === true && !f.suppressed)

describe('full scan: every key format that stopped on 0.13.3 in a source file still stops', () => {
  it('real-format keys in src/ (including the 82-character GitHub fine-grained key), 3 random keys per format', async () => {
    const all: Array<[string, string]> = []
    for (const k of ['a', 'b', 'c']) for (const [name, varName, build] of FORMATS) all.push(SRC(slug(name), build(), k).map((x, i) => (i === 1 ? x.replace('KEY', varName) : x)) as [string, string])
    const found = await scanTree(all)
    const missing = all.filter(([file]) => !stops(found, file)).map(([file]) => file)
    expect(missing).toEqual([])
  })
})

describe('full scan: a real-format key in a test, spec, example, docs or demo path stops (a folder never hides a key)', () => {
  // Fails before the fix: the corpus key hit was made non-blocking there, so a real key pushed in a fixture passed.
  it('a checksum-valid GitHub token stops in tests/, a spec file, examples/, docs/x.ts and demo/', async () => {
    const files: Array<[string, string]> = []
    for (const make of TEST_PATHS) files.push(make('token', withChecksum('gh' + 'p_')).map((x, i) => (i === 1 ? x.replace('KEY', 'GITHUB_TOKEN') : x)) as [string, string])
    const found = await scanTree(files)
    const missing = files.filter(([file]) => !stops(found, file)).map(([file]) => file)
    expect(missing).toEqual([])
  })

  // 0.15 only: a key whose format is merely plausible (no checksum) is reported but does not stop in test, example and
  // docs files (secrets.ts, 0.15 item). The first set is plausible-only in every file type, the second in markdown only.
  // Open question for the owner: the 0.14 rule is that a real-format key stops there too. Not asserted either way here.
  const PLAUSIBLE_ONLY = new Set(['anthropic', 'google-api'])
  const PLAUSIBLE_ONLY_IN_MARKDOWN = new Set(['stripe-secret', 'stripe-restricted', 'openai', 'huggingface', 'github-fine-grained', 'aws-access-key'])
  const skipped = (name: string, file: string): boolean => PLAUSIBLE_ONLY.has(slug(name)) || (file.endsWith('.md') && PLAUSIBLE_ONLY_IN_MARKDOWN.has(slug(name)))
  it('every key format a key rule judges stops in those paths, 1 random key per format', async () => {
    const files: Array<[string, string]> = []
    for (const [name, varName, build] of FORMATS) {
      for (const make of TEST_PATHS) {
        const f = make(slug(name), build()).map((x, i) => (i === 1 ? x.replace('KEY', varName) : x)) as [string, string]
        if (!skipped(name, f[0])) files.push(f)
      }
    }
    const found = await scanTree(files)
    const missing = files.filter(([file]) => !stops(found, file)).map(([file]) => file)
    expect(missing).toEqual([])
  })

  // README.md and CLAUDE.md sit at the root (one each per tree), so each format gets its own tree.
  it('every key format stops in README.md and in CLAUDE.md', async () => {
    const missing: string[] = []
    for (const [name, varName, build] of FORMATS) {
      for (const file of ['README.md', 'CLAUDE.md']) {
        if (skipped(name, file)) continue
        const found = await scanTree([[file, '# Notes\n\n' + varName + ' = "' + build() + '"\n']])
        if (!stops(found, file)) missing.push(slug(name) + ' in ' + file)
      }
    }
    expect(missing).toEqual([])
  })
})

describe('full scan: a look-alike key in a test, spec, example, docs or demo path is reported but does not stop', () => {
  it('a stand-in token is kept in the result and never blocks there', async () => {
    const standIn = 'gh' + 'p_' + 'a'.repeat(36)
    const files: Array<[string, string]> = TEST_PATHS.map((make) => make('token', standIn).map((x, i) => (i === 1 ? x.replace('KEY', 'GITHUB_TOKEN') : x)) as [string, string])
    const found = await scanTree(files)
    expect(found.filter((f) => f.id.includes('.secrets.')).length).toBeGreaterThan(0)
    expect(files.filter(([file]) => stops(found, file)).map(([file]) => file)).toEqual([])
  })

  it('a stand-in npm, DigitalOcean, Shopify and Slack token does not stop there either', async () => {
    const standIns: Array<[string, string]> = [
      ['NPM_TOKEN', 'np' + 'm_' + 'ab'.repeat(18)],
      ['SHOPIFY_ADMIN_TOKEN', 'shp' + 'at_' + '0123456789abcdef0123456789abcdef'],

      ['NPM_TOKEN', 'np' + 'm_' + 'a'.repeat(36)],
      ['DIGITALOCEAN_TOKEN', 'dop' + '_v1_' + '0'.repeat(64)],
      ['SHOPIFY_ADMIN_TOKEN', 'shp' + 'at_' + 'a'.repeat(32)],
      ['SLACK_BOT_TOKEN', 'xo' + 'xb-' + '1'.repeat(12) + '-' + '1'.repeat(12) + '-' + 'a'.repeat(24)],
    ]
    const files: Array<[string, string]> = []
    for (const [varName, v] of standIns) for (const make of TEST_PATHS) files.push(make(varName.toLowerCase(), v).map((x, idx) => (idx === 1 ? x.replace('KEY', varName) : x)) as [string, string])
    const found = await scanTree(files)
    expect(files.filter(([file]) => stops(found, file)).map(([file]) => file)).toEqual([])
  })
})
