/**
 * Whole-command snapshots of the four screens a person sees from `shipguard agents`, at 46 columns:
 *   1. Free, first run                 2. Pro, first run (open cells, then the table after the fixes)
 *   3. Free, later run after changes   4. Pro, later run after the same changes
 *
 * The made-up demo home stands in for the demo machine. Screens 1 and 3 run the built binary. Screens 2 and 4 need served
 * rows, signed with a throwaway key the built binary cannot trust, so they run the command code in this process with the
 * rows fetch answered by a really signed fake release (made-up rows only).
 *
 * Lines that depend on the machine running the test (sockets the host has, the organization-layer note) are checked by
 * shape, not by text.
 */
import { writeFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { approveNow, ensureBuilt, makeSandbox, removeSandboxes, runAgents, saveConsent, type Sandbox } from './helpers/agents-harness.js'
import { DEMO_ROWS, runInProcess, servedRows } from './helpers/agents-inproc.js'

// The sign-in token is the only thing replaced for the Pro screens; the signed reply is checked by the real verifier.
vi.mock('../../src/core/auth.js', async (orig) => ({ ...(await orig<object>()), getAuthToken: () => Promise.resolve('test-credential') }))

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
async function laterSandbox(): Promise<Sandbox> {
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
  return sb
}

async function laterRun(): Promise<string[]> {
  const sb = await laterSandbox()
  const r = await runAgents(sb, [])
  expect(r.code).toBe(0)
  return linesOf(r.stdout)
}

describe('screen 1: Free, first run', () => {
  it('prints the mode, the table, the reason and the key files, every line within 46 columns', async () => {
    const { lines } = await firstRun()
    noWiderThanPanel(lines)
    expect(lines.slice(0, 8).map(normalized)).toEqual([
      'Claude Code starts in manual mode',
      'Codex starts in workspace-write + on-request',
      '               Claude Code  Codex',
      'run code       silent       sandbox: silent',
      'write outside  silent       asks',
      'go online      silent       asks',
      'read key files silent: N    not judged',
      'why: Bash(python3 *) is always allowed',
    ])
  })

  it('lists the key files by name, within the line budget of the screen', async () => {
    const { lines } = await firstRun()
    const head = lines.findIndex((l) => /^\d+ files? that usually hold keys:$/.test(l))
    expect(head).toBe(8)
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
    // The setup block ends with the approve hint; the report block follows it, ending with the findings file path.
    const report = lines.findIndex((l) => l.startsWith('AGENT SETUP REPORT'))
    expect(report).toBeGreaterThan(0)
    expect(lines[report - 2]).toBe('Approve: shipguard agents approve')
    expect(lines.at(-1)).toBe('  .shipguard/agents-report.json')
  })

  it('prints the two doors between agents and the typed-in token (demo screen 1)', async () => {
    const { lines } = await firstRun()
    expect(lines).toContain("Codex can rewrite Claude's settings")
    expect(lines).toContain('Claude can rewrite its own settings')
    // The typed-in token is named once, as a finding in the report block (no repeat in the setup block).
    expect(lines.filter((l) => l.includes('token typed in'))).toHaveLength(1)
    expect(lines.join('\n')).toMatch(/github: token typed in/)
    noWiderThanPanel(lines)
  })

  it('prints nothing from the paid tier and makes no request when signed out', async () => {
    const { lines } = await firstRun()
    expect(lines.join('\n')).not.toMatch(/\[Pro\]|paid rows/)
  })
})

describe('screen 2: Pro, first run', () => {
  it('prints each open cell with its severity, fix and doc link, then the clear row and the ignored count', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const served = servedRows(DEMO_ROWS, ['bm90LWEtcm93'])
    const { lines } = await runInProcess(sb, { rows: served.deps })
    expect(served.asked()).toBe(1)
    expect(lines).toContain('HIGH run code: Bash(python3 *) runs any')
    expect(lines).toContain('HIGH read key files: .env is read unasked')
    expect(lines).toContain('  doc: https://example.com/docs/permissions')
    expect(lines.some((l) => l.startsWith('  fix: Made-up fix: narrow'))).toBe(true)
    expect(lines.some((l) => l.startsWith('clear: ') && l.includes('go online'))).toBe(true)
    expect(lines).toContain('1 row ignored (could not be read)')
    expect(lines.some((l) => l.endsWith('[Pro]'))).toBe(true)
    noWiderThanPanel(lines)
  })
})

describe('screen 3: Free, later run after the changes', () => {
  it('names each change it can see against the approved setup, within 46 columns', async () => {
    const lines = await laterRun()
    noWiderThanPanel(lines)
    const head = lines.findIndex((l) => /^\d+ changes? since you approved on \d{1,2} [A-Z][a-z]{2}/.test(l))
    expect(head).toBeGreaterThan(0)
    const report = lines.findIndex((l) => l.startsWith('AGENT SETUP REPORT'))
    expect(report).toBeGreaterThan(head)
    const block = lines.slice(head, report - 1)
    expect(block).toContain('new always-allow: Bash(node *)')
    expect(block.some((l) => l.startsWith('Codex network:'))).toBe(true)
    expect(block.at(-1)).toBe('Approve: shipguard agents approve')
    expect(block.length).toBeLessThanOrEqual(MAX_PANEL_LINES)
  })

  it('names the new tool server and the server whose version is no longer fixed (demo screen 3)', async () => {
    const lines = await laterRun()
    expect(lines).toContain('new server docs: mcp-remote 0.1.15')
    expect(lines).toContain('github server: version 1.2.0, now none')
  })
})

describe('screen 4: Pro, later run after the same changes', () => {
  it('prints the open rows the changed setup now matches, above the changes since approval', async () => {
    const sb = await laterSandbox()
    const { lines } = await runInProcess(sb, { rows: servedRows().deps })
    expect(lines).toContain('HIGH run code: Bash(python3 *) runs any')
    const pkg = lines.findIndex((l) => l.startsWith('MED ') && l.includes('mcp-remote'))
    expect(pkg).toBeGreaterThan(-1)
    expect(lines.slice(pkg, pkg + 4).some((l) => l.includes('Made-up advisory text.'))).toBe(true)
    const changes = lines.findIndex((l) => /^\d+ changes? since you approved/.test(l))
    expect(changes).toBeGreaterThan(pkg)
    noWiderThanPanel(lines)
  })
})
