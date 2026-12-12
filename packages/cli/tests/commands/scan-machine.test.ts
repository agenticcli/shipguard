/**
 * The machine check through the built CLI: with a recorded consent a scan reports agent-setting warnings "on this machine"
 * (names and paths only, never values), kept apart from the repo findings and with no effect on the verdict or the exit code.
 * Without a consent, or with --no-machine, a scan reads no file of the home folder.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execSync } from 'node:child_process'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { hasConsent, recordConsent } from '../../src/modules/consent.js'
import { spawnNode } from '../helpers/spawn-cli.js'

vi.setConfig({ testTimeout: 30_000 })

const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../')
const distCli = resolve(pkgRoot, 'dist/cli.js')

/** Built at run time: no secret-shaped literal in the file. */
const FAKE_LITERAL = 'k3J9-' + 'qZ8w'.repeat(5)
const SETTINGS = JSON.stringify({ permissions: { defaultMode: 'bypassPermissions' }, env: { MY_TOKEN: FAKE_LITERAL } })
const MCP = JSON.stringify({ mcpServers: { db: { command: 'node', args: ['s.js'], env: { API_KEY: FAKE_LITERAL } } } })

const dirs: string[] = []
function tmp(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), `sg-machine-${prefix}-`))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function put(root: string, rel: string, text: string): void {
  mkdirSync(dirname(join(root, rel)), { recursive: true })
  writeFileSync(join(root, rel), text)
}

function fixture(): { project: string; home: string; cfg: string } {
  const project = tmp('proj')
  const home = tmp('home')
  put(project, 'package.json', '{"name":"fixture"}')
  put(home, '.claude/settings.json', SETTINGS)
  put(home, '.cursor/mcp.json', MCP)
  return { project, home, cfg: join(home, '.config', 'shipguard') }
}

const grant = (cfg: string) => recordConsent('machine-settings-read', { dir: cfg, isTerminal: () => true, ask: async () => true })

async function scan(project: string, home: string, args: string[] = ['--json']) {
  return spawnNode(distCli, ['scan', project, ...args], { cwd: pkgRoot, timeoutMs: 25_000, env: { ...process.env, HOME: home } })
}

beforeAll(() => {
  if (!existsSync(distCli)) execSync('npx tsup', { cwd: pkgRoot, stdio: 'inherit' })
}, 120_000)

describe('scan with the machine check', () => {
  it('without a consent: machine.consent is false with one next step, and the home settings are not read', async () => {
    const { project, home } = fixture()
    const res = await scan(project, home)
    const json = JSON.parse(res.stdout)
    expect(json.machine).toMatchObject({ consent: false, checked: false, facts: [], files: [] })
    expect(json.machine.next).toContain('shipguard scan --machine')
    expect(res.stdout).not.toContain('.claude/settings.json')
  })

  it('--machine without a terminal does not ask and does not read', async () => {
    const { project, home, cfg } = fixture()
    const res = await scan(project, home, ['--json', '--machine'])
    expect(JSON.parse(res.stdout).machine).toMatchObject({ consent: false, facts: [] })
    expect(hasConsent('machine-settings-read', { dir: cfg })).toBe(false)
  })

  it('with a consent: warnings come with file paths and setting names, never values, and the verdict does not change', async () => {
    const off = fixture()
    const on = fixture()
    expect((await grant(on.cfg)).ok).toBe(true)
    const a = await scan(off.project, off.home)
    const b = await scan(on.project, on.home)
    const ja = JSON.parse(a.stdout)
    const jb = JSON.parse(b.stdout)
    expect(jb.machine.consent).toBe(true)
    expect(jb.machine.next).toBeNull()
    expect(jb.machine.files.sort()).toEqual(['~/.claude/settings.json', '~/.cursor/mcp.json'])
    const kinds = jb.machine.facts.map((f: { kind: string }) => f.kind).sort()
    expect(kinds).toEqual(['claude.permissions.bypass'])
    expect(jb.machine.facts.find((f: { kind: string }) => f.kind === 'claude.permissions.bypass')).toMatchObject({ file: '~/.claude/settings.json', setting: 'permissions.defaultMode', severity: 'warning' })
    for (const secret of [FAKE_LITERAL, 'bypassPermissions']) expect(b.stdout).not.toContain(secret)
    // Kept apart from the repo findings; nothing about the verdict or the exit code moves.
    expect(jb.findings).toEqual(ja.findings)
    expect(jb.verdict).toEqual(ja.verdict)
    expect(jb.exit).toEqual(ja.exit)
    expect(b.code).toBe(a.code)
  })

  it('the human screen labels the warnings "on this machine" and prints no value', async () => {
    const { project, home, cfg } = fixture()
    expect((await grant(cfg)).ok).toBe(true)
    const res = await scan(project, home, [])
    expect(res.stdout).toContain('On this machine (not this repo): 1 warning in 2 agent settings files.')
    expect(res.stdout).toContain('Warning: Claude settings set the permission mode to bypass all permission checks (~/.claude/settings.json: permissions.defaultMode)')
    for (const secret of [FAKE_LITERAL, 'bypassPermissions']) expect(res.stdout + res.stderr).not.toContain(secret)
  })

  it('--no-machine removes the stored consent and reads nothing', async () => {
    const { project, home, cfg } = fixture()
    expect((await grant(cfg)).ok).toBe(true)
    const res = await scan(project, home, ['--json', '--no-machine'])
    expect(JSON.parse(res.stdout).machine).toMatchObject({ consent: false, checked: false, facts: [] })
    expect(hasConsent('machine-settings-read', { dir: cfg })).toBe(false)
  })

  it('a saved report keeps counts of the machine check only; the --json output keeps the full section', async () => {
    const { project, home, cfg } = fixture()
    // A server with an unpinned package gives a fact whose setting name carries the server name.
    const SERVER = 'zq' + 'srv' + 'name'
    put(home, '.cursor/mcp.json', JSON.stringify({ mcpServers: { [SERVER]: { command: 'npx', args: ['-y', 'some-unpinned-package'] } } }))
    expect((await grant(cfg)).ok).toBe(true)
    const res = await scan(project, home, ['--json', '--report'])
    const live = JSON.parse(res.stdout)
    expect(live.machine.facts.length).toBeGreaterThan(1)
    expect(res.stdout).toContain(SERVER)
    const reportDir = join(project, '.shipguard')
    const files: string[] = []
    const walk = (d: string): void => {
      for (const n of readdirSync(d)) {
        const p = join(d, n)
        if (statSync(p).isDirectory()) walk(p)
        else files.push(p)
      }
    }
    walk(reportDir)
    expect(files.length).toBeGreaterThan(0)
    const stored = files.map((f) => readFileSync(f, 'utf8')).join('\n')
    for (const word of [SERVER, 'permissions.defaultMode', 'claude.permissions.bypass', '~/.claude/settings.json', '.cursor/mcp.json', 'mcpServers']) expect(stored).not.toContain(word)
    const run = JSON.parse(readFileSync(files.find((f) => f.endsWith('.json') && f.includes('runs'))!, 'utf8'))
    expect(run.machine).toEqual({ consent: true, checked: true, files: live.machine.files.length, facts: live.machine.facts.length })
  })
})
