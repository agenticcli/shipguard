/**
 * The published shape (schema/agent-reach.json) covers the parts that sit next to the agentReach block: the project
 * setup, the doors, the key-file names and the change check. Real output of each producer is checked against it.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { runAgents } from '../../../src/commands/agents.js'
import { claudeResolver } from '../../../src/modules/agent-card/resolve-claude.js'
import { codexResolver } from '../../../src/modules/agent-card/resolve-codex.js'
import { findDoorsWithNotSeen as findDoors, readProjectAdds } from '../../../src/modules/agent-card/doors.js'
import { gatherReach } from '../../../src/modules/agent-card/reach-input.js'
import { agentSetupJson } from '../../../src/modules/agent-card/screen.js'
import { approveSetup, checkSetup } from '../../../src/modules/change-guard/index.js'
import { HOME, PROJECT, ctx, memoryReader, J } from './fixtures.js'
import { validateAgentReach, validateDefinition } from './schema-check.js'

let root: string
let home: string
let proj: string
let lockDir: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'schemaadd-'))
  home = join(root, 'home')
  proj = join(root, 'proj')
  lockDir = join(root, 'lock')
  mkdirSync(join(proj, '.claude'), { recursive: true })
  mkdirSync(join(home, '.ssh'), { recursive: true })
  mkdirSync(lockDir, { recursive: true })
  writeFileSync(join(proj, '.claude', 'settings.json'), J({ permissions: { allow: ['Bash(ls)', 'Bash(*)'] } }))
  writeFileSync(join(proj, '.mcp.json'), J({ mcpServers: { one: { command: 'node', args: ['server.js'] } } }))
  writeFileSync(join(home, '.ssh', 'id_ed25519'), 'not a real key')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

describe('agents --json body', () => {
  it('the agentReach block and the home-folder statement fit the shape, with and without a yes', async () => {
    for (const yes of [false, true]) {
      const out = await runAgents({ json: true }, { projectDir: proj, homeDir: home, consent: async () => yes, lockDir })
      const body = out.json as { agentReach: unknown; homeFolder: { read: boolean } }
      expect(validateAgentReach(body.agentReach)).toEqual([])
      expect(body.homeFolder.read).toBe(yes)
    }
  })
})

describe('agentSetup', () => {
  it('real output fits, with and without a yes', async () => {
    for (const yes of [false, true]) {
      const g = await gatherReach({ projectDir: proj, homeDir: home, consent: async () => yes })
      const json = agentSetupJson(g.project)
      expect(validateDefinition('agentSetup', json)).toEqual([])
      expect(json.allowRules.runAnything).toBeGreaterThan(0)
    }
  })

  it('rejects a field outside the shape, and a rule text smuggled in', () => {
    const base = { scope: 'project', machine: 'read', allowRules: { total: 1, runAnything: 0 }, projectAdds: { servers: 0, hooks: 0 }, notJudged: [], plugins: { state: 'none', count: 0, names: [] }, toolDescriptions: 'not-read', personStep: 'x' }
    expect(validateDefinition('agentSetup', base)).toEqual([])
    expect(validateDefinition('agentSetup', { ...base, detail: { allowFile: 'x' } })).not.toEqual([])
    expect(validateDefinition('agentSetup', { ...base, machine: 'maybe' })).not.toEqual([])
    expect(validateDefinition('agentSetup', { ...base, toolDescriptions: 'read' })).not.toEqual([])
  })
})

describe('keyFiles', () => {
  it('real output fits, found and not found', async () => {
    const yes = await gatherReach({ projectDir: proj, homeDir: home, consent: async () => true })
    expect(yes.facts.keyFiles.names).toContain('~/.ssh/id_ed25519')
    expect(validateDefinition('keyFiles', yes.facts.keyFiles)).toEqual([])
    const no = await gatherReach({ projectDir: proj, homeDir: home, consent: async () => false })
    expect(no.facts.keyFiles.names).toEqual([])
    expect(validateDefinition('keyFiles', no.facts.keyFiles)).toEqual([])
  })

  it('has names only: no content, no folder listing', () => {
    expect(validateDefinition('keyFiles', { names: ['~/.ssh/id_ed25519'], contents: 'x' })).not.toEqual([])
    expect(validateDefinition('keyFiles', { names: [], looked: 'everywhere' })).not.toEqual([])
  })
})

describe('doors', () => {
  const CC_LINK = `${HOME}/.local/bin/claude`
  const CX_LINK = `${HOME}/.local/bin/codex`
  const CX_PKG = `${HOME}/.local/lib/node_modules/@openai/codex/package.json`
  const files = {
    [`${PROJECT}/.git`]: 'gitdir: /x',
    [CX_PKG]: J({ name: '@openai/codex', version: '0.140.0' }),
    [`${HOME}/.codex/config.toml`]: `sandbox_mode = "workspace-write"\n[projects."${PROJECT}"]\ntrust_level = "trusted"\n`,
    [`${PROJECT}/.mcp.json`]: J({ mcpServers: { one: { command: 'node', args: ['server.js'] } } }),
    [`${PROJECT}/.claude/settings.json`]: J({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'true' }] }] } }),
  }
  const links = { [CC_LINK]: `${HOME}/.local/share/claude/versions/2.1.300`, [CX_LINK]: '../lib/node_modules/@openai/codex/bin/codex.js' }

  it('real output with doors, project additions and not-judged entries fits', () => {
    const reader = memoryReader(files, links)
    const r = findDoors({ claude: claudeResolver.resolve(reader, ctx()), codex: codexResolver.resolve(reader, ctx()), adds: readProjectAdds(reader, PROJECT), platform: 'linux' })
    expect(r.doors.length).toBeGreaterThan(0)
    expect(r.projectAdds.length).toBeGreaterThan(0)
    expect(validateDefinition('doors', r)).toEqual([])
    const open = findDoors({ claude: claudeResolver.resolve(memoryReader(files, { [CC_LINK]: `${HOME}/.local/share/claude/versions/2.1.250` }), ctx()), codex: null, adds: readProjectAdds(reader, PROJECT), platform: 'linux' })
    expect(open.unsettled.length).toBeGreaterThan(0)
    expect(validateDefinition('doors', open)).toEqual([])
  })

  it('an empty result fits, a door with a made-up field does not', () => {
    expect(validateDefinition('doors', { doors: [], projectAdds: [], unsettled: [], notSeen: [] })).toEqual([])
    const reader = memoryReader(files, links)
    const r = findDoors({ claude: claudeResolver.resolve(reader, ctx()), codex: codexResolver.resolve(reader, ctx()), adds: readProjectAdds(reader, PROJECT), platform: 'linux' })
    expect(validateDefinition('doors', { ...r, doors: [{ ...r.doors[0]!, extra: 1 }] })).not.toEqual([])
  })
})

describe('changes', () => {
  const approveNow = async (): Promise<void> => {
    const g = await gatherReach({ projectDir: proj, homeDir: home, consent: async () => false })
    expect(approveSetup(g.setup, '2026-12-14T10:00:00.000Z', '0.0.0', lockDir).ok).toBe(true)
  }

  it('every answer of the check fits: missing lock, not approved, quiet, changes', async () => {
    const g0 = await gatherReach({ projectDir: proj, homeDir: home, consent: async () => false })
    const missing = checkSetup(g0.setup, { dir: lockDir })
    expect(missing.state).toBe('lock-missing')
    expect(validateDefinition('changes', missing)).toEqual([])

    await approveNow()
    const quiet = checkSetup(g0.setup, { dir: lockDir })
    expect(quiet.state).toBe('quiet')
    expect(validateDefinition('changes', quiet)).toEqual([])

    // The setup now has one more rule that lets an agent run anything without asking.
    const g1 = structuredClone(g0.setup)
    expect(g1.agents.length).toBeGreaterThan(0)
    g1.agents[0]!.allowRules.push({ rule: 'Bash', runsAnything: true, scope: 'project' })
    const moved = checkSetup(g1, { dir: lockDir })
    expect(moved.state).toBe('changes')
    expect(validateDefinition('changes', moved)).toEqual([])
  })

  it('a lock that cannot be trusted fits too (tampered, unknown layout)', async () => {
    await approveNow()
    const g = await gatherReach({ projectDir: proj, homeDir: home, consent: async () => false })
    writeFileSync(join(lockDir, 'agent.lock.json'), '{ not json')
    const bad = checkSetup(g.setup, { dir: lockDir })
    expect(bad.state).not.toBe('quiet')
    expect(validateDefinition('changes', bad)).toEqual([])
    writeFileSync(join(lockDir, 'agent.lock.json'), J({ schema: 'shipguard-agent-lock/9' }))
    const unknown = checkSetup(g.setup, { dir: lockDir })
    expect(unknown.state).toBe('lock-unknown')
    expect(validateDefinition('changes', unknown)).toEqual([])
  })

  it('rejects a state that is not one of the known answers', () => {
    expect(validateDefinition('changes', { state: 'all-fine' })).not.toEqual([])
    expect(validateDefinition('changes', { state: 'quiet', secret: 'x' })).not.toEqual([])
  })
})
