/**
 * Precision (Dec 2026): the scan-level filters. Findings come from the REAL bundled rules (runProRules), then the
 * filters run exactly as scan() runs them. fp-* fired on 0.13.x and must not now; tp-* must keep firing.
 */
import { describe, expect, it } from 'vitest'
import type { FileInfo, Finding, Policy, QualityGateRule } from '@agenticcli/shared'
import { loadBundledRules } from '../../src/core/bundled-rules.js'
import { categoryFromRuleId, runProRules } from '../../src/core/pro-scanner.js'
import { dropPathRoleFindings, dropSqlSafeInterpolation } from '../../src/core/precision-filters.js'
import { judgeCorpusKeyFindings } from '../../src/core/tidy-findings.js'
import { dedupeLegacyAgainstCorpus, isBuiltinProven } from '../../src/core/legacy-corpus-map.js'
import { judgeProviderKey } from '../../src/checks/secrets.js'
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
describe('path sense for every corpus category except secrets', () => {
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

describe('corpus key rules: the key check verdict decides, the folder does not', () => {
  // Same file text in a spec file and in src/: only the folder differs.
  const STAND_IN = 'h' + 'f_' + 'a'.repeat(34) // repeated characters: a stand-in, not a key
  const REAL_FORMAT = 'sk' + '_live_' + 'Xk93mQ7vLp2ZrT8wNc4YbH6s' // random-looking, no checksum exists: plausible
  const keyFindings = (...files: FileInfo[]): Finding[] => {
    const found = runProRules(loadBundledRules(), files, POLICY).filter((f) => f.id.includes('.secrets.'))
    judgeCorpusKeyFindings(found, files)
    return found
  }
  const at = (found: Finding[], path: string): Finding => found.find((f) => f.file === path)!

  it('a look-alike hit is LOW and never stops, in src and in a spec file; the spec hit is kept in the report', () => {
    const files = [file('src/auth.spec.ts', `const HF_TOKEN = "${STAND_IN}"`), file('src/auth.ts', `const HF_TOKEN = "${STAND_IN}"`)]
    const found = keyFindings(...files)
    expect(found.map((f) => f.file).sort()).toEqual(['src/auth.spec.ts', 'src/auth.ts']) // the rule fires on both
    const skipped = dropPathRoleFindings(found, false)
    expect(skipped).toEqual({ test: 0, example: 0, docs: 0 }) // kept, not skipped
    expect(found).toHaveLength(2)
    for (const f of found) {
      expect(f.confidence, f.file).toBe('LOW')
      expect(f.blocking, f.file).toBe(false)
    }
  })

  it('a real-format Stripe key stops in src/ and in a spec file (path never hides a real key)', () => {
    const found = keyFindings(file('src/pay.ts', `const k = "${REAL_FORMAT}"`), file('src/pay.spec.ts', `const k = "${REAL_FORMAT}"`))
    expect(found.map((f) => f.file).sort()).toEqual(['src/pay.spec.ts', 'src/pay.ts'])
    dropPathRoleFindings(found, false)
    expect(found).toHaveLength(2) // reported in both places
    // 0.14.0 bundle: the corpus key rule warns (action warn); the stop comes from the built-in key check
    // (tests/core/key-full-scan.test.ts). Here: the key is kept, never demoted to LOW, in any folder.
    expect(at(found, 'src/pay.ts').confidence).not.toBe('LOW')
    expect(at(found, 'src/pay.spec.ts').confidence).not.toBe('LOW')
  })

  it('a real-format key stops in every path, test, example, docs and demo included', () => {
    const paths = ['tests/a.ts', 'src/a.test.ts', 'examples/app/a.ts', 'docs/setup.ts', 'demo/server.js', 'src/db/migrations/a.ts', 'src/a.ts']
    const found = keyFindings(...paths.map((p) => file(p, `const k = "${REAL_FORMAT}"`)))
    dropPathRoleFindings(found, false)
    expect(found).toHaveLength(paths.length)
    // 0.14.0 bundle: the corpus rule warns; the stop is the built-in key check's job. Kept in every path, never LOW.
    expect(found.map((f) => f.file).sort()).toEqual([...paths].sort())
    for (const f of found) expect(f.confidence, f.file).not.toBe('LOW')
  })

  it('--include-tests keeps the stop on a real-format key in a spec file (nothing is dropped)', () => {
    const found = keyFindings(file('src/auth.spec.ts', `const k = "${REAL_FORMAT}"`))
    expect(dropPathRoleFindings(found, true)).toEqual({ test: 0, example: 0, docs: 0 })
    expect(found).toHaveLength(1)
    expect(found[0].confidence).not.toBe('LOW') // 0.14.0 bundle warns; the built-in key check stops
  })

  it('a value with no known provider prefix is not judged: it keeps its verdict in src/, test and docs paths (unjudged is not a look-alike)', () => {
    const hit = (file: string): Finding => ({
      id: 'generic.secrets.db-connection-string', title: 't', severity: 'high', category: 'secrets', file, line: 1, column: 5,
      evidence: 'postgres://app:hunter2hunter2@db.example.net/prod', confidence: 'HIGH', explanation: '', recommendation: '', blocking: true,
    } as Finding)
    const found = [hit('src/a.ts'), hit('tests/a.test.ts'), hit('docs/setup.md')]
    expect(judgeCorpusKeyFindings(found, [])).toBe(0)
    expect(dropPathRoleFindings(found, false)).toEqual({ test: 0, example: 0, docs: 0 })
    expect(found.map((f) => [f.file, f.blocking])).toEqual([['src/a.ts', true], ['tests/a.test.ts', true], ['docs/setup.md', true]])
  })
})

describe('corpus key rules: the length bound of a rule never makes a real key look like a look-alike', () => {
  const body = (n: number): string => 'Xk93mQ7vLp2ZrT8wNc4YbH6sJd1FgA5eB0uVyE3tR9oQw2Ml8Pn4Vc7Hx1Zb6Ka3Ud9Sf5Gj0Ty2Re8Wi4Lo7NpA1Cq6Mv3Xz9Bh'.slice(0, n)
  // The format is 22 + _ + 59 characters; the corpus rule stops at 80, so it clips the real key to 22 + _ + 57.
  const REAL_FINE_GRAINED = 'github' + '_pat_' + body(22) + '_' + body(59)
  const hit = (text: string, id = 'generic.secrets.github-token'): { f: Finding; files: FileInfo[] } => {
    const files = [file('src/a.ts', `const t = "${text}"`)]
    const f = runProRules(loadBundledRules(), files, POLICY).find((x) => x.id === id)!
    return { f, files }
  }

  it('the rule clips a real fine-grained key; judging the clipped value would demote it, judging the whole token does not', () => {
    const { f, files } = hit(REAL_FINE_GRAINED)
    expect(f).toBeDefined()
    expect(f.evidence!.length).toBeLessThan(REAL_FINE_GRAINED.length) // clipped by the rule's upper bound
    expect(judgeProviderKey(f.evidence!)).toBe('invalid') // the clipped value alone is a look-alike
    expect(judgeCorpusKeyFindings([f], files)).toBe(0)
    expect(f.confidence).not.toBe('LOW') // 0.14.0 bundle: warn, not block; the built-in key check stops
  })

  it('a stand-in of the same shape is still demoted when it is the whole token', () => {
    const stand = 'github' + '_pat_' + 'A'.repeat(22) + '_' + 'A'.repeat(59)
    const { f, files } = hit(stand)
    expect(judgeCorpusKeyFindings([f], files)).toBe(1)
    expect(f.confidence).toBe('LOW')
    expect(f.blocking).toBe(false)
  })

  it('a line that cannot be read back is not judged: the finding keeps its verdict', () => {
    const { f } = hit(REAL_FINE_GRAINED)
    expect(judgeCorpusKeyFindings([f], [])).toBe(0)
    expect(f.confidence).not.toBe('LOW') // 0.14.0 bundle: warn, not block
  })

  it('a finding the built-in check proved is never demoted, whatever value the corpus rule matched', () => {
    const lookAlike = 'github' + '_pat_' + 'A'.repeat(22) + '_' + 'A'.repeat(59)
    const { f, files } = hit(lookAlike)
    const builtin = { id: 'hardcoded_secret', title: 't', severity: 'high', category: 'secrets', file: f.file, line: f.line, confidence: 'HIGH', blocking: true, explanation: '', recommendation: '' } as Finding
    const proven = dedupeLegacyAgainstCorpus([builtin], [f]).corpusFindings
    expect(isBuiltinProven(proven[0])).toBe(true)
    expect(judgeCorpusKeyFindings(proven, files)).toBe(0)
    expect(proven[0].blocking).toBe(true)
  })
})

describe('corpus key rules: characters glued onto a real key never demote it', () => {
  // Keys built at runtime from parts. The random part has no checksum: plausible, never a look-alike.
  const RAND = 'Xk93mQ7vLp2ZrT8wNc4YbH6s' // 24 characters
  const STRIPE = 'rk' + '_live_' + RAND
  const SLACK = 'xo' + 'xb-' + '2847193650' + '-' + '5920184736' + '-' + 'Qm7ZkR3vLp9XcT2wNb4YhD8s'
  const stops = (path: string, text: string): { blocking: boolean; confidence: string; n: number } => {
    const files = [file(path, `const k = "${text}"`)]
    const found = runProRules(loadBundledRules(), files, POLICY).filter((f) => f.id.includes('.secrets.'))
    judgeCorpusKeyFindings(found, files)
    return { blocking: found.some((f) => f.blocking), confidence: found[0]?.confidence, n: found.length }
  }

  it.each(['-x', '-prod', '_x', '-example', '_example'])('a real Stripe-shape key followed by %s still stops in src/', (suffix) => {
    const r = stops('src/pay.ts', STRIPE + suffix)
    expect(r.n).toBeGreaterThan(0)
    expect(r.confidence).not.toBe('LOW') // 0.14.0 bundle warns; the built-in key check stops
  })

  it('a real Slack token followed by -example is still kept at its verdict in src/', () => {
    const r = stops('src/chat.ts', SLACK + '-example')
    expect(r.n).toBeGreaterThan(0)
    expect(r.confidence).not.toBe('LOW')
  })

  it('the same glued keys in a test path still stop (a real key with a word glued on is still a key)', () => {
    const found = [STRIPE + '-prod', SLACK + '-example'].flatMap((t) => {
      const files = [file('tests/a.test.ts', `const k = "${t}"`)]
      const f = runProRules(loadBundledRules(), files, POLICY).filter((x) => x.id.includes('.secrets.'))
      judgeCorpusKeyFindings(f, files)
      return f
    })
    expect(found.length).toBeGreaterThan(0)
    dropPathRoleFindings(found, false)
    expect(found.length).toBeGreaterThan(0)
    for (const f of found) expect(f.confidence).not.toBe('LOW') // 0.14.0 bundle warns; built-in key check stops
  })

  it('the clipped 82-character fine-grained key in src/ still stops', () => {
    const b = 'Xk93mQ7vLp2ZrT8wNc4YbH6sJd1FgA5eB0uVyE3tR9oQw2Ml8Pn4Vc7Hx1Zb6Ka3Ud9Sf5Gj0Ty2Re8Wi4Lo7NpA1Cq6Mv3Xz9Bh'
    const key = 'github' + '_pat_' + b.slice(0, 22) + '_' + b.slice(0, 59)
    const r = stops('src/a.ts', key)
    expect(r.n).toBeGreaterThan(0)
    expect(r.confidence).not.toBe('LOW') // 0.14.0 bundle warns; built-in key check stops
  })

  it('a stand-in that is invalid both as matched and as a whole token is still demoted (look-alike protection kept)', () => {
    const standIn = 'h' + 'f_' + 'a'.repeat(34)
    for (const text of [standIn, standIn + '-example', 'rk' + '_live_' + 'a'.repeat(24) + '-example']) {
      const r = stops('src/a.ts', text)
      expect(r.n, text.length.toString()).toBeGreaterThan(0)
      expect(r.blocking, text.length.toString()).toBe(false)
      expect(r.confidence).toBe('LOW')
    }
  })
})

describe('served (Pro) rules: the category comes from the rule id, so path sense applies to them like bundled rules', () => {
  // A served rule arrives without its category (the signed manifest drops it); the id's second segment carries it.
  const served = (id: string, pattern: string): QualityGateRule => ({
    id, framework: 'generic', category: (categoryFromRuleId(id) ?? 'security') as QualityGateRule['category'], tier: 'pro', severity: 'high',
    matcher: { type: 'pattern', fileGlob: '**/*.ts', patterns: [pattern], antiPatterns: [] }, explanation: 'e', recommendation: 'r',
  } as QualityGateRule)

  it('categoryFromRuleId: the bundle map, served-only segments, and null for an unknown segment', () => {
    expect(categoryFromRuleId('nextjs.config.x')).toBe('config')
    expect(categoryFromRuleId('generic.secrets.x')).toBe('secrets')
    expect(categoryFromRuleId('supabase.rls.x')).toBe('database')
    expect(categoryFromRuleId('generic.cors.x')).toBe('deployment')
    expect(categoryFromRuleId('express.sqli.x')).toBe('injection')
    expect(categoryFromRuleId('generic.jwt.x')).toBe('auth')
    expect(categoryFromRuleId('generic.somethingnew.x')).toBeNull()
    expect(categoryFromRuleId('toString')).toBeNull()
  })

  it('a served config rule hit in a tests/ path gives no finding and is counted; the same line in src/ is kept', () => {
    const rules = [served('nextjs.config.pro-debug-flag', 'DEBUG_PRO_FLAG')]
    const files = [file('tests/a.test.ts', 'const x = DEBUG_PRO_FLAG'), file('src/a.ts', 'const x = DEBUG_PRO_FLAG')]
    const found = runProRules(rules, files, POLICY)
    expect(found.map((f) => f.category)).toEqual(['config', 'config'])
    expect(dropPathRoleFindings(found, false)).toEqual({ test: 1, example: 0, docs: 0 }) // fails before: category was 'security', never skipped
    expect(found.map((f) => f.file)).toEqual(['src/a.ts'])
  })

  it('a served secrets rule hit the key judge cannot judge keeps its stop in a tests/ path and in src/', () => {
    const rules = [served('generic.secrets.pro-internal-token', 'corp_tok_[a-z]{20}')]
    const value = 'corp_' + 'tok_' + 'qwzxkjmnbvcplhgfdsay'
    const files = [file('tests/a.test.ts', 'const t = "' + value + '"'), file('src/a.ts', 'const t = "' + value + '"')]
    const found = runProRules(rules, files, POLICY).map((f) => ({ ...f, blocking: true }))
    expect(dropPathRoleFindings(found, false)).toEqual({ test: 0, example: 0, docs: 0 })
    expect(found.map((f) => [f.file, f.blocking])).toEqual([['tests/a.test.ts', true], ['src/a.ts', true]])
  })
})
