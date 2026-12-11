/**
 * A bare npm, DigitalOcean, Shopify or PyPI token is found in code, in a comment line, in a committed .npmrc and in JSON.
 * Tokens are built at run time from random characters, so no token-shaped text is stored in this file.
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

let seed = 7
const rnd = (alphabet: string, n: number): string => {
  let out = ''
  for (let i = 0; i < n; i++) { seed = (seed * 1103515245 + 12345) & 0x7fffffff; out += alphabet[(seed >> 8) % alphabet.length] }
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
})
