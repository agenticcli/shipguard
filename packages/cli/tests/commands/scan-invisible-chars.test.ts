/**
 * Zero-width evasion, end to end on the built CLI: a secret or a dangerous call with invisible characters
 * inserted must be found exactly like the plain one, across several different rules (legacy secret check,
 * bundled corpus rules), and legitimate text with such characters must not add findings.
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import { fakeRealFormatKey } from '../helpers/fake-keys.js'
import { cleanupTrees, mkTree, scanJson, type FileMap } from '../helpers/cli-fixture.js'

vi.setConfig({ testTimeout: 120_000 })
afterAll(cleanupTrees)

/** Generous spawn timeout: a busy shared machine must not turn a timed-out scan into a false verdict. */
const SLOW = { timeoutMs: 120_000 }
const INVISIBLES: Record<string, string> = {
  ZWSP: '\u200B', ZWNJ: '\u200C', ZWJ: '\u200D', 'word joiner': '\u2060', 'soft hyphen': '\u00AD', BOM: '\uFEFF', 'tag char': '\u{E0041}',
}
/** Put `ch` between every 3 characters of each line (newlines untouched, so line numbers hold). */
const split = (s: string, ch: string): string =>
  s.split('\n').map((l) => l.replace(/(.{3})/g, `$1${ch}`)).join('\n')

const SAMPLES: FileMap = {
  'aws.env': 'AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE\n',
  'db.env': 'DATABASE_URL=postgres://admin:S3cretPassw0rd@db.internal:5432/app\n',
  'config.js': 'const JWT_SECRET = "b7e2c9d4a1f08356"\n',
  'token.env': `GITHUB_TOKEN=${fakeRealFormatKey('github')}\n`,
  'key.pem': '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA1234567890abcdef\n-----END RSA PRIVATE KEY-----\n',
}

type F = { id: string; file: string; line?: number }
const hits = (json: { findings?: F[] } | undefined, file: string): string[] =>
  (json?.findings ?? []).filter((f) => f.file === file).map((f) => `${f.id}@${f.line}`).sort()

let plain: Awaited<ReturnType<typeof scanJson>>['json']

describe('invisible characters inside a secret or dangerous call do not hide it', () => {
  it('plain samples are found (baseline: every sample file has at least one finding)', async () => {
    const { json } = await scanJson(mkTree(SAMPLES), ['--strict'], SLOW)
    for (const n of Object.keys(SAMPLES)) expect(hits(json, n), n).not.toEqual([])
  })

  for (const [name, ch] of Object.entries(INVISIBLES)) {
    it(`${name} inside the string: same rule ids on the same lines as the plain file`, async () => {
      plain ??= (await scanJson(mkTree(SAMPLES), ['--strict'], SLOW)).json
      const evaded: FileMap = Object.fromEntries(Object.entries(SAMPLES).map(([n, c]) => [n, split(c as string, ch)]))
      const got = (await scanJson(mkTree(evaded), ['--strict'], SLOW)).json
      const missed = Object.keys(SAMPLES).filter((n) => JSON.stringify(hits(got, n)) !== JSON.stringify(hits(plain, n)))
      expect(missed, `${name}: files whose findings changed`).toEqual([])
    })
  }

  it('also on the --changed path', async () => {
    const evaded: FileMap = Object.fromEntries(Object.entries(SAMPLES).map(([n, c]) => [n, split(c as string, '\u200B')]))
    const { json } = await scanJson(mkTree(evaded, { git: true }), ['--strict', '--changed'], SLOW)
    const missed = Object.keys(SAMPLES).filter((n) => hits(json, n).length === 0)
    expect(missed, 'files with no finding').toEqual([])
  })
})

describe('no double report', () => {
  it('a plain key plus an invisible character elsewhere in the file is reported once', async () => {
    const a = (await scanJson(mkTree({ 'a.env': 'AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE\n' }), ['--strict'], SLOW)).json
    const b = (await scanJson(mkTree({ 'a.env': 'AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE\n# note\u200B here\n' }), ['--strict'], SLOW)).json
    expect(hits(b, 'a.env')).toEqual(hits(a, 'a.env'))
    expect(hits(a, 'a.env')).not.toEqual([])
  })
})

describe('false-alarm guard: legitimate invisible characters add no findings', () => {
  const LEGIT: FileMap = {
    'README.md': '\uFEFF# Team \u{1F468}\u200D\u{1F469}\u200D\u{1F467} family \u2764\uFE0F\n\nPersian: \u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645 \u0646\u0645\u06CC\u200C\u062F\u0627\u0646\u0645\nA soft\u00ADhyphen and a zero\u200Bwidth space in prose.\n',
    'notes.txt': 'The word "secret" and "key" and "token" appear here, with a\u200Bzero-width space.\nTotal: 1\u200B000 items\n',
  }
  it('a file with legitimate invisible characters has the same findings as with them removed', async () => {
    const withChars = (await scanJson(mkTree(LEGIT), ['--strict'], SLOW)).json
    const without: FileMap = Object.fromEntries(Object.entries(LEGIT).map(([n, c]) => [n, (c as string).replace(/[\u200B-\u200D\u00AD\uFE0F\uFEFF]/g, '')]))
    const clean = (await scanJson(mkTree(without), ['--strict'], SLOW)).json
    expect(withChars?.findings ?? []).toEqual([])
    expect(clean?.findings ?? []).toEqual([])
  })
})
