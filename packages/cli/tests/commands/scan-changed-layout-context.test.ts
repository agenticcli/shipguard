/**
 * `--changed` and the gating layout: a changed app/admin/page.tsx whose gate lives in an UNCHANGED layout.tsx must not be
 * reported as an unprotected admin page. The full scan and the --changed scan agree.
 */
import { execSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { cleanupTrees, mkTree, scanJson } from '../helpers/cli-fixture.js'

vi.setConfig({ testTimeout: 60_000 })
afterAll(cleanupTrees)

const GATING_LAYOUT = `import { auth } from '@/auth'
import { redirect } from 'next/navigation'
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const session = await auth()
  if (!session) redirect('/login')
  return <section>{children}</section>
}
`
const OPEN_LAYOUT = `export default function AdminLayout({ children }: { children: React.ReactNode }) { return <section>{children}</section> }\n`
const PAGE = 'export default function AdminPage() { return <h1>Admin</h1> }\n'

/** A committed repo; then the page is edited so it is the only changed file. */
function repoWithChangedPage(layout: string): string {
  const dir = mkTree({ 'package.json': '{"name":"a"}', 'app/admin/layout.tsx': layout, 'app/admin/page.tsx': PAGE, 'app/page.tsx': 'export default function H() { return null }\n' }, { git: true })
  execSync('git add -A && git commit -q -m base', { cwd: dir })
  writeFileSync(join(dir, 'app/admin/page.tsx'), PAGE + '// edited\n')
  return dir
}

const adminIds = (json: { findings?: Array<{ id: string; file: string }> } | undefined): string[] =>
  (json?.findings ?? []).filter((f) => f.id === 'public_admin_route').map((f) => f.file)

describe('--changed with an unchanged gating layout', () => {
  it('the changed page is not reported, and the full scan agrees', async () => {
    const dir = repoWithChangedPage(GATING_LAYOUT)
    const full = await scanJson(dir)
    const changed = await scanJson(dir, ['--changed'])
    expect(changed.json!.coverage.mode).toBe('changed')
    expect(changed.json!.filesScanned).toBe(1)
    expect(adminIds(full.json)).toEqual([])
    expect(adminIds(changed.json)).toEqual([])
  })

  it('a layout that does not gate still gives the finding on the changed page, in both modes', async () => {
    const dir = repoWithChangedPage(OPEN_LAYOUT)
    const full = await scanJson(dir)
    const changed = await scanJson(dir, ['--changed'])
    expect(adminIds(full.json)).toEqual(['app/admin/page.tsx'])
    expect(adminIds(changed.json)).toEqual(['app/admin/page.tsx'])
  })

  it('the unchanged layout is context only: not counted as scanned and never a finding of its own', async () => {
    const dir = repoWithChangedPage(GATING_LAYOUT)
    const changed = await scanJson(dir, ['--changed'])
    expect(changed.json!.coverage.scanned).toBe(1)
    expect((changed.json!.findings as Array<{ file: string }>).some((f) => f.file === 'app/admin/layout.tsx')).toBe(false)
  })
})
