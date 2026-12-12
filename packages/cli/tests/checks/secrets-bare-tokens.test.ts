/**
 * A bare npm, DigitalOcean, Shopify or PyPI token is found in code, in a comment line, in a committed .npmrc and in JSON.
 * Tokens are built at run time from random characters, so no token-shaped text is stored in this file.
 */
import { createHash } from 'node:crypto'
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

// A fixed pseudo-random stream (sha256 of a counter), so the test is repeatable and the values look random, not patterned:
// a weak generator gives runs of one character, which the human-chosen check rightly treats as a stand-in.
let counter = 0
const rnd = (alphabet: string, n: number): string => {
  let out = ''
  while (out.length < n) {
    const bytes = createHash('sha256').update(`bare-token-test-${counter++}`).digest()
    for (const b of bytes) if (out.length < n) out += alphabet[b % alphabet.length]
  }
  return out
}
const ALNUM = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
const HEX = '0123456789abcdef'
const TOKENS: Record<string, string> = {
  'npm Access Token': ['npm', '_'].join('') + rnd(ALNUM, 36),
  'DigitalOcean Personal Access Token': ['dop', '_v1_'].join('') + rnd(HEX, 64),
  'Shopify Admin API Token': ['shp', 'at_'].join('') + rnd(HEX, 32),
  'PyPI API Token': ['py', 'pi-'].join('') + rnd(ALNUM + '_-', 70),
}
const file = (relativePath: string, content: string): FileInfo => ({ path: `/p/${relativePath}`, relativePath, content })
const titles = (f: FileInfo) => secretsCheck.run([f], POLICY).map((x) => x.title)

describe.each(Object.entries(TOKENS))('%s', (title, token) => {
  it('is found in a code line, a comment line, a committed .npmrc and JSON, and stops', () => {
    for (const f of [
      file('src/a.ts', `const t = "${token}"\n`),
      file('src/b.js', `// old token: ${token}\n`),
      file('tools/c.py', `# ${token}\n`),
      file('.npmrc', `//registry.example.org/:_authToken=${token}\n`),
      file('config.json', `{"token":"${token}"}\n`),
    ]) {
      expect(titles(f), f.relativePath).toContain(title)
      expect(secretsCheck.run([f], POLICY).some((x) => x.title === title && x.blocking), f.relativePath).toBe(true)
    }
  })
  it('a look-alike made of repeated characters is not reported as a stop', () => {
    const prefix = /^(?:npm_|dop_v1_|shpat_|pypi-)/.exec(token)![0]
    const fake = prefix + 'x'.repeat(token.length - prefix.length)
    const f = file('src/a.ts', `const t = "${fake}"\n`)
    expect(secretsCheck.run([f], POLICY).some((x) => x.title === title && x.blocking)).toBe(false)
  })
  it('a value typed by a person (an alphabet walk or a run of one digit) is listed, not a stop', () => {
    const prefix = /^(?:npm_|dop_v1_|shpat_|pypi-)/.exec(token)![0]
    const n = token.length - prefix.length
    for (const body of ['ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdefghijklmnopqrstuvwxyz'.slice(0, n).padEnd(n, 'a'), '0123456789abcdef'.repeat(5).slice(0, n), '0'.repeat(n)]) {
      const f = file('src/a.ts', `const t = "${prefix + body}"\n`)
      expect(secretsCheck.run([f], POLICY).some((x) => x.title === title && x.blocking), body).toBe(false)
    }
  })
})

describe('PyPI API Token length', () => {
  // Real tokens run to well over 150 characters; a short body and long bodies are all found and stop. The body has no
  // dash, so no word boundary lets a shorter prefix of it match: the whole token has to be matched.
  it.each([70, 170, 220])('a token with a %i character body is found and stops', (n) => {
    const token = ['py', 'pi-'].join('') + rnd(ALNUM + '_', n)
    for (const f of [file('src/a.ts', `const t = "${token}"\n`), file('tools/c.py', `# ${token}\n`)]) {
      expect(secretsCheck.run([f], POLICY).some((x) => x.title === 'PyPI API Token' && x.blocking), f.relativePath).toBe(true)
    }
  })
})
