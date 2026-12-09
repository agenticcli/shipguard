/** WP-30 through the seam: the token switch, the consent gate, 0 reads before consent (fs spy), no process or network. */
import { readdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FileInfo } from '@agenticcli/shared'
import { planModules, requestFrameworks, settleModules } from '../../../src/modules/index.js'
import { createAgentInventory, TOKEN } from '../../../src/modules/agent-inventory/index.js'
import { acceptVirtualFiles, newVirtualBudget } from '../../../src/modules/virtual-path.js'
import { putAll, tmp } from './fixtures.js'

const reads = vi.hoisted(() => ({ paths: [] as string[] }))
vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>()
  const spy = <F extends (...a: never[]) => unknown>(fn: F): F => ((...a: unknown[]) => {
    if (typeof a[0] === 'string') reads.paths.push(a[0])
    return (fn as (...b: unknown[]) => unknown)(...a)
  }) as unknown as F
  return {
    ...real,
    openSync: spy(real.openSync), lstatSync: spy(real.lstatSync), statSync: spy(real.statSync), readdirSync: spy(real.readdirSync),
    readFileSync: spy(real.readFileSync), existsSync: spy(real.existsSync), opendirSync: spy(real.opendirSync), accessSync: spy(real.accessSync),
  }
})

let home: string
let root: string
beforeEach(() => {
  home = tmp('home')
  root = tmp('root')
  putAll(home, { '.claude/settings.json': '{}', '.claude/skills/a/SKILL.md': '# a', '.npmrc': 'registry=https://npm.corp.example/\n' })
  reads.paths.length = 0
})
afterEach(() => {
  rmSync(home, { recursive: true, force: true })
  rmSync(root, { recursive: true, force: true })
})

const file = (rel: string, content = ''): FileInfo => ({ path: join(root, rel), relativePath: rel, content })
const SWITCH = [{ id: `${TOKEN}.switch.on` }]
const ctx = (files: FileInfo[] = [], mode: 'full' | 'changed' = 'full') => ({ root, mode, files })

describe('the Pro switch', () => {
  it('has the token sgmod-agent-inventory and it is sent in the rulebook request', () => {
    const { module: mod } = createAgentInventory({ built: true, home: () => home, hasConsent: () => true })
    expect(mod.token).toBe('sgmod-agent-inventory')
    expect(requestFrameworks(planModules({ env: {}, registry: [mod] }), ['nextjs'])).toEqual(['nextjs', 'sgmod-agent-inventory'])
  })

  it('is off without the switch rule (NO_SWITCH_RULE) and with SHIPGUARD_OFF; it reads nothing', async () => {
    const { module: mod } = createAgentInventory({ built: true, home: () => home, hasConsent: () => true })
    const cases: Array<[NodeJS.ProcessEnv, Array<{ id: string }> | undefined]> = [[{}, undefined], [{}, [{ id: 'generic.secrets.a' }]], [{ SHIPGUARD_OFF: 'agent-inventory' }, SWITCH]]
    for (const [env, rules] of cases) {
      const active = settleModules(planModules({ env, registry: [mod] }), rules, { hasConsent: () => true })
      expect(active.on).toEqual([])
      expect(await active.collect(ctx())).toEqual([])
    }
    expect(reads.paths).toEqual([])
    expect(settleModules(planModules({ env: {}, registry: [mod] }), undefined).report()?.off).toEqual([{ id: 'agent-inventory', reason: 'NO_SWITCH_RULE' }])
  })

  it('is on with the switch rule in the verified rules, and its user-level files pass the seam checks', async () => {
    const { module: mod } = createAgentInventory({ built: true, home: () => home, hasConsent: () => true })
    const active = settleModules(planModules({ env: {}, registry: [mod] }), SWITCH, { hasConsent: () => true })
    expect(active.on.map((m) => m.id)).toEqual(['agent-inventory'])
    const files = await active.collect(ctx())
    expect(files.map((f) => f.relativePath).sort()).toEqual(['@agent-home/npmrc/1', '@agent-home/settings-json/1', '@agent-home/skill-md/1'])
    expect(acceptVirtualFiles('agent-inventory', files, newVirtualBudget())).toHaveLength(3)
  })
})

describe('0 reads outside the scan root before consent (fs spy)', () => {
  it('without consent the module touches no path at all, and the seam says so', async () => {
    const { module: mod } = createAgentInventory({ built: true, home: () => home, hasConsent: () => false })
    const active = settleModules(planModules({ env: {}, registry: [mod] }), SWITCH, { hasConsent: () => false })
    const files = await active.collect(ctx([file('.mcp.json', '{"mcpServers":{"a":{}}}')]))
    expect(files).toEqual([])
    expect(reads.paths).toEqual([])
    expect(active.notices.join(' ')).toContain('no consent is recorded')
    expect(active.report()?.noConsent).toEqual(['agent-inventory'])
  })

  it('a direct call to the user-level reader without consent returns nothing and reads nothing (it checks the consent itself)', () => {
    const { module: mod } = createAgentInventory({ built: true, home: () => home, hasConsent: () => false })
    expect(mod.collectUserLevel!(ctx())).toEqual([])
    expect(reads.paths).toEqual([])
  })

  it('after consent the reads happen, and all of them are under the home folder', async () => {
    const { module: mod } = createAgentInventory({ built: true, home: () => home, hasConsent: () => true })
    await mod.collectUserLevel!(ctx())
    expect(reads.paths.length).toBeGreaterThan(0)
    expect(reads.paths.every((p) => p.startsWith(home))).toBe(true)
  })

  it('the project part reads nothing: it counts the files the scan already has', () => {
    const { module: mod, getInventory } = createAgentInventory({ built: true, home: () => home, hasConsent: () => false })
    const out = mod.collect!(ctx([file('.claude/skills/x/SKILL.md', '# x'), file('.mcp.json', '{"mcpServers":{"a":{},"b":{}}}'), file('src/a.ts', 'x')]))
    expect(out).toEqual([])
    expect(reads.paths).toEqual([])
    expect(getInventory()?.project).toEqual({ settings: 0, skills: 1, plugins: 0, mcpFiles: 1, mcpServers: 2, instructions: 0, partial: false })
  })
})

describe('inventory state (the numbers the agent card reads)', () => {
  it('a changed-files scan is marked partial; user-level counts appear only after the user-level read', async () => {
    const { module: mod, getInventory } = createAgentInventory({ built: true, home: () => home, hasConsent: () => true })
    mod.collect!(ctx([file('.claude/settings.json', '{}')], 'changed'))
    expect(getInventory()).toMatchObject({ project: { settings: 1, partial: true }, userState: 'not-read', user: null })
    await mod.collectUserLevel!(ctx())
    expect(getInventory()).toMatchObject({ userState: 'read', user: { settings: 1, skills: 1 } })
  })

  it('the copy handed out cannot change the module state', () => {
    const { module: mod, getInventory } = createAgentInventory({ built: true, home: () => home, hasConsent: () => true })
    mod.collect!(ctx([file('.mcp.json', '{}')]))
    getInventory()!.project.mcpFiles = 99
    expect(getInventory()!.project.mcpFiles).toBe(1)
  })
})

describe('the module starts nothing and contacts nothing', () => {
  it('no source file of the module uses a process, a socket, fetch, telemetry, eval or a write', () => {
    const dir = join(__dirname, '..', '..', '..', 'src', 'modules', 'agent-inventory')
    const forbidden = /child_process|node:net|node:http|node:https|node:dgram|node:tls|\bfetch\s*\(|XMLHttpRequest|WebSocket|telemetry|\beval\s*\(|new Function|\bspawn|\bexecFile|\bexecSync|writeFileSync|appendFile|mkdirSync|unlinkSync|renameSync|rmSync/
    for (const name of readdirSync(dir)) {
      const code = readFileSync(join(dir, name), 'utf8').split('\n').filter((l) => !l.trim().startsWith('*') && !l.trim().startsWith('//') && !l.trim().startsWith('/*')).join('\n')
      expect(code, name).not.toMatch(forbidden)
    }
  })
})
