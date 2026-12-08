/**
 * WP-30 release scope: the module REGISTERED in the shipped registry is a stub until the 0.15.0 stop flips one line. So a
 * release cut before that stop shows nothing of it: no command in `--help`, no `modules` key in the scan JSON, no token in
 * the rulebook request, no `NO_SWITCH_RULE` line. (The seam-scan tests check the request and the JSON through `scan`.)
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { REGISTRY, planModules, registerModuleCommands, requestFrameworks, settleModules } from '../../../src/modules/index.js'
import { createAgentInventory, module as shipped } from '../../../src/modules/agent-inventory/index.js'
import { cleanupTrees, mkTree, runCli } from '../../helpers/cli-fixture.js'

afterAll(cleanupTrees)

describe('the shipped registry', () => {
  it('holds agent-inventory as a stub: not built, no token, no command, no collector, no check', () => {
    expect(REGISTRY.find((m) => m.id === 'agent-inventory')).toBe(shipped)
    expect(shipped).toEqual({ id: 'agent-inventory', built: false })
    // agent-file-keys (F9) and packages (lockfile read) are core: built, no token. Every other module is still a stub.
    expect(REGISTRY.filter((m) => m.built).map((m) => m.id)).toEqual(['agent-file-keys', 'packages'])
  })

  it('plans nothing, sends no token (the same frameworks array comes back), registers no command and reports nothing', async () => {
    const plan = planModules({ env: {}, registry: REGISTRY.filter((m) => m.id !== 'agent-file-keys' && m.id !== 'packages') })
    expect(plan.candidates).toEqual([])
    const frameworks = ['nextjs']
    expect(requestFrameworks(plan, frameworks)).toBe(frameworks)
    expect(registerModuleCommands(plan, () => { throw new Error('a command was registered') }, new Set())).toEqual([])
    const active = settleModules(plan, [{ id: 'sgmod-agent-inventory.switch.on' }])
    expect(active.on).toEqual([])
    expect(await active.collect({ root: '/x', mode: 'full', files: [] })).toEqual([])
    expect(active.report()).toBeUndefined()
  })

  it('the built form is what the 0.15.0 stop turns on: a token, a command, a consent-gated user-level reader', () => {
    const built = createAgentInventory({ built: true }).module
    expect(built).toMatchObject({ id: 'agent-inventory', built: true, token: 'sgmod-agent-inventory', consent: 'user-level-read' })
    expect(built.command?.().name()).toBe('agent-inventory')
  })
})

describe('the built CLI (dist)', () => {
  it('--help does not list agent-inventory, and a scan --json has no `modules` key', async () => {
    const help = await runCli(['--help'], {})
    expect(help.stdout).not.toMatch(/agent-inventory/)
    const dir = mkTree({ 'package.json': '{"name":"x"}', 'src/a.ts': 'export const a = 1\n' })
    const scan = await runCli(['scan', '--json'], { cwd: dir })
    expect(scan.json).toBeDefined()
    expect('modules' in scan.json!).toBe(false)
  })

  it('a project with agent files: no `agentSetup` key, no agent-setup line on the screen, nothing written for a change line', async () => {
    const dir = mkTree({ 'package.json': '{"name":"x"}', '.mcp.json': '{"mcpServers":{"a":{}}}', '.claude/settings.json': '{"model":"x"}' })
    const json = await runCli(['scan', '--json'], { cwd: dir })
    expect('agentSetup' in json.json!).toBe(false)
    expect('modules' in json.json!).toBe(false)
    const screen = await runCli(['scan'], { cwd: dir })
    expect(screen.stdout).not.toMatch(/Agent setup/)
    expect(existsSync(join(dir, '.shipguard', 'agent-setup-last.json'))).toBe(false)
  })
})
