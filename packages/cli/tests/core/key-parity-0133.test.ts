/**
 * Key parity with 0.13.3. The 0.13.3 free bundle blocked on 26 rules; 0.14.0 keeps only the key rules' stop, through the
 * built-in key check. This test lists every key format behind those 26 rules (12 key rules, 1 name-based env rule) plus
 * the built-in key patterns of 0.13.3, and checks with the full `scan()` that:
 *   - a real-format key written the way its SDK documents it (a plain call argument, NO secret-sounding variable name)
 *     in `src/` stops the scan, and
 *   - a look-alike of the same format does not.
 * The non-key rules (eval, shell=True, TLS off, JWT none, weak crypto ...) report at warn in 0.14.0 on purpose and are not
 * part of this test.
 *
 * Formats (0.13.3 bundle rule -> format):
 *   generic.secrets.anthropic-api-key     sk-ant-api03- + 80..100
 *   generic.secrets.aws-access-key        AKIA / ASIA + 16 (AGPA, AIDA, AROA, AIPA, ANPA, ANVA, A3T are account or role
 *                                         identifiers, not credentials: not part of this test)
 *   generic.secrets.azure-storage-key     AccountKey= + 88 base64 characters
 *   generic.secrets.db-connection-string  postgres, postgresql, mysql, mongodb, mongodb+srv, redis, mssql, sqlserver URLs
 *   generic.secrets.gcp-service-account-key  service-account JSON (its private key is a PEM block)
 *   generic.secrets.github-token          ghp_ gho_ ghu_ ghs_ ghr_ + 36 (checksum), github_pat_
 *   generic.secrets.huggingface-token     hf_ + 34
 *   generic.secrets.openai-api-key        sk-proj- + 43.., sk- + 48
 *   generic.secrets.private-key-pem       PEM private key block
 *   generic.secrets.resend-api-key        re_ + 6..12 + _ + 20..40
 *   generic.secrets.slack-token           xoxb- xoxp- xoxa- xoxr- xoxs- (xoxo-) + digits and letters
 *   generic.secrets.stripe-live-key       sk_live_ / rk_live_ + 24..
 *   nextjs.secrets.env-public-prefix-secret  NEXT_PUBLIC_<SECRET name>= in an env file
 * Built-in only in 0.13.3: Google AIza, Supabase sb_secret_.
 *
 * Every key is built at runtime from parts, random, never real (rules: tests/helpers/fake-keys.ts). Nothing here leaves
 * vitest: no network, no process, only temp files.
 */
import { generateKeyPairSync } from 'node:crypto'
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
const r = rng(20261209)
const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
const URLSAFE = ALNUM + '-_'
const UP32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
const B64 = ALNUM + '+/'
const DIGITS = '0123456789'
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
const base62 = (n: number): string => {
  let out = ''
  for (let v = n; v > 0; v = Math.floor(v / 62)) out = ALNUM_B62[v % 62] + out
  return out.padStart(6, '0')
}
const ALNUM_B62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
const withChecksum = (prefix: string): string => {
  const body = pick(ALNUM, 30)
  return prefix + body + base62(crc32(body))
}
const wrongChecksum = (prefix: string): string => prefix + pick(ALNUM, 30) + 'zzzzzz' // the chance of a matching checksum is 1 in 56 billion

const pem = (): string => generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
const azureKey = (): string => pick(B64, 85) + pick('AQgw', 1) + '=='
const azureConn = (key: string): string => 'DefaultEndpointsProtocol=https;AccountName=acct' + pick('abcdefgh', 4) + ';AccountKey=' + key + ';EndpointSuffix=core.windows.net'
const sa = (privateKey: string, keyId: string): string =>
  JSON.stringify({ type: 'service_account', project_id: 'proj-' + pick('abcdefgh', 6), private_key_id: keyId, private_key: privateKey, client_email: 'svc@proj.iam.example.net' }, null, 2)

interface Format {
  name: string
  /** the file, relative to the project root */
  path: string
  /** the file text around the value, with no secret-sounding variable name */
  wrap: (v: string) => string
  real: () => string
  lookAlike?: () => string
}
const DB_HOSTS = [
  () => 'db.' + pick('abcdefghijklmnop', 12) + '.supabase.co',
  () => 'prod-' + pick('abcdefgh', 6) + '.' + pick('abcdefghijklmnop', 10) + '.us-east-1.rds.amazonaws.com',
  () => '10.0.' + Math.floor(r() * 200 + 2) + '.' + Math.floor(r() * 200 + 2),
  () => 'db-' + pick('abcdefgh', 5) + '.internal.corp',
]
const call = (v: string): string => 'import { connect } from "sdk"\nconnect("' + v + '")\n'
const src = (name: string, wrap = call): Pick<Format, 'path' | 'wrap'> => ({ path: 'src/lib/' + name + '.ts', wrap })

const FORMATS: Format[] = [
  { name: 'anthropic', ...src('anthropic'), real: () => 'sk' + '-ant-api03-' + pick(URLSAFE, 93) + 'AA', lookAlike: () => 'sk' + '-ant-api03-' + 'a'.repeat(93) },
  { name: 'aws AKIA', ...src('aws-akia'), real: () => 'AK' + 'IA' + pick(UP32, 16), lookAlike: () => 'AK' + 'IA' + 'A0A1A8A9A0A1A8A9' },
  { name: 'aws ASIA (temporary key id)', ...src('aws-asia'), real: () => 'AS' + 'IA' + pick(UP32, 16), lookAlike: () => 'AS' + 'IA' + 'A0A1A8A9A0A1A8A9' },
  {
    name: 'azure storage',
    ...src('azure', (v) => 'import { BlobServiceClient } from "@azure/storage-blob"\nBlobServiceClient.fromConnectionString("' + azureConn(v) + '")\n'),
    real: azureKey,
    lookAlike: () => 'A'.repeat(86) + '==',
  },
  ...['postgres', 'postgresql', 'mysql', 'mongodb', 'redis', 'mssql', 'sqlserver'].map((scheme): Format => ({
    name: 'db url ' + scheme,
    ...src('db-' + scheme),
    real: () => scheme + '://app_' + pick('abcdefgh', 4) + ':' + pick(ALNUM, 20) + '@' + DB_HOSTS[Math.floor(r() * DB_HOSTS.length)]() + ':5432/app',
    lookAlike: () => scheme + '://postgres:postgres@localhost:5432/app',
  })),
  {
    name: 'gcp service account json',
    path: 'src/config/service-account.json',
    wrap: (v) => v,
    real: () => sa(pem(), pick('0123456789abcdef', 40)),
    lookAlike: () => sa('-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n', '0'.repeat(40)),
  },
  ...['ghp_', 'gho_', 'ghu_', 'ghs_', 'ghr_'].map((p): Format => ({
    name: 'github ' + p,
    ...src('github-' + p.slice(0, 3)),
    real: () => withChecksum('gh' + p.slice(2)),
    lookAlike: () => wrongChecksum('gh' + p.slice(2)),
  })),
  {
    name: 'github fine-grained',
    ...src('github-fg'),
    real: () => 'github' + '_pat_' + pick(ALNUM, 22) + '_' + pick(ALNUM, 59),
    lookAlike: () => 'github' + '_pat_' + 'a'.repeat(22) + '_' + 'a'.repeat(59),
  },
  { name: 'huggingface', ...src('hf'), real: () => 'h' + 'f_' + pick(ALNUM, 34), lookAlike: () => 'h' + 'f_' + 'a'.repeat(34) },
  { name: 'openai sk-proj', ...src('openai-proj'), real: () => 'sk' + '-proj-' + pick(URLSAFE, 48), lookAlike: () => 'sk' + '-proj-' + 'a'.repeat(48) },
  { name: 'openai sk (legacy 48)', ...src('openai-legacy'), real: () => 'sk' + '-' + pick(ALNUM, 48), lookAlike: () => 'sk' + '-' + 'a'.repeat(48) },
  {
    name: 'pem private key',
    ...src('pem', (v) => 'const pem = `' + v + '`\nsign(pem)\n'),
    real: pem,
    lookAlike: () => '-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n',
  },
  { name: 'resend', ...src('resend'), real: () => 'r' + 'e_' + pick(ALNUM, 8) + '_' + pick(ALNUM, 24), lookAlike: () => 'r' + 'e_' + 'x'.repeat(8) + '_' + 'x'.repeat(24) },
  ...['xoxb-', 'xoxp-', 'xoxa-', 'xoxr-', 'xoxs-'].map((p): Format => ({
    name: 'slack ' + p,
    ...src('slack-' + p.slice(3, 4)),
    real: () => 'xo' + p.slice(2) + pick(DIGITS, 12) + '-' + pick(DIGITS, 13) + '-' + pick(ALNUM, 24),
    lookAlike: () => 'xo' + p.slice(2) + '1'.repeat(12) + '-' + '1'.repeat(13) + '-' + 'a'.repeat(24),
  })),
  { name: 'stripe sk_live', ...src('stripe-sk'), real: () => 'sk' + '_live_' + pick(ALNUM, 24), lookAlike: () => 'sk' + '_live_' + 'x'.repeat(24) },
  { name: 'stripe rk_live', ...src('stripe-rk'), real: () => 'rk' + '_live_' + pick(ALNUM, 24), lookAlike: () => 'rk' + '_live_' + 'x'.repeat(24) },
  { name: 'google api (built-in only)', ...src('google'), real: () => 'AI' + 'za' + pick(URLSAFE, 35), lookAlike: () => 'AI' + 'za' + 'a'.repeat(35) },
  { name: 'supabase sb_secret_ (built-in only)', ...src('supabase'), real: () => 'sb' + '_secret_' + pick(URLSAFE, 32), lookAlike: () => 'sb' + '_secret_' + 'a'.repeat(32) },
  {
    name: 'next public secret (env file)',
    path: '.env.local',
    wrap: (v) => 'NEXT_PUBLIC_' + 'SECRET_KEY=' + v + '\n',
    real: () => pick(ALNUM, 32),
  },
]

const dirs: string[] = []
afterAll(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

async function scanOne(path: string, text: string): Promise<Finding[]> {
  const dir = mkdtempSync(join(tmpdir(), 'shipguard-key-parity-'))
  dirs.push(dir)
  writeFileSync(join(dir, 'package.json'), '{"name":"probe"}', 'utf-8')
  mkdirSync(dirname(join(dir, path)), { recursive: true })
  writeFileSync(join(dir, path), text, 'utf-8')
  const cwd = process.cwd()
  process.chdir(dir)
  try {
    const result = await scan({ changedOnly: false, generateReport: false, strict: false, json: false, reportPath: '.shipguard/reports/latest.md' })
    return result.findings
  } finally {
    process.chdir(cwd)
  }
}
const stops = (found: Finding[]): boolean => found.some((f) => f.blocking === true && !f.suppressed)

describe('0.13.3 key parity: a real-format key passed to its SDK stops the full scan', () => {
  for (const f of FORMATS) {
    it(f.name, async () => {
      const found = await scanOne(f.path, f.wrap(f.real()))
      expect(stops(found), f.name + ': ' + JSON.stringify(found.map((x) => [x.id, x.confidence, x.blocking]))).toBe(true)
    })
  }
})

describe('0.13.3 key parity: a look-alike of the same format does not stop', () => {
  for (const f of FORMATS) {
    if (f.lookAlike === undefined) continue
    const look = f.lookAlike
    it(f.name, async () => {
      const found = await scanOne(f.path, f.wrap(look()))
      expect(stops(found), f.name + ': ' + JSON.stringify(found.map((x) => [x.id, x.confidence, x.blocking]))).toBe(false)
    })
  }
})

// A folder never hides a real key (0.13.3 stopped in all of these), and a look-alike is judged the same way there.
const FOLDERS = ['tests/unit', 'docs/guide', 'examples/app', 'demo/site']
const inFolder = (f: Format, folder: string): string => folder + '/' + f.path.replace(/^src\//, '').replace(/^lib\//, '')
const PLACEABLE = FORMATS.filter((f) => f.path.startsWith('src/'))

describe('0.13.3 key parity per folder: a real-format key stops in tests, docs, examples and demo paths', () => {
  for (const folder of FOLDERS) {
    for (const f of PLACEABLE) {
      it(folder + ': ' + f.name, async () => {
        const found = await scanOne(inFolder(f, folder), f.wrap(f.real()))
        expect(stops(found), JSON.stringify(found.map((x) => [x.id, x.confidence, x.blocking]))).toBe(true)
      })
    }
  }
})

describe('0.13.3 key parity per folder: a look-alike does not stop there either', () => {
  for (const folder of FOLDERS) {
    for (const f of PLACEABLE) {
      if (f.lookAlike === undefined) continue
      const look = f.lookAlike
      it(folder + ': ' + f.name, async () => {
        const found = await scanOne(inFolder(f, folder), f.wrap(look()))
        expect(stops(found), JSON.stringify(found.map((x) => [x.id, x.confidence, x.blocking]))).toBe(false)
      })
    }
  }
})

// These four were never prefix-matched on their own (not in the 0.13.3 blocking list); the CHANGELOG says so.
describe('npm, DigitalOcean, Shopify and PyPI tokens are found after a secret-sounding name, not as a bare value or in a comment', () => {
  const tokens: Array<[string, string, () => string]> = [
    ['npm', 'NPM_TOKEN', () => withChecksum('np' + 'm_')],
    ['digitalocean', 'DIGITALOCEAN_TOKEN', () => 'dop' + '_v1_' + pick('0123456789abcdef', 64)],
    ['shopify', 'SHOPIFY_ADMIN_TOKEN', () => 'shp' + 'at_' + pick('0123456789abcdef', 32)],
    ['pypi', 'PYPI_TOKEN', () => 'py' + 'pi-AgEIcHlwaS5vcmc' + pick(URLSAFE, 70)],
  ]
  for (const [name, varName, build] of tokens) {
    it(name + ': stops after its name', async () => {
      expect(stops(await scanOne('src/lib/' + name + '.ts', 'export const ' + varName + ' = "' + build() + '"\n'))).toBe(true)
    })
    it(name + ': a bare value is not matched by its prefix', async () => {
      expect(stops(await scanOne('src/lib/' + name + '.ts', call(build())))).toBe(false)
    })
    it(name + ': a value after its name in a comment line is not found', async () => {
      expect(stops(await scanOne('src/lib/' + name + '.ts', '// ' + varName + ' = "' + build() + '"\n'))).toBe(false)
    })
  }
})

// Database URLs on this machine: a default password is a stand-in (reported, never a stop); a real host with a real
// password stops in every folder; a random-looking password stops even on localhost (only defaults are stand-ins).
describe('database URL on this machine: default password reported not stopping, real host stops, random password stops', () => {
  const PLACES = ['src/lib', ...FOLDERS]
  const DEFAULTS: Array<[string, string]> = [['postgres', 'postgres'], ['root', 'root'], ['admin', 'admin']]
  const reported = (found: Finding[]): boolean => found.some((f) => f.id.includes('db-connection-string'))
  for (const place of PLACES) {
    for (const scheme of ['postgres', 'mysql']) {
      for (const host of ['localhost', '127.0.0.1']) {
        it(place + ': ' + scheme + ' on ' + host + ' with a default password is reported, does not stop', async () => {
          for (const [u, p] of DEFAULTS) {
            const found = await scanOne(place + '/db-' + scheme + '.ts', call(scheme + '://' + u + ':' + p + '@' + host + ':5432/app'))
            expect(reported(found), u + ':' + p).toBe(true)
            expect(stops(found), u + ':' + p + ' ' + JSON.stringify(found.map((x) => [x.id, x.blocking]))).toBe(false)
          }
        })
        it(place + ': ' + scheme + ' on ' + host + ' with a random-looking password stops', async () => {
          const found = await scanOne(place + '/db-' + scheme + '.ts', call(scheme + '://app_' + pick('abcdefgh', 4) + ':' + pick(ALNUM, 20) + '@' + host + ':5432/app'))
          expect(stops(found), JSON.stringify(found.map((x) => [x.id, x.blocking]))).toBe(true)
        })
      }
      it(place + ': ' + scheme + ' on a real host with a non-default password stops', async () => {
        const found = await scanOne(place + '/db-' + scheme + '.ts', call(scheme + '://app_' + pick('abcdefgh', 4) + ':' + pick(ALNUM, 20) + '@db.' + pick('abcdefghijklmnop', 12) + '.supabase.co:5432/app'))
        expect(stops(found), JSON.stringify(found.map((x) => [x.id, x.blocking]))).toBe(true)
      })
    }
  }
})
