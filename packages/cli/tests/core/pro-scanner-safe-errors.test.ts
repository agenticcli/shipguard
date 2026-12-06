/**
 * WP-15: a served rule's expression is memory-only (PG8) and the server's error wording is untrusted text.
 *  - an invalid matcher says the rule id and an error code, nothing else: no pattern, no flags, no engine message
 *    (not in the degraded warning, not in a thrown error, not in a finding's evidence, not in a log line);
 *  - every server-provided error string kept in a ProFetchError passes safe-text.
 * Synthetic rules only: real Pro rules are never written to disk.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { QualityGateRule, FileInfo, Policy } from '@agenticcli/shared'

const mockGetAuthToken = vi.hoisted(() => vi.fn().mockResolvedValue('test-token'))
vi.mock('../../src/core/auth.js', () => ({ getAuthToken: mockGetAuthToken }))

import { runProRules, runProRulesWithDispatch, validateBundleCompile } from '../../src/core/pro-scanner.js'

const POLICY: Policy = { maxHighFindings: 0 } as unknown as Policy
const SECRET_PATTERN = 'SECRETPATTERN_[unclosed('
const SECRET_ANTI = 'SECRETANTI_(also-unclosed'
const SECRET_REQUIRES = 'SECRETREQUIRES_(open'

const rule = (matcher: Record<string, unknown>, id = 'generic.test.bad-matcher'): QualityGateRule => ({
  id, framework: ['generic'], category: 'secrets', tier: 'pro', severity: 'high',
  matcher: { type: 'pattern', fileGlob: '**/*.ts', patterns: ['x'], antiPatterns: [], ...matcher },
  explanation: 'Test rule.', recommendation: '',
} as unknown as QualityGateRule)
const file = (relativePath: string, content: string): FileInfo => ({ path: `/p/${relativePath}`, content, relativePath })

let logged: string[]
beforeEach(() => {
  logged = []
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { logged.push(a.join(' ')) })
})
afterEach(() => { vi.restoreAllMocks() })

describe('invalid matcher: rule id + error code only', () => {
  it('a bad primary pattern', () => {
    const r = validateBundleCompile([rule({ patterns: [SECRET_PATTERN] })])
    expect(r).toEqual({ ok: false, reason: 'Rule generic.test.bad-matcher: MATCHER_PATTERN_INVALID' })
  })
  it('a bad anti-pattern', () => {
    const r = validateBundleCompile([rule({ antiPatterns: [SECRET_ANTI] })])
    expect(r).toEqual({ ok: false, reason: 'Rule generic.test.bad-matcher: MATCHER_ANTI_PATTERN_INVALID' })
  })
  it('bad flags', () => {
    const r = validateBundleCompile([rule({ flags: 'zz' })])
    expect(r).toEqual({ ok: false, reason: 'Rule generic.test.bad-matcher: MATCHER_FLAGS_INVALID' })
  })

  it('the degraded warning and the stderr log carry no expression', () => {
    const res = runProRulesWithDispatch([rule({ patterns: ['ok', SECRET_PATTERN], antiPatterns: [SECRET_ANTI] })], [file('a.ts', 'x')], POLICY)
    expect(res.degraded).toBe(true)
    expect(res.findings).toHaveLength(0)
    const all = [...res.warnings, ...logged].join('\n')
    expect(all).toContain('generic.test.bad-matcher')
    expect(all).toContain('MATCHER_PATTERN_INVALID')
    for (const secret of ['SECRETPATTERN', 'SECRETANTI', 'unclosed', 'missing closing']) expect(all).not.toContain(secret)
  })

  it('a malformed requiresPattern fails closed with a fixed word, never the expression', () => {
    const bad = rule({ patterns: ['export'], context: { requiresPattern: SECRET_REQUIRES } }, 'generic.test.requires-bad')
    const f = runProRules([bad], [file('a.ts', 'export const a = 1')], POLICY)
    expect(f).toHaveLength(1)
    expect(f[0].evidence).toContain('fail closed')
    expect(f[0].evidence).toContain('MATCHER_REQUIRES_PATTERN_INVALID')
    expect(JSON.stringify(f)).not.toContain('SECRETREQUIRES')
    expect(logged.join('\n')).not.toContain('SECRETREQUIRES')
    expect(logged.join('\n')).toContain('generic.test.requires-bad')
  })

  it('a bad requiresPattern on a file-relationship rule never reaches the executor: rule id + code, stderr has no expression', () => {
    const fr = rule({ type: 'file-relationship', fileGlob: '**/*.ts', patterns: [], antiPatterns: [], context: { requiresPattern: 'NEEDLE_REQ(open' } }, 'generic.test.fr')
    expect(validateBundleCompile([fr])).toEqual({ ok: false, reason: 'Rule generic.test.fr: MATCHER_REQUIRES_PATTERN_INVALID' })
    const f = runProRules([fr], [file('a.ts', 'no companion here')], POLICY)
    expect(f).toEqual([])
    const res = runProRulesWithDispatch([fr], [file('a.ts', 'x')], POLICY)
    expect(res.degraded).toBe(true)
    const all = [...logged, ...res.warnings, JSON.stringify(f)].join('\n')
    expect(all).not.toContain('NEEDLE_REQ')
    expect(all).toContain('generic.test.fr')
    expect(all).toContain('MATCHER_REQUIRES_PATTERN_INVALID')
  })

  it('a valid requiresPattern on a file-relationship rule still compiles', () => {
    const fr = rule({ type: 'file-relationship', fileGlob: '**/*.ts', patterns: [], antiPatterns: [], context: { requiresPattern: 'strict' } })
    expect(validateBundleCompile([fr])).toEqual({ ok: true })
  })

  it('an unsupported matcher type is shown only through safe-text', () => {
    const odd = rule({ type: 'evil\u001b[31m-type https://evil.example/x' })
    const res = runProRulesWithDispatch([odd], [file('a.ts', 'x')], POLICY)
    const text = res.warnings.join('\n')
    expect(res.degraded).toBe(true)
    expect(text).not.toMatch(/\u001b/)
    expect(text).not.toContain('evil.example')
  })
})

describe('server error text is safe', () => {
  const API_URL = 'http://localhost:3000'
  const resp = (status: number, body: unknown, statusText = `HTTP ${status}`): Response => ({
    status, ok: false, statusText, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body),
  }) as unknown as Response
  let originalFetch: typeof globalThis.fetch
  beforeEach(() => { originalFetch = globalThis.fetch })
  afterEach(() => { globalThis.fetch = originalFetch })

  const hostile = '\u001b]0;pwn\u0007Visit https://evil.example/pay now‮ and mail a@b.com'
  const message = async (r: Response): Promise<string> => {
    globalThis.fetch = vi.fn().mockResolvedValue(r)
    const { fetchProRules } = await import('../../src/core/pro-scanner.js')
    const err = await fetchProRules(['nextjs'], undefined, API_URL).catch((e: unknown) => e)
    return (err as Error).message
  }
  const expectClean = (m: string): void => {
    expect(m).not.toMatch(/[\u0000-\u001f\u007f-\u009f‮]/)
    expect(m).not.toContain('evil.example')
    expect(m).not.toContain('a@b.com')
  }

  it('NO_ACTIVE_RELEASE, PLATFORM_UNAVAILABLE, NO_RULES_APPLIED and 422 wording is cleaned', async () => {
    expectClean(await message(resp(503, { error: hostile, code: 'NO_ACTIVE_RELEASE' })))
    expectClean(await message(resp(503, { error: hostile, code: 'PLATFORM_UNAVAILABLE' })))
    expectClean(await message(resp(422, { error: hostile, code: 'NO_RULES_APPLIED' })))
    expectClean(await message(resp(422, { error: hostile })))
  })
  it('an HTTP reason phrase is cleaned too', async () => {
    expectClean(await message(resp(500, {}, hostile)))
    expectClean(await message(resp(409, {}, hostile)))
    expectClean(await message(resp(418, {}, hostile)))
  })
  it('a non-string error field becomes the fixed fallback, not "[object Object]"', async () => {
    const m = await message(resp(422, { error: { a: 1 } }))
    expect(m).not.toContain('[object Object]')
  })
  it('a non-JSON response body is never quoted in the error', async () => {
    const r = { status: 200, ok: true, statusText: 'OK', headers: { get: () => null }, text: async () => 'SECRETPAT_not_json {' } as unknown as Response
    globalThis.fetch = vi.fn().mockResolvedValue(r)
    const { fetchProRules } = await import('../../src/core/pro-scanner.js')
    const err = await fetchProRules(['nextjs'], undefined, API_URL).catch((e: unknown) => e) as Error & { code?: string }
    expect(err.code).toBe('BUNDLE_INVALID')
    expect(err.message).not.toContain('SECRETPAT')
    expect(err.message).toContain('RESPONSE_NOT_VALID_JSON')
  })
  it('a malformed signed component is never quoted in the verifier reason', async () => {
    const { verifyBundleResponse } = await import('../../src/core/release-verify.js')
    const res = await verifyBundleResponse(
      { fullManifest: 'SECRETPAT_x{', corpusAttestation: '{}', freshnessTok: '{}', selectedRules: '[]', bundleEnvelope: '{}' } as never,
      { scanId: 's', frameworks: [], options: {}, isPro: true, categories: null } as never,
      '/nonexistent/floor.json',
    )
    expect(res.ok).toBe(false)
    if (!res.ok) { expect(res.reason).not.toContain('SECRETPAT'); expect(res.reason).toBe('parse-failure: BUNDLE_PARSE_FAILED') }
  })
  it('normal wording is kept', async () => {
    expect(await message(resp(503, { error: 'no active release', code: 'NO_ACTIVE_RELEASE' }))).toBe('no active release')
  })
})
