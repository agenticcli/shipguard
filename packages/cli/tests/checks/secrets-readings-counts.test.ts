/**
 * A file with an invisible character arrives as two readings (raw + stripped). Skip counts such as
 * `coverage.ignoredTestValues` must count the file once, not once per reading (tb-0042: "skip counts may double").
 */
import { describe, expect, it } from 'vitest'
import type { FileInfo, Policy } from '@agenticcli/shared'
import { checkSecretsWithStats } from '../../src/checks/secrets.js'
import { classifyFile } from '../../src/utils/classify.js'

const POLICY = {
  version: 1,
  project: { name: 't', framework: 'next', risk_profile: 'standard' },
  scan: { changed_files_only: false, generate_report: false },
  block: ['hardcoded_secret', 'exposed_env'],
  report: {},
} as unknown as Policy

/** A Stripe test-mode key: a documented test value, skipped and counted (not reported). */
const TEST_KEY_LINE = `export const k = "${['sk_', 'test_Zq8vKm3RtY7pLd2WxN5bHc4J'].join('')}"\n`

const readings = (relativePath: string, text: string): FileInfo[] => {
  const r = classifyFile(new Uint8Array(Buffer.from(text, 'utf8')))
  if (r.kind !== 'text') throw new Error(`expected text, got ${r.kind}`)
  return r.texts.map((t) => ({ path: `/p/${relativePath}`, relativePath, content: t.text }))
}

describe('skip counts with several readings of one file', () => {
  it('baseline: one reading counts the documented test value once', () => {
    const one = readings('src/a.env', TEST_KEY_LINE)
    expect(one).toHaveLength(1)
    expect(checkSecretsWithStats(one, POLICY).ignoredTestValues).toBe(1)
  })

  it('a file with an invisible character elsewhere is still counted once', () => {
    const two = readings('src/a.env', `${TEST_KEY_LINE}# note​ here\n`)
    expect(two).toHaveLength(2)
    expect(checkSecretsWithStats(two, POLICY).ignoredTestValues).toBe(1)
  })

  it('two different files each count once', () => {
    const files = [...readings('src/a.env', `${TEST_KEY_LINE}# note​\n`), ...readings('src/b.env', TEST_KEY_LINE)]
    expect(checkSecretsWithStats(files, POLICY).ignoredTestValues).toBe(2)
  })
})
