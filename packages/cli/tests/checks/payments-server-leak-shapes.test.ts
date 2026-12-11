/**
 * Rarer shapes of a secret key written into a server component (an app/ file without 'use client') still stop the push,
 * and the text scans that find them stay bounded on hostile files.
 * Fail-before: each shape below was only listed at LOW, and a 500 KB file made of `a{` or of one repeated read took
 * more than a second per file.
 */
import { describe, expect, it } from 'vitest'
import type { FileInfo, Policy } from '@agenticcli/shared'
import { payments } from '../../src/checks/payments.js'

const page = (body: string): FileInfo => ({ path: '/p/app/x/page.tsx', relativePath: 'app/x/page.tsx', content: body })
const POLICY = {
  version: 1,
  project: { name: 't', framework: 'next', risk_profile: 'standard' },
  scan: { changed_files_only: false, generate_report: false },
  block: ['exposed_env'],
  report: {},
} as unknown as Policy
const exposed = (f: FileInfo) => payments.run([f], POLICY).filter((x) => x.id === 'exposed_env')
const stopsPush = (f: FileInfo) => exposed(f).some((x) => x.blocking === true)
const listedLow = (f: FileInfo) => {
  const r = exposed(f)
  expect(r.length).toBeGreaterThan(0)
  expect(r.every((x) => x.blocking === false && x.confidence === 'LOW')).toBe(true)
}
const ENV = 'process.env.STRIPE_SECRET_KEY'

describe('payments: rarer ways a secret reaches the page still stop', () => {
  it('a child that shows the read with a fallback', () => {
    expect(stopsPush(page(`export default () => <pre>{${ENV} ?? 'unset'}</pre>\n`))).toBe(true)
  })

  it('a template literal child that holds an alias', () => {
    expect(stopsPush(page(`const key = ${ENV}\nexport default () => <pre>{\`key: \${key}\`}</pre>\n`))).toBe(true)
  })

  it('a second hop alias', () => {
    expect(stopsPush(page(`const a = ${ENV}\nconst b = a\nexport default () => <Form k={b} />\n`))).toBe(true)
  })

  it('a declaration split across a line break', () => {
    expect(stopsPush(page(`const key =\n  ${ENV}\nexport default () => <Form k={key} />\n`))).toBe(true)
  })

  it('a destructure out of process.env, with and without a rename', () => {
    expect(stopsPush(page('const { STRIPE_SECRET_KEY: sk } = process.env\nexport default () => <Form k={sk} />\n'))).toBe(true)
    expect(stopsPush(page('const { STRIPE_SECRET_KEY } = process.env\nexport default () => <Form k={STRIPE_SECRET_KEY} />\n'))).toBe(true)
  })

  it('an inline props spread of an object that holds the read', () => {
    expect(stopsPush(page(`export default () => <Checkout {...{ k: ${ENV} }} />\n`))).toBe(true)
  })
})

describe('payments: the same shapes that only test or use the secret on the server stay at LOW', () => {
  it('the read is only the test of ?: or &&', () => {
    listedLow(page(`export default () => <div>{${ENV} ? <A /> : <B />}</div>\n`))
    listedLow(page(`const key = ${ENV}\nexport default () => <div>{key && <A />}</div>\n`))
  })

  it('a function body or an alias passed only to a Stripe client', () => {
    listedLow(page(`const key = ${ENV}\nexport default async function P(): Promise<void> {\n  const s = new Stripe(key)\n}\n`))
    listedLow(page('const { STRIPE_SECRET_KEY: sk } = process.env\nconst s = new Stripe(sk!)\n'))
    listedLow(page(`const a = ${ENV}\nconst b = a\nconst s = new Stripe(b)\n`))
  })
})

describe('payments: hostile files are scanned in bounded time', () => {
  const SIZE = 500 * 1024
  const timed = (body: string): number => {
    const t0 = Date.now()
    payments.run([page(`${body}\nconst s = ${ENV}\n`)], POLICY)
    return Date.now() - t0
  }
  it('a file of `a{` with no closing brace', () => {
    expect(timed('a{'.repeat(SIZE / 2))).toBeLessThan(500)
  })
  it('one line that reads the key hundreds of thousands of times', () => {
    expect(timed(`${ENV};`.repeat(SIZE / (ENV.length + 1)))).toBeLessThan(500)
  })
  it('one line of `{` characters and one `}` at the very end', () => {
    expect(timed('{'.repeat(SIZE) + '}')).toBeLessThan(500)
  })
})
