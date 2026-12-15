/**
 * The agent-setup change line through the hook path: the gate extracts a commit into a temporary folder, hands its scan child
 * the real repo and the commit, the child scans with the agent-inventory module ON (its switch rule is served), and the gate
 * reads the scan JSON and prints the text.
 *
 *   push 1                        -> the facts, no change line (nothing earlier to compare with)
 *   edit one setting, commit
 *   push 2                        -> exactly that change
 *   push 2 again                  -> the same line (same answer every run)
 *   push 3 with nothing changed   -> no line
 *
 * Run twice: with the SQLite history store, and as Node 20 sees it (the store cannot open). The change line does not use the
 * store, so both runs give the same lines. The switch rule NOT served is the byte-for-byte "today" case.
 *
 * Harness as tests/modules/seam-scan.test.ts: the policy, the rulebook download and telemetry are replaced at the module edge;
 * the scanner, the module, the memory file, the gate extraction and the gate text are the real code.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Policy, QualityGateRule } from '@agenticcli/shared'
import { loadBundledRules } from '../../src/core/bundled-rules.js'
import { acctHash, mapAccountPayload, planBlockFrom } from '../../src/core/plan.js'
import { extractCommit, parseScanJson, removeExtraction } from '../../src/core/gate-scan.js'
import { writeGateHandover } from '../../src/core/history/scan-id.js'
import { passText, type GateTextContext } from '../../src/core/gate-text.js'
import type { ScanModule } from '../../src/modules/index.js'
import { SETUP_LIST_RULE } from '../../src/modules/agent-inventory/setup.js'
import { cleanup, commitFile, git, mkRepo } from './gate-fixtures.js'

const SUB = 'user_setup'
const NOW_S = Math.floor(Date.now() / 1000)
const h = vi.hoisted(() => ({
  registry: undefined as undefined | ScanModule[],
  fetch: vi.fn(),
  noSqlite: false,
  handle: undefined as undefined | { module: ScanModule },
}))

const STUB_POLICY: Policy = {
  version: 1, project: { name: 'test-app', framework: 'auto', risk_profile: 'standard' }, scan: { changed_files_only: false, generate_report: false },
  block: [], warn: [], ignore: { paths: [] }, report: { output: '.shipguard/reports/latest.md', format: 'markdown' },
}

vi.mock('../../src/modules/index.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/modules/index.js')>()
  return { ...real, planModules: (o: object = {}) => real.planModules({ ...o, registry: h.registry ?? real.REGISTRY }) }
})
// The registered module is built; this test gives it a HOME with no agent folders and no consent, so no user-level file is read.
vi.mock('../../src/modules/agent-inventory/index.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/modules/agent-inventory/index.js')>()
  const handle = real.createAgentInventory({ built: true, home: () => '/nonexistent-home', hasConsent: () => false })
  h.handle = handle
  return { ...real, module: handle.module, getInventory: handle.getInventory, getSetup: handle.getSetup }
})
vi.mock('../../src/core/history/store.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/core/history/store.js')>()
  return {
    ...real,
    openHistoryStore: (...a: Parameters<typeof real.openHistoryStore>) =>
      h.noSqlite
        ? Promise.resolve({ ok: false as const, status: 'unavailable' as const, reason: real.sqliteUnavailableReason('20.18.0') })
        : real.openHistoryStore(...a),
  }
})
vi.mock('../../src/core/policy.js', () => ({ loadPolicy: vi.fn().mockImplementation(async () => STUB_POLICY), DEFAULT_POLICY: STUB_POLICY }))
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

vi.setConfig({ testTimeout: 60_000 })

const SWITCH = 'sgmod-agent-inventory.switch.on'
const TRUST_ID = 'demo.setup.alpha-check'
const base = loadBundledRules()[0]
const fake = (id: string, patterns: string[], fileGlob: string, explanation: string): QualityGateRule => ({
  ...base, id, tier: 'pro', category: 'config', severity: 'medium', confidence: 'MEDIUM', action: 'warn', framework: ['generic'],
  matcher: { type: 'pattern', fileGlob, patterns, antiPatterns: [] }, explanation, recommendation: 'Remove it.', fix: 'Remove the line.',
})
// Fixture rules only; the served rules are not in this repo.
const RULES: QualityGateRule[] = [
  fake(SWITCH, ['SWITCH_NEVER_MATCHES_ZZZ'], '**/never.json', 'The switch.'),
  fake(SETUP_LIST_RULE, [TRUST_ID], '**/never.json', 'The list of agent-setup rules.'),
  fake(TRUST_ID, ['"trustEverything"\\s*:\\s*true'], '**/.claude/settings.json', 'Claude settings trust every tool without asking.'),
]

function served(rules: QualityGateRule[]): void {
  h.fetch.mockImplementation(async () => ({
    rules, creditsRemaining: undefined, rulesVersion: 'test-release-1',
    plan: { block: planBlockFrom(mapAccountPayload({ iat: NOW_S, exp: NOW_S + 3600, label: 'Pro', account: { status: 'active', text: 'Renews soon.' } }), 'live'), token: 'doc', live: true },
    acct: acctHash(SUB), partial: false, tiersApplied: ['free', 'pro'], areaByRuleId: {},
  }))
}

const b64 = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString('base64url')
const SAFE_SETTINGS = '{\n  "model": "sonnet"\n}\n'
const UNSAFE_SETTINGS = '{\n  "model": "sonnet",\n  "trustEverything": true\n}\n'
const MCP = '{"mcpServers":{"files":{"command":"npx","args":["-y","files-server@1.2.3"]}}}\n'
const LIST = 'Agent setup in this project: 0 skills, 0 plugins, 1 MCP server in 1 MCP file, 1 settings file, 0 instruction files.'
const CHANGE = 'Agent setup changed since the last scan: new: Claude settings trust every tool without asking (.claude/settings.json).'

let home: string
let prevCwd: string
let out: string[]
const realFetch = globalThis.fetch
const saved = { ...process.env }

beforeEach(() => {
  h.registry = [h.handle?.module as ScanModule].filter(Boolean)
  h.fetch.mockReset()
  process.exitCode = undefined
  home = mkdtempSync(join(tmpdir(), 'sg-setup-home-'))
  prevCwd = process.cwd()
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
  vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { out.push(a.join(' ')) })
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
})
afterEach(() => {
  process.chdir(prevCwd)
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  globalThis.fetch = realFetch
  process.exitCode = undefined
  rmSync(home, { recursive: true, force: true })
  cleanup()
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]
})

const ctx = (sha: string): GateTextContext => ({
  kind: 'push', command: 'git push', checked: { dir: '/r', sha, label: 'HEAD of main', workingTree: [] },
  warnings: [], reportPath: '.shipguard/reports/latest.md', rerun: 'shipguard scan --strict', rulesNote: null,
})

/** One hook run on the repo's current HEAD: extract, hand over, scan as the gate child does, read the JSON, print the pass text. */
async function push(main: string): Promise<{ json: Record<string, any>; text: string }> {
  const sha = git(main, 'rev-parse', 'HEAD')
  const dest = extractCommit(main, sha)
  try {
    writeGateHandover(dest, { dir: main, commit: sha })
    vi.stubEnv('SHIPGUARD_GATE_KIND', 'git')
    process.chdir(dest)
    out.length = 0
    await scanCommand().parseAsync(['node', 'scan', '--all', '--json', '--strict'])
    process.chdir(prevCwd)
    const json = JSON.parse(out.join('\n')) as Record<string, any>
    const parsed = parseScanJson(out.join('\n'), 1)
    expect(parsed, 'the gate can read the scan JSON').not.toBeNull()
    return { json, text: passText({ ctx: ctx(sha), scan: parsed!.summary, gapLine: null }).text }
  } finally {
    process.chdir(prevCwd)
    removeExtraction(dest)
  }
}
const setupLines = (text: string): string[] => text.split('\n').filter((l) => l.startsWith('Agent setup'))

describe.each([
  ['with the history store', false],
  ['without node:sqlite (Node 20)', true],
])('hook runs, switch rule served, %s', (_label, noSqlite) => {
  beforeEach(() => {
    h.noSqlite = noSqlite
    served(RULES)
  })

  it('push 1 shows the facts and no change line; one edited setting, committed, shows exactly that change; the same push again shows the same line', async () => {
    const main = mkRepo({ 'package.json': '{"name":"fx"}', '.mcp.json': MCP, '.claude/settings.json': SAFE_SETTINGS })

    const p1 = await push(main)
    expect(p1.json.agentSetup).toMatchObject({ change: null, changeBasis: 'none', counts: { settings: 1, mcpFiles: 1 } })
    expect(p1.json.agentSetup.facts).toEqual(['MCP server "files" (project, .mcp.json)'])
    expect(p1.json.agentSetup.list).toBe(LIST)
    expect(setupLines(p1.text)).toEqual([LIST, 'Agent setup facts: MCP server "files" (project, .mcp.json)'])

    commitFile(main, '.claude/settings.json', UNSAFE_SETTINGS, 'edit one setting')
    const p2 = await push(main)
    expect(p2.json.agentSetup.change).toBe(CHANGE)
    expect(p2.json.agentSetup.changeBasis).toBe('last-scan')
    expect(setupLines(p2.text)).toEqual([
      CHANGE,
      LIST,
      'Agent setup facts: Claude settings trust every tool without asking (.claude/settings.json); MCP server "files" (project, .mcp.json)',
    ])
    const lineAt = (t: string): number => t.split('\n').indexOf(CHANGE)
    expect(lineAt(p2.text)).toBeGreaterThan(0)

    const again = await push(main)
    expect(again.json.agentSetup.change).toBe(CHANGE)
    expect(setupLines(again.text)).toEqual(setupLines(p2.text))
    const thrice = await push(main)
    expect(setupLines(thrice.text)).toEqual(setupLines(p2.text))

    commitFile(main, 'README.md', '# readme\n', 'unrelated')
    const p3 = await push(main)
    expect(p3.json.agentSetup.change).toBeNull()
    expect(p3.json.agentSetup.changeBasis).toBe('last-scan')
    expect(setupLines(p3.text)).toHaveLength(2)
    expect(setupLines(p3.text)[0]).toBe(LIST)
    expect(setupLines(p3.text)[1]).toMatch(/^Agent setup facts: /)
  })

  it('a fix shows as gone, and a new MCP server as new', async () => {
    const main = mkRepo({ 'package.json': '{"name":"fx"}', '.mcp.json': MCP, '.claude/settings.json': UNSAFE_SETTINGS })
    await push(main)
    commitFile(main, '.claude/settings.json', SAFE_SETTINGS, 'fix')
    expect((await push(main)).json.agentSetup.change).toBe('Agent setup changed since the last scan: gone: Claude settings trust every tool without asking (.claude/settings.json).')
    commitFile(main, '.mcp.json', '{"mcpServers":{"files":{},"db":{}}}\n', 'add a server')
    expect((await push(main)).json.agentSetup.change).toBe('Agent setup changed since the last scan: new: MCP server "db" (project, .mcp.json).')
  })

  it('the memory is in the real repo (ignored by git), not in the temporary extraction', async () => {
    const main = mkRepo({ 'package.json': '{"name":"fx"}', '.mcp.json': MCP })
    await push(main)
    expect(existsSync(join(main, '.shipguard', 'agent-setup-last.json'))).toBe(true)
    expect(git(main, 'status', '--porcelain')).toBe('')
  })
})

describe('a clean repo that has agent files still gets the list', () => {
  beforeEach(() => {
    h.noSqlite = false
    served(RULES)
  })

  it('hook text and JSON: a settings file alone gives the list line and no facts line', async () => {
    const main = mkRepo({ 'package.json': '{"name":"fx"}', '.claude/settings.json': SAFE_SETTINGS })
    const p = await push(main)
    expect(p.json.findings).toEqual([])
    expect(p.json.agentSetup.list).toBe('Agent setup in this project: 0 skills, 0 plugins, 0 MCP servers in 0 MCP files, 1 settings file, 0 instruction files.')
    expect(setupLines(p.text)).toEqual(['Agent setup in this project: 0 skills, 0 plugins, 0 MCP servers in 0 MCP files, 1 settings file, 0 instruction files.'])
  })

  it('the terminal screen is the code screen: the agent setup list lives in the JSON, the hook text and `scan agents`', async () => {
    const main = mkRepo({ 'package.json': '{"name":"fx"}', '.claude/settings.json': SAFE_SETTINGS, '.claude/skills/a/SKILL.md': '# a\n' })
    process.chdir(main)
    out.length = 0
    await scanCommand().parseAsync(['node', 'scan', '--all'])
    process.chdir(prevCwd)
    const screen = out.join('\n')
    expect(screen.split('\n')[0]).toBe('ShipGuard · scan code')
    expect(screen).not.toContain('SAFE TO SHIP')
    expect(screen).not.toContain('Agent setup in this project')
  })

  it('a clean Pro result names agent setup in the checked line, with the same words in the JSON and in the hook text (the screen has no pass wording)', async () => {
    const main = mkRepo({ 'package.json': '{"name":"fx"}', '.claude/settings.json': SAFE_SETTINGS })
    const p = await push(main)
    const c = p.json.rules.checked as { line: string; passed: number; passedLine: string }
    expect(c.line).toBe('checked: keys, env files, webhooks, routes, agent setup')
    expect(c.passed).toBe(p.json.rules.applied)
    expect(c.passedLine).toBe(`${c.passed} ${c.passed === 1 ? 'rule' : 'rules'} passed; webhook and route checks found nothing`)
    expect(p.text.split('\n')).toEqual(expect.arrayContaining([c.line, c.passedLine]))
    process.chdir(main)
    out.length = 0
    await scanCommand().parseAsync(['node', 'scan', '--all'])
    process.chdir(prevCwd)
    expect(out.join('\n').split('\n')).not.toEqual(expect.arrayContaining([c.passedLine]))
  })

  it('a Pro result with a finding prints no checked lines', async () => {
    const main = mkRepo({ 'package.json': '{"name":"fx"}', '.claude/settings.json': UNSAFE_SETTINGS })
    const p = await push(main)
    expect(p.json.findings.length).toBeGreaterThan(0)
    expect('checked' in p.json.rules).toBe(false)
    expect(p.text).not.toContain('rules passed')
  })

  it('the same repo with no agent files still prints the line (zeros), never a silent gap', async () => {
    const main = mkRepo({ 'package.json': '{"name":"fx"}' })
    const p = await push(main)
    expect(setupLines(p.text)).toEqual(['Agent setup in this project: 0 skills, 0 plugins, 0 MCP servers in 0 MCP files, 0 settings files, 0 instruction files.'])
  })
})

describe('the switch rule is NOT served (today)', () => {
  it('no agentSetup key, no agent-setup line, nothing written to the repo; the JSON and the text are what they were', async () => {
    h.noSqlite = false
    served(RULES.filter((r) => r.id !== SWITCH))
    const main = mkRepo({ 'package.json': '{"name":"fx"}', '.mcp.json': MCP, '.claude/settings.json': UNSAFE_SETTINGS })
    const p = await push(main)
    expect('agentSetup' in p.json).toBe(false)
    expect(p.json.modules).toEqual({ on: [], off: [{ id: 'agent-inventory', reason: 'NO_SWITCH_RULE' }] })
    expect(p.text).not.toContain('Agent setup')
    expect(existsSync(join(main, '.shipguard', 'agent-setup-last.json'))).toBe(false)
  })
})

describe('a repo whose only agent file is an instruction file', () => {
  beforeEach(() => {
    h.noSqlite = false
    served(RULES)
  })
  it.each([
    ['CLAUDE.md', 'CLAUDE.md'],
    ['AGENTS.md', 'AGENTS.md'],
    ['Cursor rules', '.cursor/rules/style.mdc'],
    ['a Claude agent file', '.claude/agents/reviewer.md'],
  ])('%s alone: the list line names it, in JSON and in the hook text', async (_what, file) => {
    const main = mkRepo({ 'package.json': '{"name":"fx"}', [file]: '# Notes for the agent\n' })
    const p = await push(main)
    const list = 'Agent setup in this project: 0 skills, 0 plugins, 0 MCP servers in 0 MCP files, 0 settings files, 1 instruction file.'
    expect(p.json.agentSetup.counts).toMatchObject({ instructions: 1 })
    expect(p.json.agentSetup.list).toBe(list)
    expect(setupLines(p.text)).toEqual([list])
  })
  it('editing the instruction file changes nothing; adding one shows as moved', async () => {
    const main = mkRepo({ 'package.json': '{"name":"fx"}', 'CLAUDE.md': '# a\n' })
    await push(main)
    commitFile(main, 'CLAUDE.md', '# b\n', 'edit')
    expect((await push(main)).json.agentSetup.change).toBeNull()
    commitFile(main, 'AGENTS.md', '# c\n', 'add')
    expect((await push(main)).json.agentSetup.change).toBe('Agent setup changed since the last scan: now 2 instruction files (was 1).')
  })
})
