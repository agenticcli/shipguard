/**
 * Precision (Dec 2026): the scan-level filters. Findings come from the REAL bundled rules (runProRules), then the
 * filters run exactly as scan() runs them. fp-* fired on 0.13.x and must not now; tp-* must keep firing.
 */
import { describe, expect, it } from 'vitest'
import type { FileInfo, Finding, Policy } from '@agenticcli/shared'
import { loadBundledRules } from '../../src/core/bundled-rules.js'
import { runProRules } from '../../src/core/pro-scanner.js'
import { dropPathRoleFindings, dropSqlSafeInterpolation } from '../../src/core/precision-filters.js'
import { payments } from '../../src/checks/payments.js'

const file = (relativePath: string, content: string): FileInfo => ({ path: `/p/${relativePath}`, relativePath, content })
const POLICY = {
  version: 1,
  project: { name: 't', framework: 'next', risk_profile: 'standard' },
  scan: { changed_files_only: false, generate_report: false },
  block: ['payment_webhook_without_signature_check', 'public_admin_route', 'auth_route_without_guard'],
  report: {},
} as unknown as Policy

const SQL = 'generic.injection.sql-string-built'
const rawSql = (files: FileInfo[]): Finding[] => runProRules(loadBundledRules(), files, POLICY).filter((f) => f.id === SQL)
const sqlFindings = (...files: FileInfo[]): Finding[] => {
  const found = rawSql(files)
  dropSqlSafeInterpolation(found, files)
  return found
}

describe('sql-string-built: only provably safe joined-in parts are dropped', () => {
  it('fp-001: placeholder list and column list sent with a bound values array', () => {
    const f = file('src/repo.ts', [
      'export async function insertRow(db, table, cols, values) {',
      '  const placeholders = cols.map((_, i) => `$${i + 1}`).join(", ")',
      '  return db.query(`INSERT INTO items (${cols.join(", ")}) VALUES (${placeholders})`, values)',
      '}',
    ].join('\n'))
    expect(rawSql([f]).length).toBeGreaterThan(0) // fails before: the raw rule fires
    expect(sqlFindings(f)).toEqual([])
  })

  it('fp-002: a numbered placeholder built by concatenation (only "+ 1" is recognised)', () => {
    const g = file('src/repo2.ts', 'const q = "UPDATE items SET name = $" + (i + 1)\nawait db.query(q, vals)')
    expect(rawSql([g]).length).toBeGreaterThan(0)
    expect(sqlFindings(g)).toEqual([])
    const h = file('src/repo3.ts', 'const q = "UPDATE items SET name = $" + (i + 2)\nawait db.query(q, vals)')
    expect(sqlFindings(h).length).toBeGreaterThan(0) // not a counter we know: keep
  })

  it('fp-003: a number joined onto a statement', () => {
    const f = file('src/a.ts', 'const q = "SELECT 1 FROM t WHERE x = " + 1')
    expect(rawSql([f]).length).toBeGreaterThan(0)
    expect(sqlFindings(f)).toEqual([])
  })

  it('tp-001: a user value concatenated into a WHERE', () => {
    const f = file('src/a.ts', `db.query("SELECT * FROM u WHERE name = '" + req.query.name + "'")`)
    expect(sqlFindings(f).length).toBe(1)
  })

  it('tp-002: a request parameter in a template literal', () => {
    expect(sqlFindings(file('src/a.ts', 'db.query(`DELETE FROM t WHERE id = ${req.params.id}`)')).length).toBe(1)
  })

  it('tp-003: sql += with a variable', () => {
    expect(sqlFindings(file('src/a.ts', `let sql = "SELECT * FROM t WHERE 1=1"\nsql += " AND city = '" + city + "'"`)).length).toBeGreaterThan(0)
  })

  it('tp-004: ORDER BY with a variable stays flagged even beside safe placeholders', () => {
    const f = file('src/a.ts', 'db.query(`SELECT * FROM t WHERE a = $${i + 1} ORDER BY ${sort}`, vals)')
    expect(sqlFindings(f).length).toBe(1)
  })

  it('tp-005: a table name interpolation stays flagged', () => {
    expect(sqlFindings(file('src/a.ts', 'db.query(`SELECT * FROM ${tableName} WHERE id = $1`, [id])')).length).toBe(1)
  })

  it('tp-006: a column list WITHOUT a bound values array stays flagged', () => {
    expect(sqlFindings(file('src/a.ts', 'db.query(`SELECT * FROM t WHERE id IN (${cols.join(", ")})`)')).length).toBe(1)
  })

  it('tp-007: a where clause string interpolated next to a safe placeholder list stays flagged', () => {
    const f = file('src/a.ts', 'db.query(`SELECT * FROM t WHERE ${where} AND id IN (${placeholders})`, params)')
    expect(sqlFindings(f).length).toBe(1)
  })
})

describe('path roles: payments, auth, injection and config findings skip test, example and docs files', () => {
  const unverifiedWebhook = `export async function POST(req: Request) {
  const event = await req.json()
  if (event.type === 'invoice.paid') await markPaid(event)
  return Response.json({})
}`

  it('fp-005: a fake webhook in a test file and an example folder is skipped and counted', () => {
    const files = [
      file('tests/api/webhook.test.ts', unverifiedWebhook),
      file('examples/stripe/api/webhooks/handler.ts', unverifiedWebhook),
    ]
    const found = payments.run(files, POLICY)
    expect(found.filter((f) => f.id === 'payment_webhook_without_signature_check')).toHaveLength(2) // fails before
    const skipped = dropPathRoleFindings(found, false)
    expect(found.filter((f) => f.id === 'payment_webhook_without_signature_check')).toEqual([])
    expect(skipped.test).toBeGreaterThan(0)
    expect(skipped.example).toBeGreaterThan(0)
  })

  it('fp-006: child_process in test code is skipped; the same code in src/ is kept', () => {
    const files = [
      file('src/a.test.ts', "import { exec } from 'child_process'\nexec(`ls ${dir}`)"),
      file('src/run.ts', "import { exec } from 'child_process'\nexec(`ls ${req.query.dir}`)"),
    ]
    const found = runProRules(loadBundledRules(), files, POLICY).filter((f) => f.category === 'injection' || f.category === 'config')
    const inTest = found.filter((f) => f.file === 'src/a.test.ts').length
    const inSrc = found.filter((f) => f.file === 'src/run.ts').length
    expect(inSrc).toBeGreaterThan(0)
    dropPathRoleFindings(found, false)
    expect(found.filter((f) => f.file === 'src/a.test.ts')).toEqual([])
    expect(found.filter((f) => f.file === 'src/run.ts').length).toBe(inSrc)
    expect(inTest).toBeGreaterThanOrEqual(0)
  })

  it('tp-007: routing folders named test/docs/examples are real routes and are NOT skipped', () => {
    for (const path of ['app/api/test/webhooks/route.ts', 'app/docs/api/webhooks/route.ts', 'app/(app)/examples/api/webhooks/route.ts']) {
      const found = payments.run([file(path, unverifiedWebhook)], POLICY)
      dropPathRoleFindings(found, false)
      expect(found.some((f) => f.id === 'payment_webhook_without_signature_check'), path).toBe(true)
    }
  })

  it('tp-008: --include-tests keeps everything', () => {
    const found = payments.run([file('tests/api/webhook.test.ts', unverifiedWebhook)], POLICY)
    const before = found.length
    expect(before).toBeGreaterThan(0)
    const skipped = dropPathRoleFindings(found, true)
    expect(found.length).toBe(before)
    expect(skipped).toEqual({ test: 0, example: 0, docs: 0 })
  })

  it('tp-009: a secret key name in client code (exposed_env) is judged by content, never hidden by a folder name', () => {
    const found: Finding[] = [{
      id: 'exposed_env', title: 't', severity: 'critical', category: 'payments', file: 'docs/leak.md',
      confidence: 'MEDIUM', explanation: '', recommendation: '', blocking: true,
    } as Finding]
    dropPathRoleFindings(found, false)
    expect(found).toHaveLength(1)
  })
})
