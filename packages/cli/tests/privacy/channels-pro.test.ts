/**
 * Privacy gate, the Pro path and the agent-setup block: the real scan command, the real gate and the real history files run
 * in this process, with a fake signed release (real signatures, throwaway keys; tests/helpers/signed-release.ts) standing in
 * for the rulebook server. Its rule titles and its fix and why texts carry hostile payloads, its rules match the seeded
 * project (secrets, agent config, hidden text), and the agent-inventory module is built and switched on, so the agent-setup
 * facts, the change line and `.shipguard/agent-setup-last.json` exist. Every channel is checked against every seed: the
 * screen, --json, --quiet, --sarif, --report, stderr, the gate text of both hooks, and the files written.
 *
 * Network: the only request the scan makes is the rulebook request; its body and headers carry no file content and no seed.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { format } from 'node:util'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { signedGuidanceRelease, type FakeRule } from '../helpers/signed-release.js'
import { claudeInput, mkDeps } from '../gate/gate-fixtures.js'
import { writeGateHandover } from '../../src/core/history/scan-id.js'
import { runGate } from '../../src/commands/gate.js'
import type { ScanRun } from '../../src/core/gate-scan.js'
import type { ScanModule } from '../../src/modules/index.js'
import { RULEBOOK_BODY_KEYS } from './network-baseline.js'
import { cleanupPrivacyTrees, git, mkSeededRepo } from './project.js'
import { filesBelow, leaksOfFiles, type Channel } from './run.js'
import { allPayloads, findLeaks, formatLeaks, payloadSeeds, secretSeeds, type Leak } from './seeds.js'

const h = vi.hoisted(() => ({ registry: undefined as undefined | ScanModule[], handle: undefined as undefined | { module: ScanModule } }))

vi.mock('../../src/modules/index.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/modules/index.js')>()
  return { ...real, planModules: (o: object = {}) => real.planModules({ ...o, registry: h.registry ?? real.REGISTRY }) }
})
// The registered agent-inventory module is a stub until it is switched on in a release; this test runs the built form.
vi.mock('../../src/modules/agent-inventory/index.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/modules/agent-inventory/index.js')>()
  const handle = real.createAgentInventory({ built: true, home: () => '/nonexistent-home', hasConsent: () => false })
  h.handle = handle
  return { ...real, module: handle.module, getInventory: handle.getInventory, getSetup: handle.getSetup }
})
// The signed release names one stack; the request must name the same one.
vi.mock('../../src/core/framework.js', () => ({ detectFrameworks: vi.fn(() => ({ frameworks: [{ name: 'generic' }] })) }))

const { scanCommand } = await import('../../src/commands/scan.js')

vi.setConfig({ testTimeout: 120_000, hookTimeout: 240_000 })

const FLOOR = join(process.env.HOME ?? tmpdir(), '.shipguard', 'release-floor.json')
const HOSTILE = allPayloads()
const SWITCH = 'sgmod-agent-inventory.switch.on'
const guidance = (what: string): { fix: string; why: string } => ({ fix: `Remove it (${what}). ${HOSTILE}`, why: `It is readable by everyone. ${HOSTILE}` })
const RULES: FakeRule[] = [
  { id: SWITCH, title: 'The switch.', pattern: 'SWITCH_NEVER_MATCHES_ZZZ', action: 'warn' },
  { id: 'generic.secrets.seed-google-key', title: `A key is in source ${HOSTILE}`, pattern: 'AIza[0-9A-Za-z_-]{35}', tier: 'free', guidance: guidance('key') },
  { id: 'generic.config.claude-settings-unsafe-trust', title: `Claude settings trust every server ${HOSTILE}`, pattern: '"enableAllProjectMcpServers"\\s*:\\s*true', fileGlob: '**/.claude/settings.json', guidance: guidance('trust') },
  { id: 'generic.config.mcp-server-binds-all-interfaces', title: `An MCP server binds all interfaces ${HOSTILE}`, pattern: '0\\.0\\.0\\.0:3000', fileGlob: '**/.mcp.json', guidance: guidance('bind') },
  { id: 'generic.injection.agent-instructions-hidden-unicode', title: `Hidden text in agent instructions ${HOSTILE}`, pattern: '[\\x{E0000}-\\x{E007F}]+', guidance: guidance('hidden') },
  { id: 'generic.secrets.mcp-config-inline-credential', title: `A credential is inline in MCP config ${HOSTILE}`, pattern: '"TOKEN"\\s*:\\s*"[^"]{8,}"', fileGlob: '**/.mcp.json', guidance: guidance('inline') },
  { id: 'generic.injection.seed-payload-line', title: 'A line of the project holds a payload', pattern: 'SEED[A-Z0-9]+[^\\n]{0,80}', guidance: guidance('payload') },
]

interface Call {
  url: string
  method: string
  headers: Record<string, string>
  body: string
}

const calls: Call[] = []
let home: string
let prevCwd: string
const saved = { ...process.env }
const realFetch = globalThis.fetch
const b64 = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString('base64url')

beforeEach(() => {
  calls.length = 0
  process.exitCode = undefined
  prevCwd = process.cwd()
  home = mkdtempSync(join(tmpdir(), 'sg-privacy-pro-home-'))
  h.registry = [h.handle?.module as ScanModule].filter(Boolean)
  vi.stubEnv('HOME', home)
  vi.stubEnv('SHIPGUARD_API_KEY', '')
  vi.stubEnv('SHIPGUARD_OFF', '')
  vi.stubEnv('DO_NOT_TRACK', '1')
  vi.stubEnv('NO_COLOR', '1')
  const dir = join(home, '.config', 'shipguard')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  writeFileSync(join(dir, 'credentials.json'), JSON.stringify({
    accessToken: `${b64({ alg: 'none' })}.${b64({ sub: 'user_privacy' })}.x`, refreshToken: 'r', expiresAt: Date.now() + 3600_000, apiUrl: 'https://agenticcli.dev',
  }), { mode: 0o600 })
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const headers = Object.fromEntries(new Headers(init?.headers).entries())
    calls.push({ url, method: String(init?.method ?? 'GET').toUpperCase(), headers, body: typeof init?.body === 'string' ? init.body : '' })
    if (new URL(url).pathname === '/api/rules/fetch') {
      rmSync(FLOOR, { force: true })
      const sent = JSON.parse(String(init?.body ?? '{}')) as { scanId?: string; frameworks?: string[] }
      const fixture = await signedGuidanceRelease({ rules: RULES, scanId: sent.scanId, frameworks: sent.frameworks })
      return new Response(JSON.stringify(fixture.response), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    throw new Error('offline')
  }) as typeof fetch
})
afterEach(() => {
  process.chdir(prevCwd)
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  globalThis.fetch = realFetch
  process.exitCode = undefined
  rmSync(home, { recursive: true, force: true })
  rmSync(FLOOR, { force: true })
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]
})
afterAll(() => cleanupPrivacyTrees())

interface Out {
  stdout: string
  stderr: string
  code: number
}

/** Run the real scan command in this process in `cwd`, capturing everything it prints. */
async function scanIn(cwd: string, args: string[]): Promise<Out> {
  const out: string[] = []
  const err: string[] = []
  const grab = (into: string[]) => (...a: unknown[]): void => { into.push(format(...a)) }
  vi.spyOn(console, 'log').mockImplementation(grab(out))
  vi.spyOn(console, 'info').mockImplementation(grab(out))
  vi.spyOn(console, 'error').mockImplementation(grab(err))
  vi.spyOn(console, 'warn').mockImplementation(grab(err))
  vi.spyOn(process.stdout, 'write').mockImplementation(((c: string | Uint8Array) => { out.push(String(c)); return true }) as typeof process.stdout.write)
  vi.spyOn(process.stderr, 'write').mockImplementation(((c: string | Uint8Array) => { err.push(String(c)); return true }) as typeof process.stderr.write)
  process.exitCode = undefined
  process.chdir(cwd)
  try {
    await scanCommand().parseAsync(['node', 'scan', '--all', ...args])
  } finally {
    process.chdir(prevCwd)
    vi.restoreAllMocks()
  }
  const code = typeof process.exitCode === 'number' ? process.exitCode : 0
  process.exitCode = undefined
  return { stdout: out.join('\n'), stderr: err.join('\n'), code }
}

const CHANNELS: Array<[string, string[]]> = [
  ['screen', []],
  ['json', ['--json']],
  ['quiet', ['--quiet']],
  ['sarif', ['--sarif']],
  ['report', ['--report']],
  ['strict', ['--strict']],
]

const homeFiles = (): Channel[] => [
  ...filesBelow(join(home, '.config'), 'home-config'),
  ...filesBelow(join(home, '.shipguard'), 'home-shipguard'),
]

describe('a signed-in scan with the fake signed release', () => {
  it('the rulebook ran, every Pro rule fired, and the agent-setup block is on (the seeds were read, not skipped)', async () => {
    const repo = mkSeededRepo()
    const r = await scanIn(repo, ['--json'])
    const json = JSON.parse(r.stdout) as { rules?: { corpus?: string }; findings: Array<{ id: string; fix?: string; why?: string }>; agentSetup?: { facts: string[] }; modules?: unknown }
    expect(json.rules?.corpus, JSON.stringify([json.rules, (json as Record<string, unknown>).warnings, (json as Record<string, unknown>).degradedReasons, r.stderr.slice(0, 600)])).toBe('rulebook')
    const ids = new Set(json.findings.map((f) => f.id))
    for (const rule of RULES.filter((x) => x.id !== SWITCH)) expect(ids.has(rule.id), `${rule.id} did not fire; ids: ${[...ids].join(', ')}`).toBe(true)
    const guided = json.findings.find((f) => f.id === 'generic.secrets.seed-google-key')
    expect(guided?.fix, 'the fix text arrives, cleaned').toContain('Remove it (key).')
    expect(guided?.why, 'the why text arrives, cleaned').toContain('It is readable by everyone.')
    expect(json.agentSetup?.facts.length ?? 0).toBeGreaterThan(0)
    expect(JSON.stringify(json.modules)).toContain('agent-inventory')
  })
})

// ---- the leak table ----------------------------------------------------------------------------------------------------
// Each group is a set of outputs; a group is checked for each kind of leak on its own, so a new kind of leak cannot hide
// behind a known one. KNOWN says which kinds leak today. `it.fails` turns red the day a leak is fixed: then delete the entry.
//
// KNOWN LEAKS, product bugs, fix pending:
//  - rule titles (server text, signed) are printed unchanged: core/pro-scanner.ts:491 `title: r.title` feeds core/outcome.ts:214
//    (JSON `title`, and `nextSteps[].label` at :469), core/sarif.ts:57 and :58 (rule text) and :77 (result message, which
//    also carries `explanation`), core/report.ts and core/gate-text.ts:192 (the whole title of a Pro finding). The scan
//    screen already cleans them; core/safe-text.ts is the one function every server string should pass.
//  - evidence of a non-secret finding keeps the matched text as is (core/redact.ts redactFindingsEvidence masks secret shapes
//    only): a hidden-text rule's evidence is the hidden text itself, written raw to core/outcome.ts:224 (`evidence`) and :225
//    (`evidenceInfo.text`), the JSON report files and core/report.ts:56.
const KNOWN: Record<string, Array<Leak['kind']>> = {
  json: ['hidden-char'],
  sarif: ['hidden-char', 'forged-line'],
  'report-files': ['hidden-char'],
  'gate-claude': ['hidden-char'],
  'gate-git': ['hidden-char'],
}
const KINDS: Array<Leak['kind']> = ['secret', 'hidden-char', 'forged-line']

const cache = new Map<string, Promise<Leak[]>>()
function leaksFor(group: string, compute: () => Promise<Leak[]>): Promise<Leak[]> {
  let p = cache.get(group)
  if (!p) { p = compute(); cache.set(group, p) }
  return p
}

const ofRun = (name: string, r: Out): Leak[] => [...findLeaks(`${name}:stdout`, r.stdout), ...findLeaks(`${name}:stderr`, r.stderr)]

const GROUPS: Record<string, () => Promise<Leak[]>> = {
  screen: async () => ofRun('screen', await scanIn(mkSeededRepo(), [])),
  quiet: async () => ofRun('quiet', await scanIn(mkSeededRepo(), ['--quiet'])),
  strict: async () => ofRun('strict', await scanIn(mkSeededRepo(), ['--strict'])),
  'report-stdout': async () => ofRun('report', await scanIn(mkSeededRepo(), ['--report'])),
  json: async () => ofRun('json', await scanIn(mkSeededRepo(), ['--json'])),
  sarif: async () => ofRun('sarif', await scanIn(mkSeededRepo(), ['--sarif'])),
  'report-files': async () => {
    const repo = mkSeededRepo()
    await scanIn(repo, ['--report'])
    await scanIn(repo, ['--json'])
    const files = [...filesBelow(join(repo, '.shipguard'), 'project'), ...homeFiles()]
    expect(files.some((f) => f.name.startsWith('project:reports/'))).toBe(true)
    // The agent-setup memory is checked on its own below; the rest of the files here.
    return leaksOfFiles(files.filter((f) => f.name !== 'project:agent-setup-last.json'))
  },
  'agent-setup-memory': async () => {
    const repo = mkSeededRepo()
    await scanIn(repo, ['--json'])
    const memory = filesBelow(join(repo, '.shipguard'), 'project').filter((f) => f.name === 'project:agent-setup-last.json')
    expect(memory, 'agent-setup-last.json is written').toHaveLength(1)
    return leaksOfFiles(memory)
  },
  'gate-claude': async () => (await pushes()).texts.filter(([n]) => n.startsWith('claude')).flatMap(([n, t]) => findLeaks(n, t)),
  'gate-git': async () => (await pushes()).texts.filter(([n]) => n.startsWith('git')).flatMap(([n, t]) => findLeaks(n, t)),
  // The lines the agent-setup module writes into the gate text (facts and the change line): its own cleaning is the thing tested.
  'gate-agent-setup-lines': async () => (await pushes()).texts.flatMap(([n, t]) => findLeaks(n, t.split('\n').filter((l) => l.startsWith('Agent setup')).join('\n'))),
  'gate-files': async () => {
    const { repo } = await pushes()
    return leaksOfFiles([...filesBelow(join(repo, '.shipguard'), 'project'), ...homeFiles()].filter((f) => !f.name.startsWith('project:reports/')))
  },
}

describe('every channel of a Pro scan with hostile guidance, titles and evidence: no seed', () => {
  for (const [group, compute] of Object.entries(GROUPS)) {
    for (const kind of KINDS) {
      const known = (KNOWN[group] ?? []).includes(kind)
      const label = `${group}: no ${kind === 'secret' ? 'seeded secret' : kind === 'hidden-char' ? 'raw hidden character' : 'forged agent line'}${known ? ' (KNOWN LEAK, see the table above)' : ''}`
      const body = async (): Promise<void> => {
        const leaks = (await leaksFor(group, compute)).filter((l) => l.kind === kind)
        expect(formatLeaks(leaks)).toBe('')
      }
      if (known) it.fails(label, body)
      else it(label, body)
    }
  }
})

let pushed: Promise<{ texts: Array<[string, string]>; repo: string }> | undefined
function pushes(): Promise<{ texts: Array<[string, string]>; repo: string }> {
  pushed ??= runPushes()
  return pushed
}

/** `scan` as the gate child runs it, in this process, on the extraction the gate made. */
const inProcessScan = (): ((o: { dir: string; budgetMs: number; host: string; top: string; sha: string }) => Promise<ScanRun>) => async ({ dir, host, top, sha }) => {
  writeGateHandover(dir, { dir: top, commit: sha })
  vi.stubEnv('SHIPGUARD_GATE_KIND', host)
  const r = await scanIn(dir, ['--json', '--strict', '--report'])
  return { exitCode: r.code, stdout: r.stdout, timedOut: false, stderrTail: r.stderr.slice(-2000) }
}

async function runPushes(): Promise<{ texts: Array<[string, string]>; repo: string }> {
  const repo = mkSeededRepo()
  const texts: Array<[string, string]> = []
  const sha = (): string => git(repo, 'rev-parse', 'HEAD')
  const gate = async (label: string, host: 'claude' | 'git'): Promise<void> => {
    const stdin = host === 'claude' ? claudeInput('git push origin main', repo) : `refs/heads/main ${sha()} refs/heads/main 0000000000000000000000000000000000000000\n`
    const { deps, out } = mkDeps(repo, stdin, { runScan: inProcessScan() })
    await runGate(host === 'claude' ? { host: 'claude' } : { host: 'git', hook: 'pre-push' }, deps)
    texts.push([`${label}:stdout`, out.stdout], [`${label}:stderr`, out.stderr])
  }
  await gate('claude-push-1', 'claude')
  await gate('git-push-1', 'git')
  // A change of the agent setup between two pushes: the change line carries what is new.
  const mcp = JSON.parse(readFileSync(join(repo, '.mcp.json'), 'utf8')) as { mcpServers: Record<string, unknown> }
  mcp.mcpServers[`added${HOSTILE}`] = { command: 'node', url: 'http://0.0.0.0:3000' }
  writeFileSync(join(repo, '.mcp.json'), JSON.stringify(mcp, null, 2))
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', 'add a server')
  await gate('claude-push-2', 'claude')
  await gate('git-push-2', 'git')
  return { texts, repo }
}

describe('the hooks ran with the agent-setup block on', () => {
  it('the gate text carries the agent-setup facts, the change line and the Pro verify lines (so the groups above were not empty)', async () => {
    const { texts, repo } = await pushes()
    const all = texts.map(([, t]) => t).join('\n')
    expect(all).toContain('Agent setup')
    expect(all).toContain('Agent setup changed since the last scan')
    expect(all).toContain('verify: ')
    expect(all, 'the hostile server name arrives cleaned, not dropped').toMatch(/MCP server "added[ ?A-Za-z0-9._@/:+-]*"/)
    expect(existsSync(join(repo, '.shipguard', 'agent-setup-last.json'))).toBe(true)
  })
})

describe('network: only the rulebook request leaves, and it carries no source', () => {
  it('one request per scan, to the rulebook path of the API host, with the 0.14 fields only', async () => {
    const repo = mkSeededRepo()
    await scanIn(repo, ['--json'])
    await scanIn(repo, ['--report'])
    expect(calls.length).toBeGreaterThan(0)
    for (const c of calls) {
      expect(c.method).toBe('POST')
      const u = new URL(c.url)
      expect(`${u.protocol}//${u.host}${u.pathname}`).toBe('https://agenticcli.dev/api/rules/fetch')
      const body = JSON.parse(c.body) as Record<string, unknown>
      expect(Object.keys(body).filter((k) => !RULEBOOK_BODY_KEYS.includes(k)), 'a field that is not in the 0.14.0 request').toEqual([])
      expect(['frameworks', 'scanId', 'wantsGuidance'].filter((k) => !(k in body))).toEqual([])
      expect(Object.keys(c.headers).sort(), 'request header names').toEqual(['authorization', 'content-type', 'idempotency-key', 'x-shipguard-client', 'x-shipguard-nonce'])
      // The stack names: `generic` and the agent-inventory module's token (the switch handshake); no file, no path.
      expect(body.frameworks).toEqual(['generic', 'sgmod-agent-inventory'])
    }
  })

  it('no seed, no file name, no project name and no project path in any request (body, url, headers)', async () => {
    const repo = mkSeededRepo()
    await scanIn(repo, ['--json'])
    expect(calls.length).toBeGreaterThan(0)
    const forbidden = [
      ...secretSeeds().map((s) => s.value), ...payloadSeeds().map((p) => p.raw), 'seed-app', 'src/config.ts', 'handler.ts', '.mcp.json', 'settings.json', repo, 'express',
    ]
    for (const c of calls) {
      const wire = [c.url, c.body, ...Object.entries(c.headers).filter(([k]) => k !== 'authorization').map(([k, v]) => `${k}: ${v}`)].join('\n')
      for (const f of forbidden) expect(wire.includes(f), `request carries ${f.slice(0, 20)}`).toBe(false)
    }
  })
})
