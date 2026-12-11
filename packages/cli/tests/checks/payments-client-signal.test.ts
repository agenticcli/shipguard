/**
 * The "secret key in a client file" payments rule needs a client signal. A file under app/ is a server component
 * unless it starts with a 'use client' directive, so a demo page that only names STRIPE_SECRET_KEY in text is listed
 * at LOW and does not stop a push. A clear leak still stops without the directive: the secret passed as a JSX prop,
 * any NEXT_PUBLIC_*SECRET* name, or the secret inside dangerouslySetInnerHTML or JSON.stringify.
 * pages/ and components/ stay client by path, and a 'use client' file that reads the key still stops.
 * Fail-before: on 0.15.0 the bare name in any app/ file stopped the push.
 */
import { describe, expect, it } from 'vitest'
import type { FileInfo, Policy } from '@agenticcli/shared'
import { payments } from '../../src/checks/payments.js'

const file = (relativePath: string, content: string): FileInfo => ({ path: `/p/${relativePath}`, relativePath, content })
const POLICY = {
  version: 1,
  project: { name: 't', framework: 'next', risk_profile: 'standard' },
  scan: { changed_files_only: false, generate_report: false },
  block: ['exposed_env'],
  report: {},
} as unknown as Policy
const exposed = (f: FileInfo) => payments.run([f], POLICY).filter((x) => x.id === 'exposed_env')

const DEMO_BODY = `export default function Gallery() {
  return <pre>{'STRIPE_SECRET_KEY=... RAZORPAY_KEY_SECRET=... (never put these in a client file)'}</pre>
}
`
const READ = 'const s = process.env.STRIPE_SECRET_KEY!\n'

const listedLow = (f: FileInfo) => {
  const r = exposed(f)
  expect(r.length).toBeGreaterThan(0) // listed, never dropped
  expect(r.every((x) => x.blocking === false && x.confidence === 'LOW')).toBe(true)
}
const stopsPush = (f: FileInfo) => exposed(f).some((x) => x.blocking === true)

describe('payments: secret key in a client file needs a client signal', () => {
  it('a demo page under app/ without a directive names the key in text: listed at LOW, does not stop', () => {
    listedLow(file('app/designsystem/page.tsx', DEMO_BODY))
  })

  it('an app/ server component that only reads the key on the server is listed at LOW, does not stop', () => {
    listedLow(file('app/checkout/page.tsx', READ))
  })

  it("a 'use client' file under app/ that reads the key still stops (single or double quotes, after comments)", () => {
    for (const head of ["'use client'\n", '"use client";\n', "// top comment\n/* block\n comment */\n'use client'\n"]) {
      const f = exposed(file('app/checkout/page.tsx', head + READ))
      expect(f).toHaveLength(1)
      expect(f[0].blocking).toBe(true)
    }
  })

  it('a directive that is not first (after code) does not count: listed at LOW', () => {
    listedLow(file('app/checkout/page.tsx', `import x from 'x'\n'use client'\n${READ}`))
  })

  it('components/ and pages/ files that read the key still stop, with no directive', () => {
    expect(stopsPush(file('components/Pay.tsx', READ))).toBe(true)
    expect(stopsPush(file('pages/pay.tsx', READ))).toBe(true)
  })

  it('a server route under app/api/ is still not client code', () => {
    expect(exposed(file('app/api/pay/route.ts', `'use client'\n${READ}`))).toEqual([])
  })

  it("the same rule for the Razorpay secret: a 'use client' file stops, a server page is listed at LOW", () => {
    const read = 'const s = process.env.RAZORPAY_KEY_SECRET!\n'
    listedLow(file('app/pay/page.tsx', read))
    expect(stopsPush(file('app/pay/page.tsx', `'use client'\n${read}`))).toBe(true)
  })
})

describe('payments: a clear leak in an app/ file without the directive still stops', () => {
  it('the secret passed as a JSX prop to a component', () => {
    expect(stopsPush(file('app/x/page.tsx', 'export default function P() {\n  return <Pay k={process.env.STRIPE_SECRET_KEY} />\n}\n'))).toBe(true)
    expect(stopsPush(file('app/x/page.tsx', 'export default function P() {\n  return <Pay\n    k={\n      process.env.STRIPE_SECRET_KEY\n    }\n  />\n}\n'))).toBe(true)
  })

  it('a NEXT_PUBLIC_ variable with SECRET in its name', () => {
    expect(stopsPush(file('app/x/page.tsx', 'const k = process.env.NEXT_PUBLIC_STRIPE_SECRET_KEY\n'))).toBe(true)
  })

  it('the secret inside dangerouslySetInnerHTML or JSON.stringify', () => {
    expect(stopsPush(file('app/x/page.tsx', '<script dangerouslySetInnerHTML={{ __html: `window.k=${process.env.STRIPE_SECRET_KEY}` }} />\n'))).toBe(true)
    expect(stopsPush(file('app/x/page.tsx', 'const j = JSON.stringify({ k: process.env.STRIPE_SECRET_KEY })\n'))).toBe(true)
  })

  it('a server page that reads the key for Stripe and serialises other data is not a leak', () => {
    const f = file('app/x/page.tsx', 'const s = new Stripe(process.env.STRIPE_SECRET_KEY!)\nconst out = JSON.stringify(await s.prices.list())\nconst o = { a: 1 }\n')
    listedLow(f)
  })

  it('a plain assignment of an object holding the key (not a JSX prop) is not a leak', () => {
    listedLow(file('app/x/page.tsx', 'const cfg = {k: process.env.STRIPE_SECRET_KEY}\nconst c2 = { k: process.env.STRIPE_SECRET_KEY }\n'))
  })
})
