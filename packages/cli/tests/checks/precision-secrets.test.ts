// Fake test keys below: assembled at runtime from parts, never valid (rules: tests/helpers/fake-keys.ts).
/**
 * Precision (Dec 2026): name-based secret matches (a variable called secret/token/password holding a long
 * string) skip stand-in values and test/example/docs files. Provider-prefixed keys are judged by VALUE only,
 * so a real key is still caught in any path. fp-* fired on 0.13.x and must not now; tp-* must keep firing.
 */
import { describe, expect, it } from 'vitest'
import type { FileInfo, Policy } from '@agenticcli/shared'
import { checkSecretsWithStats, secretsCheck } from '../../src/checks/secrets.js'

const file = (relativePath: string, content: string): FileInfo => ({ path: `/p/${relativePath}`, relativePath, content })
const POLICY = {
  version: 1,
  project: { name: 't', framework: 'next', risk_profile: 'standard' },
  scan: { changed_files_only: false, generate_report: false },
  block: ['hardcoded_secret', 'exposed_env'],
  report: {},
} as unknown as Policy

const RANDOM_JWT = 'Xk93mQ7vLp2ZrT8wNc4YbH6sJd1FgA5e'
// AWS key ids are 4 letters + 16 base32 characters (A-Z, 2-7): a fixture with 0, 1, 8 or 9 is a look-alike.
const TEST_ONLY_FAKE_AKIA_KEY = 'AK' + 'IAQ7XK23MVLP2ZRT7W'
const run = (...f: FileInfo[]) => secretsCheck.run(f, POLICY).filter((x) => x.id === 'hardcoded_secret')

describe('secrets precision: false alarms that must not fire', () => {
  it('fp-001: a 32-char literal in a test helper (path role)', () => {
    expect(run(file('tests/helpers/auth.ts', `export const token = "${RANDOM_JWT}"`))).toEqual([])
    expect(run(file('src/a.test.ts', `const jwtSecret = "${RANDOM_JWT}"`))).toEqual([])
  })

  it('fp-002: a name-based secret in docs or an example folder', () => {
    expect(run(file('docs/setup.md', `JWT_SECRET=${RANDOM_JWT}`))).toEqual([])
    expect(run(file('examples/app/config.ts', `const apiKey = "${RANDOM_JWT}"`))).toEqual([])
  })

  it('fp-003: a placeholder after a secret name is skipped and counted, not reported', () => {
    const f = file('src/config.example.ts', `export default { secret: "change-me-to-a-long-random-value-0000" }`)
    const r = checkSecretsWithStats([f], POLICY)
    expect(r.findings.filter((x) => x.id === 'hardcoded_secret')).toEqual([])
    expect(r.ignoredTestValues).toBeGreaterThan(0)
  })

  it('fp-004: a documentation marker value in source', () => {
    expect(run(file('src/auth.ts', `const apiKey = "your-api-key-goes-here-1234567890abcdef"`))).toEqual([])
    expect(run(file('src/auth.ts', `const token = "dummy_token_value_for_local_use_only_123"`))).toEqual([])
  })

  it('fp-005: a low-variety value after a secret name', () => {
    expect(run(file('src/auth.ts', `const secret = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"`))).toEqual([])
    expect(run(file('src/auth.ts', `const password = "passwordpasswordpasswordpassword"`))).toEqual([])
  })

  it('fp-006: a database URL for this machine with a well-known dev password', () => {
    expect(run(file('src/db.ts', `const url = "postgres://postgres:postgres@localhost:5432/app"`))).toEqual([])
    expect(run(file('docker/init.sh', `DATABASE_URL=mysql://root:password@127.0.0.1:3306/app`))).toEqual([])
  })

  it('fp-007: a provider-shaped key that is plainly a stand-in, in a test, docs or env-template file, is LOW and does NOT block', () => {
    for (const path of ['tests/pay.ts', 'README.md', 'examples/pay.ts', '.env.example']) {
      const f = run(file(path, `STRIPE_KEY=sk${''}_live_abcdefghijklmnopqrstuvwx`))
      expect(f, path).toHaveLength(1)
      expect(f[0].confidence, path).toBe('LOW')
      expect(f[0].blocking, path).toBe(false)
    }
  })

  it('guard (F2): the same stand-in-looking key in ordinary source is shown at LOW and no longer blocks (a look-alike never stops a push)', () => {
    const f = run(file('src/pay.ts', `const k = "sk${''}_live_abcdefghijklmnopqrstuvwx"`))
    expect(f).toHaveLength(1)
    expect(f[0].confidence).toBe('LOW')
    expect(f[0].blocking).toBe(false)
  })

  it('fp-008: --include-tests style call keeps the test-path match (the skip is only the default)', () => {
    const r = checkSecretsWithStats([file('tests/helpers/auth.ts', `export const token = "${RANDOM_JWT}"`)], POLICY, { includeTests: true })
    expect(r.findings.filter((x) => x.id === 'hardcoded_secret')).toHaveLength(1)
  })

  it('skips are counted per path role, never silent', () => {
    const r = checkSecretsWithStats(
      [file('tests/a.ts', `const token = "${RANDOM_JWT}"`), file('docs/a.md', `token: ${RANDOM_JWT}`), file('examples/a.ts', `const token = "${RANDOM_JWT}"`)],
      POLICY,
    )
    expect(r.skippedByPathRole).toEqual({ test: 1, example: 1, docs: 1 })
  })
})

describe('secrets precision: real leaks that must still fire', () => {
  it('tp-001: a random provider key in source is high confidence and blocking', () => {
    const f = run(file('src/server.ts', `const id = "${TEST_ONLY_FAKE_AKIA_KEY}"`))
    expect(f).toHaveLength(1)
    expect(f[0].severity).toBe('high')
    expect(f[0].blocking).toBe(true)
    expect(f[0].confidence).toBe('HIGH')
  })

  it('tp-002: a random AWS key id fires', () => {
    expect(run(file('src/aws.ts', `const id = "${TEST_ONLY_FAKE_AKIA_KEY}"`))).toHaveLength(1)
  })

  it('tp-003: a random provider key in a TEST path still fires and stops (owner decision d3: a folder never hides a real-format key)', () => {
    const f = run(file('tests/live.test.ts', `const k = "${TEST_ONLY_FAKE_AKIA_KEY}"`))
    expect(f).toHaveLength(1)
    expect(f[0].blocking).toBe(true)
    // the same key outside a test path stops too
    expect(run(file('src/live.ts', `const k = "${TEST_ONLY_FAKE_AKIA_KEY}"`))[0].blocking).toBe(true)
  })

  it('tp-004: a random AWS key in README.md still fires', () => {
    expect(run(file('README.md', `export AWS_ACCESS_KEY_ID=${TEST_ONLY_FAKE_AKIA_KEY}`))).toHaveLength(1)
  })

  it('tp-005: a real-looking remote database URL in .env.example still fires (env templates are never skipped)', () => {
    const f = run(file('.env.example', `DATABASE_URL=postgres://app:Xk93mQ7vLp2ZrT8w@db.prod-cluster.internal:5432/app`))
    expect(f.length).toBeGreaterThan(0)
  })

  it('tp-006: a random JWT secret in source fires', () => {
    expect(run(file('src/auth.ts', `const jwtSecret = "${RANDOM_JWT}"`)).some((x) => x.title === 'JWT Secret')).toBe(true)
  })

  it('tp-007: a random-looking token after a secret name fires; a remote DB URL with a strong password fires even in tests/', () => {
    expect(run(file('src/cfg.ts', `const apiKey = "${RANDOM_JWT}"`)).some((x) => x.title === 'High-Entropy Secret String')).toBe(true)
    expect(run(file('tests/db.ts', `const url = "postgres://app:Xk93mQ7vLp2ZrT8w@db.prod-cluster.internal/app"`)).length).toBeGreaterThan(0)
  })

  it('tp-008: a local DB URL with a STRONG password is not treated as a dev default', () => {
    expect(run(file('src/db.ts', `const url = "postgres://app:Xk93mQ7vLp2ZrT8w@localhost:5432/app"`)).length).toBeGreaterThan(0)
  })

  it('tp-009: a human-chosen long secret that merely ends in digits is still reported', () => {
    expect(run(file('src/auth.ts', `const jwtSecret = "super-long-random-jwt-signing-secret-value-1234567890"`)).length).toBeGreaterThan(0)
  })

  // WP-02 hole (tb-0042): the generic rule needed a digit AND a letter, so a random all-letter key was missed.
  it('tp-010: a random key made only of letters (mixed case) after a secret name is reported', () => {
    const KEY = 'XkQmLpZrTwNcYbHsJdFgAeVuPoIqRnMt'
    expect(run(file('src/cfg.ts', `const apiKey = "${KEY}"`)).some((x) => x.title === 'High-Entropy Secret String')).toBe(true)
    expect(run(file('config/prod.ts', `export const API_TOKEN = '${KEY}'`)).some((x) => x.title === 'High-Entropy Secret String')).toBe(true)
  })

  it('fp-015: the same skipped line read twice (raw + invisible-stripped reading of one file) is counted once', () => {
    const body = `const token = "${RANDOM_JWT}"`
    const once = checkSecretsWithStats([file('tests/h.ts', body)], POLICY).skippedByPathRole
    const twice = checkSecretsWithStats([file('tests/h.ts', body), file('tests/h.ts', body)], POLICY).skippedByPathRole
    expect(once.test).toBe(1)
    expect(twice.test).toBe(1)
  })

  it('fp-014: an all-letter value that is words run together is still not a secret', () => {
    for (const v of ['ThisIsAVeryLongSentenceRunTogetherNow', 'correcthorsebatterystaplecorrecthorse', 'ProductionDatabaseAccessTokenForTheApp']) {
      expect(run(file('src/cfg.ts', `const apiKey = "${v}"`)).some((x) => x.title === 'High-Entropy Secret String'), v).toBe(false)
    }
  })
})
