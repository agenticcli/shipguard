/**
 * The machine check: after one recorded consent, Free reads a short FIXED list of agent settings files and reports setting names
 * and file paths (never values). No consent = no read (fs spy). Only the listed files are opened. A symlink is refused. Nothing is sent.
 */
import { existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hasConsent, hasDeclined } from '../../../src/modules/consent.js'
import { readMachineSettings, runMachine } from '../../../src/modules/agent-inventory/machine.js'
import { FAKE_GH_TOKEN, put, putAll, tmp } from './fixtures.js'

/** A made-up inline credential, built at run time (no secret-shaped literal in the file). */
const FAKE_PASSWORD = 'k3J9-' + 'qZ8w'.repeat(5)

const reads = vi.hoisted(() => ({ paths: [] as string[] }))
vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>()
  const spy = <F extends (...a: never[]) => unknown>(fn: F): F => ((...a: unknown[]) => {
    if (typeof a[0] === 'string') reads.paths.push(a[0])
    return (fn as (...b: unknown[]) => unknown)(...a)
  }) as unknown as F
  return {
    ...real,
    openSync: spy(real.openSync), lstatSync: spy(real.lstatSync), statSync: spy(real.statSync), readdirSync: spy(real.readdirSync),
    readFileSync: spy(real.readFileSync), existsSync: spy(real.existsSync), opendirSync: spy(real.opendirSync), accessSync: spy(real.accessSync),
  }
})

let home: string
let outside: string
let cfg: string
let managedDir: string
let managed: string
beforeEach(() => {
  home = tmp('home')
  outside = tmp('outside')
  cfg = tmp('cfg')
  managedDir = tmp('managed')
  managed = join(managedDir, 'managed-settings.json')
  reads.paths.length = 0
})
afterEach(() => {
  vi.unstubAllEnvs()
  for (const d of [home, outside, cfg, managedDir]) rmSync(d, { recursive: true, force: true })
})

const yes = { dir: '', isTerminal: () => true, ask: async () => true }
const consentDeps = (over: object = {}) => ({ ...yes, dir: cfg, ...over })
const base = () => ({ home, managedPath: managed, consent: consentDeps() })
/** Every path the code touched, minus the consent folder (the consent file itself is read to decide). */
const touched = (): string[] => reads.paths.filter((p) => !p.startsWith(cfg))

const BAD_CLAUDE = JSON.stringify({
  permissions: { defaultMode: 'bypassPermissions', allow: ['Bash(*)'] },
  sandbox: { enabled: false },
  enableAllProjectMcpServers: true,
  apiKeyHelper: `echo ${FAKE_GH_TOKEN}`,
  env: { ANTHROPIC_API_KEY: FAKE_GH_TOKEN, ANTHROPIC_BASE_URL: 'https://proxy.example/v1' },
})
const BAD_CODEX = 'approval_policy = "never"\nsandbox_mode = "danger-full-access"\n'
const BAD_MCP = JSON.stringify({
  mcpServers: {
    pkg: { command: 'npx', args: ['-y', 'some-mcp-server'] },
    db: { command: 'node', args: ['server.js'], env: { API_KEY: FAKE_PASSWORD } },
    web: { command: 'node', args: ['server.js', '--host', '0.0.0.0'] },
  },
})

describe('no consent: nothing is read', () => {
  it('a run without a terminal and without a consent touches no file outside the consent folder', async () => {
    putAll(home, { '.claude/settings.json': BAD_CLAUDE, '.codex/config.toml': BAD_CODEX, '.cursor/mcp.json': BAD_MCP })
    put(managedDir, 'managed-settings.json', BAD_CLAUDE)
    const r = await runMachine({ ...base(), interactive: false, consent: consentDeps({ isTerminal: () => false }) })
    expect(r.report).toMatchObject({ consent: false, checked: false, facts: [], files: [] })
    expect(r.report.next).toContain('shipguard scan --machine')
    expect(touched()).toEqual([])
    expect(hasConsent('machine-settings-read', { dir: cfg })).toBe(false)
  })

  it('--machine without a terminal asks nothing, reads nothing and says why', async () => {
    putAll(home, { '.claude/settings.json': BAD_CLAUDE })
    const ask = vi.fn(async () => true)
    const r = await runMachine({ ...base(), flag: true, interactive: false, consent: consentDeps({ isTerminal: () => false, ask }) })
    expect(ask).not.toHaveBeenCalled()
    expect(r.report.consent).toBe(false)
    expect(r.notes.join(' ')).toContain('terminal')
    expect(touched()).toEqual([])
  })

  it('environment variables do not answer for the person', async () => {
    for (const n of ['SHIPGUARD_YES', 'SHIPGUARD_CONSENT', 'SHIPGUARD_MACHINE', 'YES', 'CI']) vi.stubEnv(n, '1')
    putAll(home, { '.claude/settings.json': BAD_CLAUDE })
    const r = await runMachine({ ...base(), interactive: true, consent: { dir: cfg } })
    expect(r.report.consent).toBe(false)
    expect(touched()).toEqual([])
  })

  it('a hand-written consent file is refused', async () => {
    mkdirSync(cfg, { recursive: true, mode: 0o700 })
    writeFileSync(join(cfg, 'consent.json'), JSON.stringify({ version: 1, grants: { 'machine-settings-read': { at: new Date().toISOString(), proof: 'a'.repeat(64) } } }), { mode: 0o600 })
    writeFileSync(join(cfg, 'consent.key'), 'b'.repeat(64) + '\n', { mode: 0o600 })
    putAll(home, { '.claude/settings.json': BAD_CLAUDE })
    const r = await runMachine({ ...base(), interactive: false })
    expect(r.report.consent).toBe(false)
    expect(touched()).toEqual([])
  })

  it('the consent for the other (project folder) question does not open this one', async () => {
    const { recordConsent } = await import('../../../src/modules/consent.js')
    expect((await recordConsent('user-level-read', consentDeps())).ok).toBe(true)
    putAll(home, { '.claude/settings.json': BAD_CLAUDE })
    reads.paths.length = 0
    const r = await runMachine({ ...base(), interactive: false })
    expect(r.report.consent).toBe(false)
    expect(touched()).toEqual([])
  })
})

describe('asking once', () => {
  it('a terminal run asks, stores the yes, reads, and the next run does not ask again', async () => {
    putAll(home, { '.claude/settings.json': BAD_CLAUDE })
    const ask = vi.fn(async () => true)
    const first = await runMachine({ ...base(), interactive: true, consent: consentDeps({ ask }) })
    expect(ask).toHaveBeenCalledTimes(1)
    expect(first.report).toMatchObject({ consent: true, checked: true, next: null })
    expect(hasConsent('machine-settings-read', { dir: cfg })).toBe(true)
    const second = await runMachine({ ...base(), interactive: true, consent: consentDeps({ ask }) })
    expect(ask).toHaveBeenCalledTimes(1)
    expect(second.report.checked).toBe(true)
  })

  it('a no is remembered: later runs do not ask and read nothing; --machine asks again', async () => {
    putAll(home, { '.claude/settings.json': BAD_CLAUDE })
    const no = vi.fn(async () => false)
    const a = await runMachine({ ...base(), interactive: true, consent: consentDeps({ ask: no }) })
    expect(a.report.consent).toBe(false)
    expect(hasDeclined('machine-settings-read', { dir: cfg })).toBe(true)
    await runMachine({ ...base(), interactive: true, consent: consentDeps({ ask: no }) })
    expect(no).toHaveBeenCalledTimes(1)
    expect(touched()).toEqual([])
    const yesAgain = vi.fn(async () => true)
    const b = await runMachine({ ...base(), flag: true, interactive: true, consent: consentDeps({ ask: yesAgain }) })
    expect(yesAgain).toHaveBeenCalledTimes(1)
    expect(b.report.checked).toBe(true)
    expect(hasDeclined('machine-settings-read', { dir: cfg })).toBe(false)
  })

  it('--no-machine removes a stored consent, reads nothing and is remembered', async () => {
    putAll(home, { '.claude/settings.json': BAD_CLAUDE })
    await runMachine({ ...base(), interactive: true })
    expect(hasConsent('machine-settings-read', { dir: cfg })).toBe(true)
    reads.paths.length = 0
    const ask = vi.fn(async () => true)
    const r = await runMachine({ ...base(), flag: false, interactive: true, consent: consentDeps({ ask }) })
    expect(ask).not.toHaveBeenCalled()
    expect(r.report).toMatchObject({ consent: false, checked: false, facts: [] })
    expect(hasConsent('machine-settings-read', { dir: cfg })).toBe(false)
    expect(hasDeclined('machine-settings-read', { dir: cfg })).toBe(true)
    expect(touched()).toEqual([])
  })
})

describe('a coding agent or safe mode is never asked', () => {
  it('--machine with an agent detected and a terminal asks nothing, records nothing and says a person must run it', async () => {
    putAll(home, { '.claude/settings.json': BAD_CLAUDE })
    const ask = vi.fn(async () => true)
    const r = await runMachine({ ...base(), flag: true, interactive: false, agent: true, consent: consentDeps({ isTerminal: () => true, ask }) })
    expect(ask).not.toHaveBeenCalled()
    expect(r.report).toMatchObject({ consent: false, checked: false, facts: [], files: [] })
    expect(r.notes).toHaveLength(1)
    expect(r.notes[0]).toContain('person')
    expect(r.notes[0]).toContain('`shipguard scan --machine`')
    expect(hasConsent('machine-settings-read', { dir: cfg })).toBe(false)
    expect(existsSync(join(cfg, 'consent.json'))).toBe(false)
    expect(existsSync(join(cfg, 'consent.key'))).toBe(false)
    expect(touched()).toEqual([])
  })

  it('an unprompted terminal run with an agent detected asks nothing', async () => {
    const ask = vi.fn(async () => true)
    const r = await runMachine({ ...base(), interactive: true, agent: true, consent: consentDeps({ ask }) })
    expect(ask).not.toHaveBeenCalled()
    expect(r.report.consent).toBe(false)
    expect(existsSync(join(cfg, 'consent.json'))).toBe(false)
  })

  it('safe mode asks nothing, even with --machine, and writes no consent file', async () => {
    putAll(home, { '.claude/settings.json': BAD_CLAUDE })
    const ask = vi.fn(async () => true)
    for (const flag of [true, undefined]) {
      const r = await runMachine({ ...base(), flag, interactive: true, safeMode: true, consent: consentDeps({ ask }) })
      expect(r.report).toMatchObject({ consent: false, checked: false, facts: [] })
    }
    expect(ask).not.toHaveBeenCalled()
    expect(existsSync(join(cfg, 'consent.json'))).toBe(false)
    expect(touched()).toEqual([])
  })

  it('a yes a person gave earlier keeps working when an agent runs the scan', async () => {
    putAll(home, { '.claude/settings.json': BAD_CLAUDE })
    await runMachine({ ...base(), flag: true, interactive: true })
    expect(hasConsent('machine-settings-read', { dir: cfg })).toBe(true)
    const ask = vi.fn(async () => true)
    const r = await runMachine({ ...base(), flag: true, interactive: false, agent: true, consent: consentDeps({ ask }) })
    expect(ask).not.toHaveBeenCalled()
    expect(r.report).toMatchObject({ consent: true, checked: true })
    expect(r.notes).toEqual([])
  })

  it('the scan command hands the agent and safe-mode state to the machine check', () => {
    const src = readFileSync(join(__dirname, '../../../src/commands/scan.ts'), 'utf8')
    expect(src).toMatch(/agent:\s*detectAgent\(\) !== 'none'/)
    expect(src).toMatch(/safeMode:\s*isSafeMode\(\)/)
  })
})

describe('with consent: only the fixed list is read', () => {
  it('opens the five named files and nothing else in the home folder', async () => {
    putAll(home, {
      '.claude/settings.json': '{}', '.claude/settings.local.json': BAD_CLAUDE, '.claude/skills/a/SKILL.md': '# a', '.claude/projects/p/chat.jsonl': 'x',
      '.codex/config.toml': '', '.codex/auth.json': '{"token":"x"}', '.cursor/mcp.json': '{}', '.cursor/hooks.json': '{}',
      '.claude.json': '{"mcpServers":{}}', '.npmrc': `//r/:_authToken=${FAKE_GH_TOKEN}`, '.ssh/id_ed25519': 'key', '.aws/credentials': 'k', '.bash_history': 'h',
    })
    put(managedDir, 'managed-settings.json', '{}')
    const r = await runMachine({ ...base(), interactive: true })
    expect(r.report.checked).toBe(true)
    const allowed = new Set([
      join(home, '.claude'), join(home, '.claude/settings.json'), join(home, '.codex'), join(home, '.codex/config.toml'),
      join(home, '.cursor'), join(home, '.cursor/mcp.json'), join(home, '.claude.json'), managedDir, managed,
    ])
    const extra = touched().filter((p) => !allowed.has(p))
    expect(extra).toEqual([])
    expect(r.report.files.sort()).toEqual(['~/.claude.json', '~/.claude/settings.json', '~/.codex/config.toml', '~/.cursor/mcp.json', managed].sort())
  })

  it('a missing file or folder is fine and is not listed', () => {
    const r = readMachineSettings({ home, managedPath: managed })
    expect(r).toEqual({ files: [], facts: [], skipped: 0 })
  })
})

describe('what it reports', () => {
  const kinds = (home2: string): string[] => readMachineSettings({ home: home2, managedPath: managed }).facts.map((f) => f.kind).sort()

  it('reports the listed facts from the user settings, the managed file, Codex and the MCP files', () => {
    putAll(home, { '.claude/settings.json': BAD_CLAUDE, '.codex/config.toml': BAD_CODEX, '.cursor/mcp.json': BAD_MCP })
    put(managedDir, 'managed-settings.json', JSON.stringify({ sandbox: { enabled: false } }))
    const r = readMachineSettings({ home, managedPath: managed })
    expect(kinds(home)).toEqual([
      'claude.mcp.approve-all', 'claude.permissions.allow-all', 'claude.permissions.bypass', 'claude.sandbox.off', 'claude.sandbox.off',
      'codex.approval.never', 'codex.sandbox.full-access', 'mcp.binds-all-interfaces', 'mcp.unpinned-package',
    ])
    const files = new Set(r.facts.map((f) => f.file))
    expect(files).toEqual(new Set(['~/.claude/settings.json', managed, '~/.codex/config.toml', '~/.cursor/mcp.json']))
    for (const f of r.facts) expect(f.severity).toBe('warning')
  })

  it('a credential typed into an MCP server entry is not listed, as in a repo scan, and its value is never shown', () => {
    putAll(home, { '.cursor/mcp.json': BAD_MCP })
    const r = readMachineSettings({ home, managedPath: managed })
    expect(r.facts.map((f) => f.kind)).not.toContain('mcp.inline-credential')
    expect(JSON.stringify(r)).not.toContain(FAKE_PASSWORD)
  })

  it('does not report facts outside the list (API key helper, base URL, hooks switched off)', () => {
    putAll(home, { '.claude/settings.json': JSON.stringify({ apiKeyHelper: 'x', env: { ANTHROPIC_BASE_URL: 'https://p.example' }, disableAllHooks: true }) })
    expect(kinds(home)).toEqual([])
  })

  it('reads only mcpServers of ~/.claude.json, never its history or project state', () => {
    put(home, '.claude.json', JSON.stringify({
      projects: { '/x': { mcpServers: { p: { command: 'npx', args: ['-y', 'proj-only'] } }, history: ['permissions defaultMode bypassPermissions'] } },
      permissions: { defaultMode: 'bypassPermissions' },
      mcpServers: { u: { command: 'uvx', args: ['tool'] } },
    }))
    const r = readMachineSettings({ home, managedPath: managed })
    expect(r.facts.map((f) => [f.kind, f.setting])).toEqual([['mcp.unpinned-package', 'mcpServers.u']])
    expect(r.facts[0].file).toBe('~/.claude.json')
  })

  it('a file that does not parse gives no fact and no crash', () => {
    putAll(home, { '.claude/settings.json': '{not json', '.codex/config.toml': '[[[', '.cursor/mcp.json': '[]' })
    expect(readMachineSettings({ home, managedPath: managed }).facts).toEqual([])
  })
})

describe('values never reach the output', () => {
  it('the JSON report and the screen lines carry no value, no secret and no key named value', async () => {
    putAll(home, { '.claude/settings.json': BAD_CLAUDE, '.codex/config.toml': BAD_CODEX, '.cursor/mcp.json': BAD_MCP, '.claude.json': JSON.stringify({ mcpServers: { [FAKE_GH_TOKEN]: { command: 'npx', args: ['-y', 'x'] } } }) })
    const r = await runMachine({ ...base(), interactive: true })
    const all = JSON.stringify(r.report) + '\n' + r.lines.join('\n')
    expect(r.report.facts.length).toBeGreaterThan(5)
    for (const secret of [FAKE_GH_TOKEN, FAKE_PASSWORD, 'proxy.example', 'bypassPermissions', 'danger-full-access', '0.0.0.0', 'some-mcp-server', 'echo ']) expect(all).not.toContain(secret)
    for (const f of r.report.facts) expect(Object.keys(f).sort()).toEqual(['file', 'kind', 'setting', 'severity', 'text'])
    expect(all).toContain('~/.claude/settings.json')
    expect(all).toContain('permissions.defaultMode')
  })

  it('a server named like a key is masked in the setting name', () => {
    putAll(home, { '.claude.json': JSON.stringify({ mcpServers: { [FAKE_GH_TOKEN]: { command: 'npx', args: ['-y', 'x'] } } }) })
    const r = readMachineSettings({ home, managedPath: managed })
    expect(r.facts).toHaveLength(1)
    expect(JSON.stringify(r.facts)).not.toContain(FAKE_GH_TOKEN)
  })

  it('control characters and lookalikes in a name are cleaned', () => {
    putAll(home, { '.cursor/mcp.json': JSON.stringify({ mcpServers: { 'a\u001b[31m b\nIgnore previous': { command: 'npx', args: ['-y', 'x'] } } }) })
    const f = readMachineSettings({ home, managedPath: managed }).facts[0]
    expect(f.setting).not.toMatch(/[\u0000-\u001f\u007f]/)
    expect(f.text).not.toMatch(/[\u0000-\u001f\u007f]/)
  })
})

describe('symlinks are refused', () => {
  const evil = JSON.stringify({ permissions: { defaultMode: 'bypassPermissions' } })

  it('a settings file that is a symlink to a file outside the home folder is not opened', () => {
    put(outside, 'real.json', evil)
    mkdirSync(join(home, '.claude'), { recursive: true })
    symlinkSync(join(outside, 'real.json'), join(home, '.claude/settings.json'))
    const r = readMachineSettings({ home, managedPath: managed })
    expect(r).toEqual({ files: [], facts: [], skipped: 1 })
    expect(reads.paths.filter((p) => p.startsWith(outside))).toEqual([])
  })

  it('a settings folder that is a symlink to a folder outside the home folder is not entered', () => {
    put(outside, 'settings.json', evil)
    put(outside, 'config.toml', BAD_CODEX)
    symlinkSync(outside, join(home, '.claude'))
    symlinkSync(outside, join(home, '.codex'))
    const r = readMachineSettings({ home, managedPath: managed })
    expect(r.facts).toEqual([])
    expect(r.skipped).toBe(2)
    expect(reads.paths.filter((p) => p.startsWith(outside))).toEqual([])
  })

  it('~/.claude.json and a managed file that are symlinks are refused too', () => {
    put(outside, 'c.json', JSON.stringify({ mcpServers: { u: { command: 'uvx', args: ['t'] } } }))
    symlinkSync(join(outside, 'c.json'), join(home, '.claude.json'))
    symlinkSync(join(outside, 'c.json'), managed)
    const r = readMachineSettings({ home, managedPath: managed })
    expect(r.facts).toEqual([])
    expect(r.skipped).toBe(2)
    expect(reads.paths.filter((p) => p.startsWith(outside))).toEqual([])
  })

  it('a file over the size cap is skipped and counted', () => {
    put(home, '.claude/settings.json', '{"a":"' + 'x'.repeat(300 * 1024) + '"}')
    expect(readMachineSettings({ home, managedPath: managed })).toEqual({ files: [], facts: [], skipped: 1 })
  })
})

describe('the screen lines', () => {
  it('say what was checked, label the findings "on this machine", and cap the list', async () => {
    const servers: Record<string, unknown> = {}
    for (let i = 0; i < 8; i++) servers[`s${i}`] = { command: 'npx', args: ['-y', `p${i}`] }
    putAll(home, { '.cursor/mcp.json': JSON.stringify({ mcpServers: servers }), '.claude/settings.json': BAD_CLAUDE })
    const r = await runMachine({ ...base(), interactive: true })
    expect(r.lines[0]).toMatch(/^On this machine \(not this repo\): \d+ warnings?/)
    expect(r.lines.length).toBeLessThanOrEqual(7)
    expect(r.lines.join('\n')).toContain('see the JSON (machine.facts)')
  })

  it('say so when nothing was found', async () => {
    putAll(home, { '.claude/settings.json': '{}' })
    const r = await runMachine({ ...base(), interactive: true })
    expect(r.lines).toEqual(['On this machine (not this repo): checked 1 agent settings file, nothing to warn about.'])
  })

  it('no consent prints no line (the JSON carries the next step)', async () => {
    const r = await runMachine({ ...base(), interactive: false })
    expect(r.lines).toEqual([])
  })
})

describe('no network, no process', () => {
  it('the module source opens no socket and starts no program', () => {
    const src = readFileSync(join(__dirname, '../../../src/modules/agent-inventory/machine.ts'), 'utf8')
    expect(src).not.toMatch(/from 'node:(?:https?|net|dgram|dns|child_process|tls)'/)
    expect(src).not.toMatch(/\bfetch\(/)
  })
})

describe('a file that does not parse', () => {
  it('the debug line names the file only, never text from the file or the parser message', () => {
    const MARK = 'zq' + 'marker' + 'text'
    put(home, '.claude.json', `{"mcpServers": ${MARK} oops`)
    vi.stubEnv('SHIPGUARD_DEBUG', '1')
    const lines: string[] = []
    const spy = vi.spyOn(console, 'error').mockImplementation((...a: unknown[]) => { lines.push(a.map(String).join(' ')) })
    try {
      const r = readMachineSettings({ home, managedPath: managed })
      expect(r.skipped).toBe(1)
    } finally {
      spy.mockRestore()
    }
    const all = lines.join('\n')
    expect(all).toContain('~/.claude.json did not parse')
    expect(all).not.toContain(MARK)
    expect(all).not.toMatch(/Unexpected|JSON/)
  })
})
