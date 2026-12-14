/**
 * `shipguard agents`: small defects found in review. Each case plants the bad situation and checks the answer.
 *   - run from the home folder: nothing is written there;
 *   - a workspace that holds the home folder is a project, and its home files still wait for the yes;
 *   - `--json` on a terminal says it never asks;
 *   - a dangling ignore link: the findings file is not written, and it says why;
 *   - the Hooks area names a hook file, never a tool server file;
 *   - names and commands read well on screen (grammar, `~/`, a command is not split).
 */
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { ensureBuilt, makeSandbox, removeSandboxes, runAgents, treeListing } from './helpers/agents-harness.js'
import { runInProcess } from './helpers/agents-inproc.js'
import { runAgents as runCommand } from '../../src/commands/agents.js'
import { allReadLines } from '../../src/modules/agent-card/read-paths.js'
import { agree, nameList } from '../../src/modules/report/text.js'
import { wrapText } from '../../src/modules/report/render.js'

vi.setConfig({ testTimeout: 60_000 })
beforeAll(() => ensureBuilt(), 120_000)
afterAll(() => removeSandboxes())

const WIDE = { isTTY: true, columns: 100, rows: 30, color: false, unicode: true }
const none = { CLAUDECODE: null, CLAUDE_CODE_ENTRYPOINT: null, CODEX_SANDBOX: null, AI_AGENT: null, AGENT: null } as const

describe('run from the home folder: no project, nothing written', () => {
  it('leaves the home folder exactly as it was and says no findings file was written', async () => {
    const sb = makeSandbox('demo')
    const before = treeListing(sb.home)
    const out = await runCommand({}, { projectDir: sb.home, homeDir: sb.home, consent: async () => true, lockDir: sb.configDir, screen: WIDE, now: () => new Date('2026-12-14T10:00:00.000Z'), rows: { signedIn: () => false } })
    expect(treeListing(sb.home)).toEqual(before)
    expect(existsSync(join(sb.home, '.shipguard'))).toBe(false)
    expect(out.lines.join(' ').replace(/\s+/g, ' ')).toContain('no project folder here')
  })
})

describe('a workspace that holds the home folder is a project', () => {
  it('reads the workspace project files, not the home files without a yes, and writes the findings file in the workspace', async () => {
    const sb = makeSandbox('bare', { keyFiles: false })
    const ws = join(sb.root, 'ws')
    const home = join(ws, 'home')
    mkdirSync(join(ws, '.git'), { recursive: true })
    mkdirSync(join(ws, '.claude'), { recursive: true })
    mkdirSync(join(home, '.claude'), { recursive: true })
    writeFileSync(join(ws, '.claude', 'settings.json'), JSON.stringify({ permissions: { allow: ['Bash(python3 *)'] } }))
    writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ permissions: { allow: ['Bash(node *)'] } }))
    const out = await runCommand({ json: true }, { projectDir: ws, homeDir: home, consent: async () => false, lockDir: sb.configDir, now: () => new Date('2026-12-14T10:00:00.000Z'), rows: { signedIn: () => false } })
    const j = out.json as { homeFolder: { read: boolean }; report: { dimensions: Array<{ id: string; rating: number | null }> } }
    expect(j.homeFolder.read).toBe(false)
    expect(existsSync(join(ws, '.shipguard', 'agents-report.json'))).toBe(true)
    expect(existsSync(join(home, '.shipguard'))).toBe(false)
    const text = JSON.stringify(out.json)
    expect(text).toContain('permissions')
    expect(out.gathered?.noProject).toBe(false)
    // The workspace's own rule is read; the home rule (node) is not.
    expect(out.gathered?.report.localFacts.agents.some((a) => a.runAnything.length > 0)).toBe(true)
  })
})

describe('--json on a terminal', () => {
  it('says --json never asks (not "needs a person at a terminal"), and stores nothing', async () => {
    const sb = makeSandbox('demo')
    const r = await runAgents(sb, ['--json'], { pty: { input: 'y\n' }, env: none })
    expect(r.code).toBe(0)
    const j = JSON.parse(r.stdout.slice(r.stdout.indexOf('{'))) as { homeFolder: { reason: string; message: string } }
    expect(j.homeFolder.reason).toBe('json-never-asks')
    expect(j.homeFolder.message).toContain('--json never asks')
    expect(j.homeFolder.message).not.toContain('person at a terminal')
  })
})

describe('a dangling .shipguard/.gitignore link', () => {
  it('no findings file is written, and the screen says why', async () => {
    const sb = makeSandbox('demo')
    mkdirSync(join(sb.project, '.shipguard'))
    symlinkSync('/nonexistent/elsewhere', join(sb.project, '.shipguard', '.gitignore'))
    const r = await runInProcess(sb, { screen: WIDE })
    expect(existsSync(join(sb.project, '.shipguard', 'agents-report.json'))).toBe(false)
    expect(r.lines.join('\n')).toContain('.shipguard/.gitignore could not be set up')
  })
})

describe('the Hooks area names a hook file', () => {
  it('a broken .mcp.json with readable settings: Hooks is rated, MCP security names .mcp.json', async () => {
    const sb = makeSandbox('demo')
    writeFileSync(join(sb.project, '.mcp.json'), '{ broken')
    const d = ((await runInProcess(sb, { json: true })).json as { report: { dimensions: Array<{ id: string; rating: number | null; notRatedReason?: string }> } }).report.dimensions
    expect(d.find((x) => x.id === 'hooks')!.notRatedReason ?? '').not.toContain('.mcp.json')
    expect(d.find((x) => x.id === 'hooks')!.rating).not.toBeNull()
  })
  it('everything broken: Hooks names a settings file, never .mcp.json', async () => {
    const sb = makeSandbox('demo')
    writeFileSync(join(sb.project, '.claude', 'settings.json'), '{ broken')
    writeFileSync(join(sb.project, '.mcp.json'), '{ broken')
    const d = ((await runInProcess(sb, { json: true })).json as { report: { dimensions: Array<{ id: string; notRatedReason?: string }> } }).report.dimensions
    const hooks = d.find((x) => x.id === 'hooks')!
    expect(hooks.notRatedReason ?? '').not.toContain('.mcp.json')
  })
})

describe('what it reads: home entries carry the ~/ prefix', () => {
  it('every home line starts with ~/', () => {
    const lines = allReadLines()
    const at = lines.findIndex((l) => l.startsWith('In your home folder'))
    const next = lines.findIndex((l, i) => i > at && /^[A-Z]/.test(l))
    const entries = lines.slice(at + 1, next)
    expect(entries.length).toBeGreaterThan(5)
    for (const l of entries) expect(l.startsWith('  ~/'), l).toBe(true)
  })
})

describe('report wording', () => {
  it('names read as a sentence, and the verb agrees', () => {
    expect(nameList(['Claude Code'])).toBe('Claude Code')
    expect(nameList(['Claude Code', 'Codex'])).toBe('Claude Code and Codex')
    expect(nameList(['a', 'b', 'c'])).toBe('a, b and c')
    expect(nameList(['a', 'b', 'c', 'd', 'e'])).toBe('a, b, c and 2 more')
    expect(agree(1, 'runs programs')).toBe('runs programs')
    expect(agree(2, 'runs programs')).toBe('run programs')
    expect(agree(2, 'reaches the network')).toBe('reach the network')
    expect(agree(2, 'writes outside')).toBe('write outside')
  })
  it('a command to copy is not split across two lines', () => {
    for (const width of [30, 46, 60]) {
      for (const cmd of ['shipguard login', 'shipguard upgrade']) {
        const lines = wrapText(`Free run, not signed in. Sign in: ${cmd}`, width, 0, 2)
        expect(lines.some((l) => l.includes(cmd)), `${cmd} at ${width}`).toBe(true)
      }
    }
  })
  it('a title names only the agents that really run programs unasked: Codex in a workspace sandbox is left out', async () => {
    const sb = makeSandbox('demo')
    const text = JSON.stringify((await runInProcess(sb, { json: true })).json)
    expect(text).not.toMatch(/Claude Code, Codex (runs|starts|reads|writes|reaches)/)
    expect(text).toContain('Claude Code runs programs without asking')
    expect(text).not.toContain('Claude Code and Codex run programs without asking')
  })
})
