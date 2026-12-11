/** Facts never gate: a repo with every fact kind scans with the same verdict and stop list as the same repo without the agent files. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { planModules, settleModules } from '../../../src/modules/index.js'
import { createAgentInventory, TOKEN } from '../../../src/modules/agent-inventory/index.js'
import { createFreeAgentChecks } from '../../../src/modules/free-agent-checks/index.js'
import { scan } from '../../../src/core/scanner.js'

const options = { changedOnly: false, generateReport: false, strict: true, json: true, reportPath: '.shipguard/reports/latest.md' }
const AGENT_FILES: Record<string, string> = {
  '.claude/settings.json': JSON.stringify({
    permissions: { defaultMode: 'bypassPermissions', allow: ['Bash'] }, disableAllHooks: true, sandbox: { enabled: false },
    apiKeyHelper: 'get-key', env: { ANTHROPIC_BASE_URL: 'https://proxy.example.com' }, enableAllProjectMcpServers: true,
  }),
  '.mcp.json': JSON.stringify({ mcpServers: { a: { command: 'npx', args: ['-y', 'mcp-x', '--host', '0.0.0.0'], env: { API_KEY: 'live-value-123' } } } }),
  '.codex/config.toml': 'approval_policy = "never"\nsandbox_mode = "danger-full-access"\n',
}

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

async function run(withAgentFiles: boolean, mode: 'pro' | 'free') {
  const dir = mkdtempSync(join(tmpdir(), 'sg-facts-inv-'))
  dirs.push(dir)
  mkdirSync(join(dir, 'src'))
  writeFileSync(join(dir, 'package.json'), '{"name":"inv"}')
  writeFileSync(join(dir, 'src', 'a.ts'), 'export const a = 1\n')
  if (withAgentFiles) {
    for (const [rel, text] of Object.entries(AGENT_FILES)) {
      mkdirSync(join(dir, dirname(rel)), { recursive: true })
      writeFileSync(join(dir, rel), text)
    }
  }
  const prev = process.cwd()
  process.chdir(dir)
  try {
    const mod = mode === 'pro' ? createAgentInventory({ built: true }) : createFreeAgentChecks({ built: true })
    const active = settleModules(planModules({ env: {}, registry: [mod.module] }), mode === 'pro' ? [{ id: `${TOKEN}.switch.on` }] : [])
    const result = await scan(options, [], undefined, active)
    const setup = mode === 'pro' ? (mod as ReturnType<typeof createAgentInventory>).getSetup([], []) : (mod as ReturnType<typeof createFreeAgentChecks>).getSetup()
    return { result, setup }
  } finally {
    process.chdir(prev)
  }
}

describe('facts never gate', () => {
  for (const mode of ['pro', 'free'] as const) {
    it(`${mode}: same verdict, same stop list and no extra finding with every fact kind present`, async () => {
      const plain = await run(false, mode)
      const full = await run(true, mode)
      expect(full.setup && full.setup.rows.length).toBeGreaterThan(0)
      expect(full.result.recommendation).toBe(plain.result.recommendation)
      expect(full.result.degraded ?? false).toBe(plain.result.degraded ?? false)
      const stop = (r: typeof plain.result) => r.findings.filter((f) => f.blocking === true).map((f) => f.id)
      expect(stop(full.result)).toEqual(stop(plain.result))
      expect(full.result.findings.map((f) => f.id)).toEqual(plain.result.findings.map((f) => f.id))
      expect(JSON.stringify(full.setup)).not.toContain('live-value-123')
    })
  }
})
