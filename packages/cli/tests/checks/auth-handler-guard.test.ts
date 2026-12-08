import { describe, it, expect } from 'vitest'
import { authCheck } from '../../src/checks/auth.js'
import type { FileInfo, Policy } from '@agenticcli/shared'

const file = (relativePath: string, content: string): FileInfo => ({ path: `/p/${relativePath}`, relativePath, content })
const policy: Policy = {
  version: 1,
  project: { name: 't', framework: 'next', risk_profile: 'standard' },
  scan: { changed_files_only: false, generate_report: false },
  block: ['public_admin_route'],
  warn: [],
  ignore: { paths: [] },
  report: { output: '.shipguard/reports/latest.md', format: 'markdown' },
}
const adminFindings = (f: FileInfo) => authCheck.run([f], policy).filter((x) => x.id === 'public_admin_route')

describe('public_admin_route: an admin or role check inside a handler counts as a guard', () => {
  it('a server action that calls requireAdmin() (passed to the form, not called by the component): no finding', () => {
    const page = file('app/admin/page.tsx', `
async function removeUser(formData: FormData) {
  'use server'
  await requireAdmin()
  await db.user.delete({ where: { id: String(formData.get('id')) } })
}
export default function AdminPage() { return <form action={removeUser}><button>Remove</button></form> }
`)
    expect(adminFindings(page)).toEqual([])
  })

  it('a role check helper (requireRole, assertAdmin) inside an exported handler: no finding', () => {
    for (const call of ["await requireRole('admin')", 'assertAdmin(session)', 'await verifyAdminToken(req)']) {
      const page = file('app/dashboard/page.tsx', `
export async function POST(req: Request) { ${call}; return new Response('ok') }
export default function Page() { return <div /> }
`)
      expect(adminFindings(page), call).toEqual([])
    }
  })

  it('an unguarded admin page is still reported', () => {
    const page = file('app/admin/page.tsx', 'export default function AdminPage() { return <div>Admin</div> }')
    expect(adminFindings(page)).toHaveLength(1)
  })

  it('a check that only appears in a comment or a string does not count', () => {
    const page = file('app/admin/page.tsx', `
// TODO: await requireAdmin()
/* assertAdmin(session) */
const note = "requireRole('admin') is not called here"
export default function AdminPage() { return <div>{note}</div> }
`)
    expect(adminFindings(page)).toHaveLength(1)
  })

  it('a function that only has a look-alike name (isAdminLabel) does not count', () => {
    const page = file('app/admin/page.tsx', `
function isAdminLabel(x: string) { return x }
export default function AdminPage() { return <div>{isAdminLabel('a')}</div> }
`)
    expect(adminFindings(page)).toHaveLength(1)
  })
})
