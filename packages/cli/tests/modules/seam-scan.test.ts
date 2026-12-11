/**
 * Module seam through `shipguard scan` (commands/scan.ts): the token handshake end to end, and the CLI side of the
 * compat tests of plan v9 section 16 (fix 1): the rulebook RAN (no silent fallback to general rules, the served count is
 * what the JSON says, `sgmod-*` rules are in no count), and the `--pro` exit path stays exit 3 when the rulebook is
 * not served. The server side of the compat check (old CLIs against the real rulebook) is the other side's.
 *
 * Harness: scanner, policy and the rulebook download are mocked at the module edge (as receipt-visible-findings.test.ts
 * does); a signed-in HOME and everything else are the real thing. The registry is replaced per test.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Policy, QualityGateRule, ScanResult } from '@agenticcli/shared'
import { loadBundledRules } from '../../src/core/bundled-rules.js'
import { acctHash, mapAccountPayload, planBlockFrom } from '../../src/core/plan.js'
import type { ScanModule } from '../../src/modules/index.js'

const SUB = 'user_seam'
const NOW_S = Math.floor(Date.now() / 1000)
const h = vi.hoisted(() => ({
  registry: undefined as undefined | ScanModule[],
  fetch: vi.fn(),
  scanArgs: [] as unknown[][],
}))

const STUB_POLICY: Policy = {
  version: 1, project: { name: 'test-app', framework: 'auto', risk_profile: 'standard' }, scan: { changed_files_only: false, generate_report: false },
  block: [], warn: [], ignore: { paths: [] }, report: { output: '.shipguard/reports/latest.md', format: 'markdown' },
}

vi.mock('../../src/modules/index.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/modules/index.js')>()
  return { ...real, planModules: (o: object = {}) => real.planModules({ ...o, registry: h.registry ?? real.REGISTRY }) }
})
vi.mock('../../src/core/scanner.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/core/scanner.js')>()),
  scan: vi.fn().mockImplementation(async (...args: unknown[]) => {
    h.scanArgs.push(args)
    const active = args[3] as { report(): ScanResult['modules'] } | undefined
    const modules = active?.report()
    return {
      findings: [],
      riskScore: { score: 0, recommendation: 'SAFE_TO_SHIP', totalFindings: 0, criticalCount: 0, highCount: 0, mediumCount: 0, lowCount: 0, infoCount: 0, blockingCount: 0 },
      recommendation: 'SAFE_TO_SHIP', filesScanned: 3, timestamp: new Date().toISOString(), policyUsed: 'test-app', degraded: false,
      ...(modules ? { modules } : {}),
    } as ScanResult
  }),
}))
vi.mock('../../src/core/policy.js', () => ({ loadPolicy: vi.fn().mockImplementation(async () => STUB_POLICY), DEFAULT_POLICY: STUB_POLICY }))
vi.mock('../../src/core/git.js', () => ({ listGitIgnored: vi.fn(() => null), isGitRepo: vi.fn(() => false), listGitTracked: vi.fn(() => null), getChangedFiles: vi.fn(() => []) }))
vi.mock('../../src/core/framework.js', () => ({ detectFrameworks: vi.fn(() => ({ frameworks: [{ name: 'generic' }] })) }))
vi.mock('../../src/core/config-generator.js', () => ({ hasConfig: vi.fn(() => true), generateConfig: vi.fn(() => '.shipguard.yml') }))
vi.mock('../../src/core/pro-scanner.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/core/pro-scanner.js')>()),
  fetchProRules: h.fetch,
}))
vi.mock('../../src/core/telemetry.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/core/telemetry.js')>()),
  sendTelemetry: vi.fn(), telemetryState: () => 'on',
}))

const { scanCommand } = await import('../../src/commands/scan.js')
const { ProFetchError } = await import('../../src/core/pro-scanner.js')

const rule = (id: string): QualityGateRule => ({ ...loadBundledRules()[0], id })
const GENERAL_A = loadBundledRules()[0].id
const GENERAL_B = loadBundledRules()[1].id
const SWITCH = 'sgmod-canary.switch.on'

function served(ids: string[]): void {
  h.fetch.mockImplementation(async () => ({
    rules: ids.map((id) => (id === GENERAL_A || id === GENERAL_B ? { ...loadBundledRules().find((r) => r.id === id)! } : rule(id))),
    creditsRemaining: undefined,
    rulesVersion: 'test-release-1',
    plan: {
      block: planBlockFrom(mapAccountPayload({ iat: NOW_S, exp: NOW_S + 3600, label: 'Pro', account: { status: 'active', text: 'Renews soon.' } }), 'live'),
      token: 'doc', live: true,
    },
    acct: acctHash(SUB), partial: false, tiersApplied: ['free', 'pro'], areaByRuleId: {},
  }))
}

const canary: ScanModule = { id: 'canary', built: true, token: 'sgmod-canary' }

let home: string
let proj: string
let prevCwd: string
let out: string[]
let err: string[]
const b64 = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString('base64url')
const realFetch = globalThis.fetch

beforeEach(() => {
  h.registry = undefined
  h.fetch.mockReset()
  h.scanArgs.length = 0
  process.exitCode = undefined
  home = mkdtempSync(join(tmpdir(), 'sg-seam-'))
  proj = join(home, 'proj')
  mkdirSync(proj)
  writeFileSync(join(proj, 'package.json'), '{"name":"seam"}')
  prevCwd = process.cwd()
  process.chdir(proj)
  vi.stubEnv('HOME', home)
  vi.stubEnv('SHIPGUARD_API_KEY', '')
  vi.stubEnv('SHIPGUARD_OFF', '')
  vi.stubEnv('DO_NOT_TRACK', '1')
  const dir = join(home, '.config', 'shipguard')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  writeFileSync(join(dir, 'credentials.json'), JSON.stringify({
    accessToken: `${b64({ alg: 'none' })}.${b64({ sub: SUB })}.x`, refreshToken: 'r', expiresAt: Date.now() + 3600_000, apiUrl: 'https://agenticcli.dev',
  }), { mode: 0o600 })
  globalThis.fetch = vi.fn().mockRejectedValue(new Error('offline')) as unknown as typeof fetch
  out = []
  err = []
  vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { out.push(a.join(' ')) })
  vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { err.push(a.join(' ')) })
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => { err.push(String(chunk)); return true })
})
afterEach(() => {
  process.chdir(prevCwd)
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  globalThis.fetch = realFetch
  process.exitCode = undefined
  rmSync(home, { recursive: true, force: true })
})

async function runJson(...args: string[]): Promise<Record<string, any>> {
  await scanCommand().parseAsync(['node', 'scan', '--json', ...args])
  return JSON.parse(out.join('\n'))
}
const sentFrameworks = (): string[] => h.fetch.mock.calls[0][0] as string[]

describe('the shipped registry: the request and the result', () => {
  it('sends the detected frameworks and the agent setup token; with no switch rule served the JSON says that module is off; the rulebook ran', async () => {
    served([GENERAL_A, GENERAL_B, 'generic.extra.one'])
    const json = await runJson('--pro')
    expect(sentFrameworks()).toEqual(['generic', 'sgmod-agent-inventory'])
    expect(json.modules.off).toEqual([{ id: 'agent-inventory', reason: 'NO_SWITCH_RULE' }])
    // The rulebook RAN: no fallback, the served count is the applied count.
    expect(json.rules.corpus).toBe('rulebook')
    expect(json.rules.fallback).toBeNull()
    expect(json.rules.applied).toBe(3)
    expect(process.exitCode).toBeUndefined()
  })
})

describe('a built module with a token', () => {
  it('asks for its token, turns on when the switch rule is served, and counts no sgmod-* rule', async () => {
    h.registry = [canary]
    served([GENERAL_A, GENERAL_B, 'generic.extra.one', SWITCH, 'sgmod-canary.list.1'])
    const json = await runJson('--pro')
    expect(sentFrameworks()).toEqual(['generic', 'sgmod-canary'])
    expect(json.modules).toEqual({ on: ['canary'], off: [] })
    expect(json.rules.fallback).toBeNull()
    expect(json.rules.applied).toBe(3) // the switch rule and the list rule are not counted
    expect(json.legacy?.rulesApplied ?? json.rulesApplied).toBe(3)
    // The scanner still gets every verified rule (the switch rule and list rules must run) and the active modules.
    expect((h.scanArgs[0][1] as QualityGateRule[]).map((r) => r.id)).toEqual([GENERAL_A, GENERAL_B, 'generic.extra.one', SWITCH, 'sgmod-canary.list.1'])
    expect(h.scanArgs[0][3]).toBeDefined()
  })

  it('switch rule NOT served: the module is off with one NO_SWITCH_RULE line, the rulebook still ran, nothing degraded, exit unchanged', async () => {
    h.registry = [canary]
    served([GENERAL_A, GENERAL_B, 'generic.extra.one'])
    const json = await runJson('--pro')
    expect(json.modules).toEqual({ on: [], off: [{ id: 'canary', reason: 'NO_SWITCH_RULE' }] })
    expect(json.rules.corpus).toBe('rulebook')
    expect(json.rules.fallback).toBeNull()
    expect(json.degraded).toBe(false)
    expect(process.exitCode).toBeUndefined()
  })

  it('SHIPGUARD_OFF=canary: no token in the request, one stderr line, `modules.off` lists it', async () => {
    h.registry = [canary]
    vi.stubEnv('SHIPGUARD_OFF', 'canary')
    served([GENERAL_A, GENERAL_B, 'generic.extra.one'])
    const json = await runJson('--pro')
    expect(sentFrameworks()).toEqual(['generic'])
    expect(json.modules).toEqual({ on: [], off: [{ id: 'canary', reason: 'SHIPGUARD_OFF' }] })
    expect(err.join('')).toContain('ShipGuard: modules switched off by SHIPGUARD_OFF: canary.')
  })

  it('a rulebook that is not served (default scan): general rules, the module is off, no block, no degraded scan', async () => {
    h.registry = [canary]
    h.fetch.mockRejectedValue(new ProFetchError('SERVER_ERROR', 'down'))
    const json = await runJson()
    expect(json.rules.corpus).toBe('general')
    expect(json.modules).toEqual({ on: [], off: [{ id: 'canary', reason: 'NO_SWITCH_RULE' }] })
    expect(json.degraded).toBe(false)
    expect(process.exitCode).toBeUndefined()
  })
})

describe('--pro exit path', () => {
  it('--pro with no rulebook served exits 3 with an error envelope, with or without a module built in', async () => {
    for (const registry of [undefined, [canary]]) {
      h.registry = registry
      out.length = 0
      process.exitCode = undefined
      h.fetch.mockRejectedValue(new ProFetchError('SERVER_ERROR', 'down'))
      await scanCommand().parseAsync(['node', 'scan', '--json', '--pro'])
      expect(process.exitCode).toBe(3)
      const env = JSON.parse(out.join('\n'))
      expect(env.ok).toBe(false)
      expect(h.scanArgs).toHaveLength(0) // the scan never ran on general rules behind the user's back
    }
  })

  it('--pro --allow-degraded that falls back says so in the JSON (rules.fallback) and marks the scan degraded', async () => {
    h.registry = [canary]
    h.fetch.mockRejectedValue(new ProFetchError('SERVER_ERROR', 'down'))
    const json = await runJson('--pro', '--allow-degraded')
    expect(json.rules.fallback).not.toBeNull()
    expect(json.rules.corpus).toBe('general')
    expect(json.degraded).toBe(true)
  })
})
