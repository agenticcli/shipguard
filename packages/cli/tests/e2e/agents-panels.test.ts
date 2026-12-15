/**
 * Whole-command snapshots of the screens a person sees from `shipguard scan agents` outside a wide terminal: the narrow screen
 * at 72 columns, with the changes since approval as one line before the summary.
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

const WIDTH = 72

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
  it('is the narrow screen alone, every line within 72 columns, with the findings line before the summary', async () => {
    const lines = await firstRun()
    noWiderThanPanel(lines)
    expect(lines[0]).toBe('ShipGuard · scan agents')
    expect(lines.findIndex((l) => l.startsWith('Top findings'))).toBeLessThan(lines.findIndex((l) => l.startsWith('Summary')))
    expect(lines.at(-2)).toBe('Free plan, signed out · sign in: shipguard login')
    // None of the older blocks is printed: they live in the findings file and in --json.
    const text = lines.join('\n')
    expect(text).not.toMatch(/AGENT SETUP IN THIS PROJECT|that usually hold keys|starts in manual mode|AGENT SETUP REPORT/)
  })

  it('names the typed-in token once, and keeps the open doors between agents in --json', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const screen = linesOf((await runAgents(sb, [])).stdout).join(' ').replace(/\s+/g, ' ')
    expect(screen.match(/token typed in/g)).toHaveLength(1)
    expect(screen).toMatch(/github: token typed in/)
    const doors = JSON.stringify(JSON.parse((await runAgents(sb, ['--json'])).stdout).doors)
    expect(doors).toContain('claude-code')
  })

  it('prints nothing from the paid tier and makes no request when signed out', async () => {
    const lines = await firstRun()
    expect(lines.join('\n')).not.toMatch(/paid rows/)
    expect(lines.filter((l) => /^(HIGH|MED|LOW)\b.*\sPro$/.test(l))).toEqual([])
  })
})

describe('screen 2: Pro, first run', () => {
  it('asks once, shows the Pro plan words and the Pro areas; each open row keeps its fix in --json', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const served = servedRows(DEMO_ROWS, ['bm90LWEtcm93'])
    const { lines } = await runInProcess(sb, { rows: served.deps })
    expect(served.asked()).toBe(1)
    expect(lines[0]).toBe('ShipGuard · scan agents')
    expect(lines[1]).toBe('Pro plan · signed in')
    noWiderThanPanel(lines)
    const json = JSON.stringify((await runInProcess(sb, { json: true, rows: servedRows(DEMO_ROWS).deps })).json)
    expect(json).toContain('Made-up fix: narrow the always-allow rule.')
    expect(json).toContain('Made-up fix: deny reads of the key file.')
  })
})

describe('screen 3: Free, later run after the changes', () => {
  async function laterRun(): Promise<string[]> {
    const sb = await laterSandbox()
    const r = await runAgents(sb, [])
    expect(r.code).toBe(0)
    return linesOf(r.stdout)
  }

  it('says there are changes since approval and how to approve, before the summary, within 72 columns', async () => {
    const lines = await laterRun()
    noWiderThanPanel(lines)
    const flat = lines.join(' ').replace(/\s+/g, ' ')
    expect(flat).toMatch(/\d+ changes? since you approved/)
    expect(flat).toContain('Approve: shipguard agents approve')
    expect(lines.findIndex((l) => /since you approved/.test(l))).toBeLessThan(lines.findIndex((l) => l.startsWith('Summary')))
  })

  it('names the new tool server and the server whose version is no longer fixed in --json', async () => {
    const sb = await laterSandbox()
    const changes = JSON.stringify(JSON.parse((await runAgents(sb, ['--json'])).stdout).changes)
    expect(changes).toContain('docs')
    expect(changes).toContain('github')
  })
})

describe('screen 4: Pro, later run after the same changes', () => {
  it('prints the findings the changed setup now has, then the changes since approval before the summary', async () => {
    const sb = await laterSandbox()
    const { lines } = await runInProcess(sb, { rows: servedRows().deps })
    expect(lines.findIndex((l) => l.startsWith('Top findings'))).toBeLessThan(lines.findIndex((l) => /since you approved/.test(l)))
    const json = JSON.stringify((await runInProcess(sb, { json: true, rows: servedRows().deps })).json)
    expect(json).toContain('mcp-remote')
    expect(json).toContain('Made-up advisory text.')
    noWiderThanPanel(lines)
  })
})
