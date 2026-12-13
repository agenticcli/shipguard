/**
 * Whole-command snapshots of the four screens a person sees from `shipguard agents`, at 46 columns:
 *   1. Free, first run                 2. Pro, first run (open cells, then the table after the fixes)
 *   3. Free, later run after changes   4. Pro, later run after the same changes
 *
 * The made-up demo home stands in for the demo machine. Screens 2 and 4 need served rows, which the built command does
 * not print yet, and screens 1 and 3 do not print every line of the demo yet: those lines are `it.fails` so they turn
 * red the day they start passing and the marker must then be removed.
 *
 * Lines that depend on the machine running the test (sockets the host has, the organization-layer note) are checked by
 * shape, not by text.
 */
import { writeFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { approveNow, ensureBuilt, makeSandbox, removeSandboxes, runAgents, saveConsent, type Sandbox } from './helpers/agents-harness.js'

vi.setConfig({ testTimeout: 30_000 })

const WIDTH = 46
const MAX_PANEL_LINES = 14

beforeAll(() => ensureBuilt(), 120_000)
afterAll(() => removeSandboxes())

const width = (line: string): number => Array.from(line).length
const linesOf = (stdout: string): string[] => stdout.replace(/\n+$/, '').split('\n')
const noWiderThanPanel = (lines: string[]): void => {
  for (const l of lines) expect(width(l), `line too wide: ${l}`).toBeLessThanOrEqual(WIDTH)
}
/** The count of key files depends on sockets the host may have: keep the shape, drop the number. */
const normalized = (line: string): string => line.replace(/(silent: )\d+/, '$1N').replace(/^\d+ (files? that usually hold keys:)$/, 'N $1')

async function firstRun(): Promise<{ sb: Sandbox; lines: string[] }> {
  const sb = makeSandbox('demo')
  await saveConsent(sb)
  const r = await runAgents(sb, [])
  expect(r.code).toBe(0)
  return { sb, lines: linesOf(r.stdout) }
}

const DEMO_RULES_NOW = { permissions: { allow: ['Bash(python3 *)', 'Bash(node *)'] } }
const server = (command: string, ...args: string[]): { command: string; args: string[] } => ({ command: 'npx', args: [command, ...args] })

/** The demo machine after its setup was approved and then changed (the changes of screens 3 and 4). */
async function laterRun(): Promise<string[]> {
  const sb = makeSandbox('demo')
  await saveConsent(sb)
  await approveNow(sb, new Date().toISOString())
  writeFileSync(`${sb.project}/.claude/settings.json`, JSON.stringify(DEMO_RULES_NOW))
  writeFileSync(
    `${sb.project}/.mcp.json`,
    JSON.stringify({
      mcpServers: {
        github: server('-y', 'example-github-server'),
        postgres: server('-y', 'example-postgres-server@2.0.1'),
        playwright: server('-y', 'example-browser-server@3.1.0'),
        docs: server('mcp-remote@0.1.15', 'https://example.com/mcp'),
      },
    }),
  )
  writeFileSync(`${sb.home}/.codex/config.toml`, 'model = "example-model"\nsandbox_mode = "workspace-write"\n[sandbox_workspace_write]\nnetwork_access = true\n')
  const r = await runAgents(sb, [])
  expect(r.code).toBe(0)
  return linesOf(r.stdout)
}

describe('screen 1: Free, first run', () => {
  it('prints the mode, the table, the reason and the key files, every line within 46 columns', async () => {
    const { lines } = await firstRun()
    noWiderThanPanel(lines)
    expect(lines.slice(0, 7).map(normalized)).toEqual([
      'Claude Code starts in manual mode',
      '               Claude Code  Codex',
      'run code       silent       sandboxed',
      'write outside  silent       asks',
      'go online      silent       asks',
      'read key files silent: N    not judged',
      'why: Bash(python3 *) is always allowed',
    ])
  })

  it('lists the key files by name, within the line budget of the screen', async () => {
    const { lines } = await firstRun()
    const head = lines.findIndex((l) => /^\d+ files? that usually hold keys:$/.test(l))
    expect(head).toBe(7)
    let end = head + 1
    while (end < lines.length && lines[end]!.startsWith(' ')) end += 1
    const names = lines.slice(head + 1, end).join(' ')
    for (const n of ['.env', '~/.ssh/id_ed25519', '~/.aws/credentials', '~/.kube/config', '~/.docker/config.json', '~/.npmrc', '~/.git-credentials']) {
      expect(names).toContain(n)
    }
    // The demo screen is the mode, table, reason, key files and doors in at most 14 lines (13 below the prompt line).
    expect(end).toBeLessThanOrEqual(MAX_PANEL_LINES - 1)
  })

  it('ends with the project setup block and the approve hint', async () => {
    const { lines } = await firstRun()
    expect(lines).toContain('AGENT SETUP IN THIS PROJECT             [Free]')
    expect(lines.at(-1)).toBe('Approve: shipguard agents approve')
  })

  it.fails('prints the two doors between agents and the typed-in token (demo screen 1)', async () => {
    const { lines } = await firstRun()
    expect(lines).toContain("Codex can rewrite Claude's settings")
    expect(lines).toContain('Claude can rewrite its own settings')
    expect(lines).toContain('github server: token typed in plain text')
  })
})

describe('screen 2: Pro, first run', () => {
  it.fails('prints each open cell with its severity and fix, then the table after the fixes', async () => {
    const { lines } = await firstRun()
    expect(lines).toContain('HIGH run code: Bash(python3 *) runs any')
    expect(lines).toContain('HIGH read key files: .env is read unasked')
    expect(lines).toContain('After the fixes, rerun:')
    noWiderThanPanel(lines)
  })
})

describe('screen 3: Free, later run after the changes', () => {
  it('names each change it can see against the approved setup, within 46 columns', async () => {
    const lines = await laterRun()
    noWiderThanPanel(lines)
    const head = lines.findIndex((l) => /^\d+ changes? since you approved on \d{1,2} [A-Z][a-z]{2}/.test(l))
    expect(head).toBeGreaterThan(0)
    const block = lines.slice(head)
    expect(block).toContain('new always-allow: Bash(node *)')
    expect(block.some((l) => l.startsWith('Codex network:'))).toBe(true)
    expect(block.at(-1)).toBe('Approve: shipguard agents approve')
    expect(block.length).toBeLessThanOrEqual(MAX_PANEL_LINES)
  })

  it.fails('names the new tool server and the server whose version is no longer fixed (demo screen 3)', async () => {
    const lines = await laterRun()
    expect(lines).toContain('new server docs: mcp-remote 0.1.15')
    expect(lines).toContain('github server: version 1.2.0, now none')
  })
})

describe('screen 4: Pro, later run after the same changes', () => {
  it.fails('prints the open cells the changes caused, then the rerun that closes them', async () => {
    const lines = await laterRun()
    expect(lines).toContain('HIGH Bash(node *): Claude runs any')
    expect(lines.some((l) => l.startsWith('After the fixes, rerun:'))).toBe(true)
    noWiderThanPanel(lines)
  })
})
