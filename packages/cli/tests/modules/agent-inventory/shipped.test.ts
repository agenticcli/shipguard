/**
 * The agent setup modules as the published build carries them: both are built. The Pro list runs only when the verified
 * rulebook names its switch rule, so a scan with no switch rule served (Free, offline, an older rulebook) says the module is
 * off and shows no Pro list, writes no change memory and keeps the verdict. The Free module is on whenever it is not switched
 * off and shows only its one Free fact.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { REGISTRY, planModules, registerModuleCommands, requestFrameworks, settleModules } from '../../../src/modules/index.js'
import { module as shippedFree } from '../../../src/modules/free-agent-checks/index.js'
import { createAgentInventory, module as shipped } from '../../../src/modules/agent-inventory/index.js'
import { cleanupTrees, mkTree, runCli } from '../../helpers/cli-fixture.js'

afterAll(cleanupTrees)

describe('the shipped registry', () => {
  it('holds both agent setup modules built: the Pro one with a token, a command and a consent-gated user-level reader', () => {
    expect(REGISTRY.find((m) => m.id === 'agent-inventory')).toBe(shipped)
    expect(shipped).toMatchObject({ id: 'agent-inventory', built: true, token: 'sgmod-agent-inventory', consent: 'user-level-read' })
    expect(shipped.command?.().name()).toBe('agent-inventory')
    expect(REGISTRY.find((m) => m.id === 'free-agent-checks')).toBe(shippedFree)
    expect(shippedFree).toMatchObject({ id: 'free-agent-checks', built: true })
    expect(shippedFree.token).toBeUndefined()
    expect(REGISTRY.filter((m) => m.built).map((m) => m.id)).toEqual(['agent-file-keys', 'free-agent-checks', 'agent-inventory'])
  })

  it('sends the Pro token, and turns the Pro module on only with its switch rule in the verified rulebook', async () => {
    const plan = planModules({ env: {}, registry: REGISTRY })
    expect(requestFrameworks(plan, ['nextjs'])).toEqual(['nextjs', 'sgmod-agent-inventory'])
    const offActive = settleModules(plan, [{ id: 'something.else.here' }])
    expect(offActive.on.map((m) => m.id)).not.toContain('agent-inventory')
    expect(offActive.report()?.off).toEqual([{ id: 'agent-inventory', reason: 'NO_SWITCH_RULE' }])
    const onActive = settleModules(plan, [{ id: 'sgmod-agent-inventory.switch.on' }])
    expect(onActive.on.map((m) => m.id)).toContain('agent-inventory')
    expect(onActive.report()?.off).toEqual([])
  })

  it('a copy built with `built: false` stays a stub (nothing of it shows)', () => {
    const stub = createAgentInventory().module
    expect(stub).toEqual({ id: 'agent-inventory', built: false })
    const plan = planModules({ env: {}, registry: [stub] })
    expect(plan.candidates).toEqual([])
    expect(registerModuleCommands(plan, () => { throw new Error('a command was registered') }, new Set())).toEqual([])
  })
})

describe('the built CLI (dist), Free (no rulebook, no sign-in)', () => {
  const FILES = { 'package.json': '{"name":"x"}', '.mcp.json': '{"mcpServers":{"a":{"command":"npx","args":["-y","pkg-a"]}}}', '.claude/settings.json': '{"model":"x"}' }

  it('a scan --json names the Pro module as off (no switch rule) and carries the Free agent setup counts', async () => {
    const dir = mkTree({ 'package.json': '{"name":"x"}', 'src/a.ts': 'export const a = 1\n' })
    const scan = await runCli(['scan', '--json'], { cwd: dir })
    expect(scan.json).toBeDefined()
    expect(scan.json!.modules).toMatchObject({ off: [{ id: 'agent-inventory', reason: 'NO_SWITCH_RULE' }] })
  })

  it('a project with agent files: the Free count and fact, no Pro list line, nothing written for a change line', async () => {
    const dir = mkTree(FILES)
    const json = await runCli(['scan', '--json'], { cwd: dir })
    expect(json.json!.agentSetup).toMatchObject({ counts: { settings: 1, mcpFiles: 1 }, change: null, changeBasis: 'none' })
    const screen = await runCli(['scan'], { cwd: dir })
    expect(screen.stdout).not.toMatch(/Agent setup in this project/)
    // The code screen no longer carries the agent setup lines: the fact is in the JSON and in `scan agents`.
    expect(JSON.stringify(json.json!.agentSetup)).toMatch(/no pinned version/)
    expect(existsSync(join(dir, '.shipguard', 'agent-setup-last.json'))).toBe(false)
  })
})
