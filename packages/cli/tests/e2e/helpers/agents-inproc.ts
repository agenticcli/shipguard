/**
 * In-process runs of `shipguard agents` for the Pro screens.
 *
 * The built binary cannot trust a test signing key, and no test switch may exist in shipped code. So the Pro screens run the
 * command code itself, with the signed rows fetch pointed at a REAL signed fake release (throwaway keys in the keyring, the
 * real verifier). A test file using this must mock the sign-in token:
 *   vi.mock('../../src/core/auth.js', async (orig) => ({ ...(await orig<object>()), getAuthToken: () => Promise.resolve('test-credential') }))
 * Every row id and text here is made up.
 */
import { runAgents, type AgentsDeps, type ScreenDeps } from '../../../src/commands/agents.js'
import { ROWS_TOKEN, type FetchedRule, type RowsDeps } from '../../../src/commands/agents-rows.js'
import { switchRuleId } from '../../../src/modules/token.js'
import { fetchProRules } from '../../../src/core/pro-scanner.js'
import { ROW_RULE_PREFIX } from '../../../src/modules/fact-rows/rows.js'
import { signedGuidanceRelease, type FakeRule } from '../../helpers/signed-release.js'
import type { PlanRead } from '../../../src/core/plan.js'
import type { Sandbox } from './agents-harness.js'

export const entryOf = (row: Record<string, unknown>): string => Buffer.from(JSON.stringify(row)).toString('base64url')

/** Made-up rows for the demo machine: two open cells with fix and doc link, one clear cell, one open package row. */
export const DEMO_ROWS: Array<Record<string, unknown>> = [
  {
    id: 'zz-run-any', agent: 'claude-code', modes: ['any'], versionScope: { from: null, before: null }, axis: 'runPrograms', status: 'open', severity: 'high',
    fix: 'Made-up fix: narrow the always-allow rule.', vendorDoc: { url: 'https://example.com/docs/permissions', readOn: '2026-12-13', quote: 'Bash(python3 *) runs any' },
  },
  {
    id: 'zz-key-read', agent: 'claude-code', modes: ['any'], versionScope: { from: null, before: null }, axis: 'readKeyFiles', status: 'open', severity: 'high',
    fix: 'Made-up fix: deny reads of the key file.', vendorDoc: { url: 'https://example.com/docs/keys', readOn: '2026-12-13', quote: '.env is read unasked' },
  },
  { id: 'zz-codex-net', agent: 'codex', modes: ['any'], versionScope: { from: null, before: null }, axis: 'network', status: 'open', severity: 'medium', fix: 'Made-up fix text.' },
  {
    id: 'zz-pkg-old', agent: 'claude-code', modes: ['any'], versionScope: { from: null, before: null }, package: { name: 'mcp-remote', versions: '<0.2.0' }, status: 'open', severity: 'medium',
    fix: 'Made-up fix: move to a newer version.', advisory: { id: 'ZZ-ADV-1', text: 'Made-up advisory text.' },
    vendorDoc: { url: 'https://example.com/docs/advisory', readOn: '2026-12-13' },
  },
]

export interface Served {
  deps: RowsDeps
  /** How many times the rows were asked for. */
  asked: () => number
  /** The frameworks list of every request made, in order. */
  sent: () => string[][]
}

/** A signed-in account whose rows fetch goes through the real verifier and returns these rows (plus the raw entries given). */
export function servedRows(rows: Array<Record<string, unknown>> = DEMO_ROWS, rawEntries: string[] = [], signedForOtherRequest = false, withSwitch = true, tamper?: (response: Record<string, unknown>) => void, server: 'rows-only' | 'older' = 'rows-only'): Served {
  let n = 0
  const sent: string[][] = []
  const fetchRules = async (frameworks: string[], apiUrl: string, scanId: string): Promise<readonly FetchedRule[]> => {
    n += 1
    sent.push([...frameworks])
    // Row and switch rules belong to the rows token, like the real manifest; the free rule is a general one.
    const fake: FakeRule[] = [
      { id: 'generic.fake.free-rule', title: 'Fake free rule', pattern: 'FAKE_VALUE', tier: 'free' },
      ...(withSwitch ? [{ id: switchRuleId(ROWS_TOKEN), title: 'rows switch', pattern: 'ON', framework: ROWS_TOKEN }] : []),
      ...rows.map((r, i) => ({ id: `${ROW_RULE_PREFIX}zz${i}`, title: 'served row', pattern: entryOf(r), framework: ROWS_TOKEN })),
      ...rawEntries.map((e, i) => ({ id: `${ROW_RULE_PREFIX}raw${i}`, title: 'served row', pattern: e, framework: ROWS_TOKEN })),
    ]
    // A server that knows the rows-only request sends the requested tokens' rules and, only when asked for it, the general ones.
    // An older server sends the general rules as well, whatever was asked.
    const deliver = (r: FakeRule): boolean => server === 'older' || frameworks.includes(r.framework ?? 'generic')
    // `signedForOtherRequest`: a genuine signature, but for a different request than the one made (a replayed reply).
    const f = await signedGuidanceRelease({ rules: fake, scanId: signedForOtherRequest ? `${scanId}-replayed` : scanId, frameworks, deliver })
    tamper?.(f.response)
    const real = globalThis.fetch
    const text =JSON.stringify(f.response)
    globalThis.fetch = (() => Promise.resolve({ ok: true, status: 200, headers: { get: () => null }, text: () => Promise.resolve(text), json: () => Promise.resolve(JSON.parse(text)) })) as unknown as typeof fetch
    try {
      return (await fetchProRules(frameworks, undefined, apiUrl, scanId, f.floorPath, { rowsOnly: true })).rules
    } finally {
      globalThis.fetch = real
      f.cleanup()
    }
  }
  return { deps: { signedIn: () => true, fetchRules }, asked: () => n, sent: () => sent }
}

export interface InProcOptions {
  rows?: RowsDeps
  json?: boolean
  consent?: () => Promise<boolean>
  /** The session history question (default in tests: not allowed). */
  historyConsent?: () => Promise<boolean>
  now?: Date
  /** The terminal the screen is drawn for. Default: no terminal (the plain block), whatever the test runner is. */
  screen?: ScreenDeps
}

/** Run the command code in the sandbox (home folder read unless `consent` says no). */
export async function runInProcess(sb: Sandbox, o: InProcOptions = {}): Promise<{ lines: string[]; json: unknown }> {
  const deps: AgentsDeps = {
    projectDir: sb.project, homeDir: sb.home, consent: o.consent ?? (async () => true), historyConsent: o.historyConsent ?? (async () => false), lockDir: sb.configDir,
    now: () => o.now ?? new Date('2026-12-14T10:00:00.000Z'),
    rows: o.rows ?? { signedIn: () => false },
    screen: o.screen ?? { isTTY: false },
  }
  const out = await runAgents({ ...(o.json ? { json: true } : {}) }, deps)
  return { lines: out.lines, json: out.json }
}

/** A cached signed plan document for a Pro account (the real shape: a percent and a sentence), for rows that failed to load. */
export const proPlanRead = (usageText?: string, counts?: { used: number; allowance: number }): PlanRead => ({
  token: null, live: false,
  block: {
    status: 'cached', reason: null, command: 'shipguard status', link: null,
    server: {
      fetchedAt: '2026-12-14T09:00:00.000Z', validUntil: '2026-12-15T09:00:00.000Z', label: 'Pro', account: { status: 'active', text: null },
      usage: usageText === undefined && counts === undefined ? null : { percent: 1, state: 'ok', resetsAt: null, text: usageText ?? null, counted: true, ...(counts ?? {}) },
      limit: null, capabilities: null, refreshAfter: null, updateNotice: null, proAdds: null, offer: null,
    },
  },
})
