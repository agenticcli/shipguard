/**
 * What one `shipguard agents` run costs in file reads, as the command code does it, over a planted project and a planted home:
 *   - every path is read at most once per run (one snapshot: a run never reads the same file twice);
 *   - no program is started;
 *   - signed out, no request is made;
 *   - a large home settings file (just under the 16 MB cap) is read exactly once.
 * Every name, value and text here is made up.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { DirList, PathKind, ReachReader, TextRead } from '../../src/modules/agent-card/axes.js'

const started = vi.hoisted(() => ({ n: 0 }))
vi.mock('node:child_process', async (orig) => {
  const real = await orig<typeof import('node:child_process')>()
  const count =
    <F extends (...a: never[]) => unknown>(f: F) =>
    (...a: Parameters<F>): ReturnType<F> => {
      started.n += 1
      return f(...a) as ReturnType<F>
    }
  return { ...real, spawn: count(real.spawn), spawnSync: count(real.spawnSync), exec: count(real.exec), execSync: count(real.execSync), execFile: count(real.execFile), execFileSync: count(real.execFileSync), fork: count(real.fork) }
})
vi.setConfig({ testTimeout: 60_000 })

const { runAgents } = await import('../../src/commands/agents.js')
const { fsReader } = await import('../../src/modules/agent-card/reader.js')

let root: string
let home: string
let project: string
let nested: string
const BIG = 15 * 1024 * 1024

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'sg-budget-'))
  home = join(root, 'home')
  project = join(root, 'project')
  nested = join(project, 'packages', 'app')
  for (const d of [join(project, '.git'), join(project, '.claude'), join(project, '.codex'), nested, join(home, '.claude'), join(home, '.codex')]) mkdirSync(d, { recursive: true })
  const settings = JSON.stringify({ permissions: { allow: ['Bash(ls)'], defaultMode: 'default' }, hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo done' }] }] } })
  writeFileSync(join(project, '.claude', 'settings.json'), settings)
  writeFileSync(join(project, '.claude', 'settings.local.json'), '{}')
  writeFileSync(join(project, '.mcp.json'), JSON.stringify({ mcpServers: { demo: { command: 'npx', args: ['made-up-server@1.2.3'] } } }))
  writeFileSync(join(project, '.codex', 'config.toml'), 'approval_policy = "on-request"\n[mcp_servers.other]\ncommand = "made-up-runner"\n')
  writeFileSync(join(project, '.env'), 'MADE_UP=1\n')
  writeFileSync(join(project, '.env.local'), 'MADE_UP_TOO=2\n')
  // Two installed plugins: one with a `bin` folder and a recorded commit, and a marketplace clone (made-up names, no real commit).
  const plugins = join(home, '.claude', 'plugins')
  const one = join(plugins, 'cache', 'made-up-market', 'made-up-plugin', '1.0.0')
  const clone = join(plugins, 'marketplaces', 'made-up-market')
  for (const d of [join(one, 'bin'), join(clone, '.git')]) mkdirSync(d, { recursive: true })
  writeFileSync(join(one, 'bin', 'made-up-tool'), '#!/bin/sh\n')
  writeFileSync(join(clone, '.git', 'HEAD'), `${'a'.repeat(40)}\n`)
  writeFileSync(
    join(plugins, 'installed_plugins.json'),
    JSON.stringify({ version: 2, plugins: { 'made-up-plugin@made-up-market': [{ scope: 'user', installPath: one, version: '1.0.0', gitCommitSha: 'b'.repeat(40) }] } })
  )
  writeFileSync(join(plugins, 'known_marketplaces.json'), JSON.stringify({ 'made-up-market': { source: { source: 'github', repo: 'made-up/market' }, installLocation: clone, autoUpdate: true } }))
  writeFileSync(join(home, '.claude', 'settings.json'), settings)
  writeFileSync(join(home, '.codex', 'config.toml'), 'sandbox_mode = "workspace-write"\n')
  // The home settings file that also keeps chat history: made-up history padding next to two servers (one for this project).
  const pad = 'x'.repeat(1024)
  const history = Array.from({ length: Math.floor(BIG / 1100) }, (_, i) => ({ display: `${pad}${i}` }))
  writeFileSync(
    join(home, '.claude.json'),
    JSON.stringify({ mcpServers: { userone: { command: 'npx', args: ['made-up-user'] } }, projects: { [project]: { mcpServers: { localone: { command: 'npx', args: ['made-up-local'] } }, history } } }),
  )
})
afterAll(() => rmSync(root, { recursive: true, force: true }))

/** The real reader, counting every call by method and path. */
function counting(): { reader: ReachReader; calls: Map<string, number> } {
  const calls = new Map<string, number>()
  const hit = (m: string, p: string): void => void calls.set(`${m} ${p}`, (calls.get(`${m} ${p}`) ?? 0) + 1)
  const reader: ReachReader = {
    readText: (p: string): TextRead => (hit('readText', p), fsReader.readText(p)),
    readLarge: (p: string): TextRead => (hit('readLarge', p), fsReader.readLarge!(p)),
    readLink: (p: string): string | null => (hit('readLink', p), fsReader.readLink(p)),
    pathKind: (p: string): PathKind => (hit('pathKind', p), fsReader.pathKind(p)),
    listDir: (p: string): DirList => (hit('listDir', p), fsReader.listDir!(p)),
  }
  return { reader, calls }
}

async function run(startDir: string): Promise<{ calls: Map<string, number>; requests: number; json: unknown }> {
  const { reader, calls } = counting()
  let requests = 0
  const realFetch = globalThis.fetch
  globalThis.fetch = (() => { requests += 1; return Promise.reject(new Error('no request expected')) }) as unknown as typeof fetch
  try {
    const out = await runAgents({ json: true }, { projectDir: startDir, homeDir: home, consent: async () => true, lockDir: join(root, 'lock'), reader, rows: { signedIn: () => false }, now: () => new Date('2026-12-14T10:00:00.000Z') })
    return { calls, requests, json: out.json }
  } finally {
    globalThis.fetch = realFetch
  }
}

describe('what one agents run reads', () => {
  it('reads every path at most once, starts no program and makes no request when signed out', async () => {
    started.n = 0
    const { calls, requests } = await run(project)
    const over = [...calls.entries()].filter(([, n]) => n > 1).map(([k, n]) => `${k} x${n}`)
    expect(over).toEqual([])
    expect(started.n).toBe(0)
    expect(requests).toBe(0)
    // The run did read the settings (it is not a run over nothing).
    expect(calls.get(`readText ${join(project, '.claude', 'settings.json')}`)).toBe(1)
    // The plugin records were read (the lanes ran), and an env file is never opened: names and modes only.
    expect(calls.get(`readText ${join(home, '.claude', 'plugins', 'installed_plugins.json')}`) ?? 0).toBeGreaterThanOrEqual(1)
    expect([...calls.keys()].some((k) => k.startsWith('listDir ') && k.endsWith('/made-up-plugin/1.0.0/bin'))).toBe(true)
    const opened =[...calls.keys()].filter((k) => /\/\.env[^/]*$/.test(k) && !k.startsWith('listDir'))
    expect(opened).toEqual([])
  })

  it('from a nested folder too: the project root is found and no path is read twice', async () => {
    const { calls } = await run(nested)
    expect([...calls.entries()].filter(([, n]) => n > 1).map(([k, n]) => `${k} x${n}`)).toEqual([])
  })

  it('a 15 MB home settings file is read exactly once, whichever way it is read', async () => {
    const { calls, json } = await run(project)
    const big = join(home, '.claude.json')
    const reads = [...calls.entries()].filter(([k]) => k.endsWith(` ${big}`) && (k.startsWith('readText') || k.startsWith('readLarge')))
    expect(reads.reduce((a, [, n]) => a + n, 0)).toBe(1)
    // Its tool servers still reach the report: the user one and the one for this project.
    const text = JSON.stringify(json)
    expect(text).toContain('userone')
    expect(text).toContain('localone')
  })
})
