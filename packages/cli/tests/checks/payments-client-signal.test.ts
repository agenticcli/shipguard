/**
 * The "secret key in a client file" payments rule needs a client signal. A file under app/ is a server component
 * unless it starts with a 'use client' directive, so a demo page that only names STRIPE_SECRET_KEY in text is not a
 * leak. pages/ and components/ stay client by path, and a 'use client' file that reads the key still stops.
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

describe('payments: secret key in a client file needs a client signal', () => {
  it('a demo page under app/ without a directive names the key in text and is not a finding', () => {
    expect(exposed(file('app/designsystem/page.tsx', DEMO_BODY))).toEqual([])
  })

  it('an app/ file that is a server component and reads the key is not client code', () => {
    expect(exposed(file('app/checkout/page.tsx', READ))).toEqual([])
  })

  it("a 'use client' file under app/ that reads the key still stops (single or double quotes, after comments)", () => {
    for (const head of ["'use client'\n", '"use client";\n', "// top comment\n/* block\n comment */\n'use client'\n"]) {
      const f = exposed(file('app/checkout/page.tsx', head + READ))
      expect(f).toHaveLength(1)
      expect(f[0].blocking).toBe(true)
    }
  })

  it('a directive that is not first (after code) does not count', () => {
    expect(exposed(file('app/checkout/page.tsx', `import x from 'x'\n'use client'\n${READ}`))).toEqual([])
  })

  it('components/ and pages/ files that read the key still stop, with no directive', () => {
    expect(exposed(file('components/Pay.tsx', READ))).toHaveLength(1)
    expect(exposed(file('pages/pay.tsx', READ))).toHaveLength(1)
  })

  it('a server route under app/api/ is still not client code', () => {
    expect(exposed(file('app/api/pay/route.ts', `'use client'\n${READ}`))).toEqual([])
  })

  it("the same rule for the Razorpay secret: a 'use client' file stops, a server page does not", () => {
    const read = 'const s = process.env.RAZORPAY_KEY_SECRET!\n'
    expect(exposed(file('app/pay/page.tsx', read))).toEqual([])
    expect(exposed(file('app/pay/page.tsx', `'use client'\n${read}`))).toHaveLength(1)
  })
})
