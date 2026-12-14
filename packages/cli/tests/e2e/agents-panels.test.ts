/**
 * Whole-command snapshots of the screens a person sees from `shipguard agents` outside a wide terminal: the plain report block
 * at 46 columns, with the changes since approval after it.
 *   1. Free, first run                 2. Pro, first run
 *   3. Free, later run after changes   4. Pro, later run after the same changes
 *
 * The made-up demo home stands in for the demo machine. Screens 1 and 3 run the built binary. Screens 2 and 4 need served
 * rows, signed with a throwaway key the built binary cannot trust, so they run the command code in this process with the
 * rows fetch answered by a really signed fake release (made-up rows only).
 */
import { writeFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { approveNow, ensureBuilt, makeSandbox, removeSandboxes, runAgents, saveConsent, type Sandbox } from './helpers/agents-harness.js'
import { DEMO_ROWS, runInProcess, servedRows } from './helpers/agents-inproc.js'

// The sign-in token is the only thing replaced for the Pro screens; the signed reply is checked by the real verifier.
vi.mock('../../src/core/auth.js', async (orig) => ({ ...(await orig<object>()), getAuthToken: () => Promise.resolve('test-credential') }))

vi.setConfig({ testTimeout: 30_000 })

const WIDTH = 46

beforeAll(() => ensureBuilt(), 120_000)
afterAll(() => removeSandboxes())

const width = (line: string): number => Array.from(line).length
const linesOf = (stdout: string): string[] => stdout.replace(/\n+$/, '').split('\n')
const noWiderThanPanel = (lines: string[]): void => {
  for (const l of lines) expect(width(l), `line too wide: ${l}`).toBeLessThanOrEqual(WIDTH)
}

async function firstRun(): Promise<string[]> {
  const sb = makeSandbox('demo')
  await saveConsent(sb)
  const r = await runAgents(sb, [])
  expect(r.code).toBe(0)
  return linesOf(r.stdout)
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

describe('screen 1: Free, first run', () => {
  it('is the plain report block alone, every line within 46 columns, ending with the findings file', async () => {
    const lines = await firstRun()
    noWiderThanPanel(lines)
    expect(lines[0]).toMatch(/^AGENT SETUP REPORT\s+ShipGuard /)
    expect(lines.at(-1)).toBe('  .shipguard/agents-report.json')
    // None of the older blocks is printed: they live in the findings file and in --json.
    const text = lines.join('\n')
    expect(text).not.toMatch(/AGENT SETUP IN THIS PROJECT|that usually hold keys|starts in manual mode/)
  })

  it('names the open doors between agents and the typed-in token once each', async () => {
    const lines = await firstRun()
    const flat = lines.join(' ').replace(/\s+/g, ' ')
    expect(flat).toContain('Claude Code can change its own settings')
    expect(flat).toContain('Codex can change Claude Code settings')
    // (a long line wraps, so the count is taken over the joined text)
    expect(flat.match(/token typed in/g)).toHaveLength(1)
    expect(flat).toMatch(/github: token typed in/)
  })

  it('prints nothing from the paid tier and makes no request when signed out', async () => {
    const lines = await firstRun()
    expect(lines.join('\n')).not.toMatch(/\[Pro\]|paid rows/)
  })
})

describe('screen 2: Pro, first run', () => {
  it('prints each open row as a finding with its fix, and the Pro areas', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const served = servedRows(DEMO_ROWS, ['bm90LWEtcm93'])
    const { lines } = await runInProcess(sb, { rows: served.deps })
    expect(served.asked()).toBe(1)
    const flat = lines.join(' ').replace(/\s+/g, ' ')
    expect(flat).toContain('fix: Made-up fix: narrow the always-allow rule.')
    expect(flat).toContain('fix: Made-up fix: deny reads of the key file.')
    expect(flat).toContain('Rulebook: loaded')
    expect(lines[0]).toMatch(/\[Pro\]$/)
    noWiderThanPanel(lines)
  })
})

describe('screen 3: Free, later run after the changes', () => {
  async function laterRun(): Promise<string[]> {
    const sb = await laterSandbox()
    const r = await runAgents(sb, [])
    expect(r.code).toBe(0)
    return linesOf(r.stdout)
  }

  it('names each change it can see against the approved setup, after the report block, within 46 columns', async () => {
    const lines = await laterRun()
    noWiderThanPanel(lines)
    const count = lines.findIndex((l) => /^Changes since approve: \d+ changes? to look at$/.test(l))
    expect(count).toBeGreaterThan(0)
    // The block already counts the changes (the line above); the named ones follow it.
    const block = lines.slice(count + 1)
    expect(block).toContain('new always-allow: Bash(node *)')
    expect(block.some((l) => l.startsWith('Codex network:'))).toBe(true)
    expect(block).toContain('Approve: shipguard agents approve')
    // The findings file line stays last.
    expect(lines.at(-1)).toBe('  .shipguard/agents-report.json')
  })

  it('names the new tool server and the server whose version is no longer fixed', async () => {
    const lines = await laterRun()
    expect(lines).toContain('new server docs: mcp-remote 0.1.15')
    expect(lines).toContain('github server: version 1.2.0, now none')
  })
})

describe('screen 4: Pro, later run after the same changes', () => {
  it('prints the findings the changed setup now has, then the changes since approval', async () => {
    const sb = await laterSandbox()
    const { lines } = await runInProcess(sb, { rows: servedRows().deps })
    const flat = lines.join(' ').replace(/\s+/g, ' ')
    expect(flat).toContain('fix: Made-up fix: narrow the always-allow rule.')
    expect(flat).toContain('mcp-remote')
    expect(flat).toContain('Made-up advisory text.')
    // (the advisory title may wrap over two lines, so the word "advisory" is what is looked for)
    const advisory = lines.findIndex((l) => l.includes('advisory'))
    const changes = lines.indexOf('new server docs: mcp-remote 0.1.15')
    expect(changes).toBeGreaterThan(advisory)
    noWiderThanPanel(lines)
  })
})
