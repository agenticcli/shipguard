/**
 * Precision (Dec 2026): the scan-level filters. Findings come from the REAL bundled rules (runProRules), then the
 * filters run exactly as scan() runs them. fp-* fired on 0.13.x and must not now; tp-* must keep firing.
 */
import { describe, expect, it } from 'vitest'
import type { FileInfo, Finding, Policy } from '@agenticcli/shared'
import { loadBundledRules } from '../../src/core/bundled-rules.js'
import { runProRules } from '../../src/core/pro-scanner.js'
import { dropPathRoleFindings, dropSqlSafeInterpolation } from '../../src/core/precision-filters.js'
import { judgeCorpusKeyFindings } from '../../src/core/tidy-findings.js'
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

// Fake test keys below: assembled at runtime from parts, never valid (rules: tests/helpers/fake-keys.ts).
describe('path sense for every corpus category except secrets (X8 a)', () => {
  const finding = (category: Finding['category'], file: string, id = 'generic.test.rule'): Finding => ({
    id, title: 't', severity: 'high', category, file, line: 3, confidence: 'HIGH', explanation: '', recommendation: '', blocking: true,
  } as Finding)

  it('database, deployment, crypto and supply-chain findings in test, example and docs files are skipped and counted', () => {
    for (const category of ['database', 'deployment', 'crypto', 'supply-chain'] as const) {
      const found = [
        finding(category, 'tests/fixtures/a.sql'),
        finding(category, 'src/a.spec.ts'),
        finding(category, 'examples/app/Dockerfile'),
        finding(category, 'docs/guide.md'),
        finding(category, 'src/real.ts'),
      ]
      const skipped = dropPathRoleFindings(found, false)
      expect(found.map((f) => f.file), category).toEqual(['src/real.ts'])
      expect(skipped, category).toEqual({ test: 2, example: 1, docs: 1 })
    }
  })

  it('migrations stay in scope: a database finding in a migrations folder is kept', () => {
    const found = [
      finding('database', 'db/migrations/0001_drop_users.sql'),
      finding('database', 'supabase/migrations/20261208_alter.sql'),
      finding('database', 'prisma/migrations/1_x/migration.sql'),
    ]
    expect(dropPathRoleFindings(found, false)).toEqual({ test: 0, example: 0, docs: 0 })
    expect(found).toHaveLength(3)
  })

  it('a real crypto rule hit in a test file is skipped, the same line in src/ is kept', () => {
    const code = "const c = crypto.createCipheriv('aes-128-ecb', key, null)"
    const files = [file('tests/crypto.test.ts', code), file('src/crypto.ts', code)]
    const found = runProRules(loadBundledRules(), files, POLICY).filter((f) => f.category === 'crypto')
    expect(found.filter((f) => f.file === 'src/crypto.ts').length).toBeGreaterThan(0)
    expect(found.filter((f) => f.file === 'tests/crypto.test.ts').length).toBeGreaterThan(0) // fails before: only 4 categories skipped
    dropPathRoleFindings(found, false)
    expect(found.filter((f) => f.file === 'tests/crypto.test.ts')).toEqual([])
    expect(found.filter((f) => f.file === 'src/crypto.ts').length).toBeGreaterThan(0)
  })

  it('--include-tests still keeps them all', () => {
    const found = [finding('crypto', 'tests/a.test.ts')]
    expect(dropPathRoleFindings(found, true)).toEqual({ test: 0, example: 0, docs: 0 })
    expect(found).toHaveLength(1)
  })
})

describe('corpus key rules take the key check verdict (X8 b, c)', () => {
  // Same file text in a spec file and in src/: only the folder differs.
  const STAND_IN = 'h' + 'f_' + 'a'.repeat(34) // repeated characters: a stand-in, not a key
  const REAL_FORMAT = 'sk' + '_live_' + 'Xk93mQ7vLp2ZrT8wNc4YbH6s' // random-looking, no checksum exists: plausible
  const keyFindings = (...files: FileInfo[]): Finding[] => {
    const found = runProRules(loadBundledRules(), files, POLICY).filter((f) => f.id.includes('.secrets.'))
    judgeCorpusKeyFindings(found)
    return found
  }

  it('a corpus key rule hit on a look-alike in a spec file gives no agent line', () => {
    const files = [file('src/auth.spec.ts', `const HF_TOKEN = "${STAND_IN}"`), file('src/auth.ts', `const HF_TOKEN = "${STAND_IN}"`)]
    const found = keyFindings(...files)
    expect(found.map((f) => f.file).sort()).toEqual(['src/auth.spec.ts', 'src/auth.ts']) // the rule fires on both
    const skipped = dropPathRoleFindings(found, false)
    expect(found.map((f) => f.file)).toEqual(['src/auth.ts']) // fails before: the spec hit stayed and stopped
    expect(skipped.test).toBe(1)
    expect(found[0].confidence).toBe('LOW')
    expect(found[0].blocking).toBe(false) // outside test paths a look-alike is shown, never a stop
  })

  it('a real-format Stripe key stops outside test paths, and in a spec file too (no stop is lost)', () => {
    const found = keyFindings(file('src/pay.ts', `const k = "${REAL_FORMAT}"`), file('src/pay.spec.ts', `const k = "${REAL_FORMAT}"`))
    expect(found.map((f) => f.file).sort()).toEqual(['src/pay.spec.ts', 'src/pay.ts'])
    dropPathRoleFindings(found, false)
    expect(found).toHaveLength(2)
    for (const f of found) {
      expect(f.blocking, f.file).toBe(true)
      expect(f.confidence, f.file).toBe('HIGH')
    }
  })

  it('--include-tests keeps a look-alike in a spec file', () => {
    const found = keyFindings(file('src/auth.spec.ts', `const HF_TOKEN = "${STAND_IN}"`))
    expect(dropPathRoleFindings(found, true)).toEqual({ test: 0, example: 0, docs: 0 })
    expect(found).toHaveLength(1)
  })

  it('a value with no known provider prefix is not judged: the rule keeps its verdict, but a test or docs file drops it', () => {
    const hit = (file: string): Finding => ({
      id: 'generic.secrets.db-connection-string', title: 't', severity: 'high', category: 'secrets', file, line: 1, column: 5,
      evidence: 'postgres://app:hunter2hunter2@db.example.net/prod', confidence: 'HIGH', explanation: '', recommendation: '', blocking: true,
    } as Finding)
    const found = [hit('src/a.ts'), hit('tests/a.test.ts'), hit('docs/setup.md')]
    expect(judgeCorpusKeyFindings(found)).toBe(0)
    expect(found.every((f) => f.blocking)).toBe(true)
    expect(dropPathRoleFindings(found, false)).toEqual({ test: 1, example: 0, docs: 1 })
    expect(found.map((f) => f.file)).toEqual(['src/a.ts'])
  })
})
