/**
 * consent: `--yes`, environment variables, a run without a terminal and a hand-written
 * consent file cannot create consent. (A pseudo-terminal can; nothing here says otherwise.) Without consent nothing outside
 * the project is read; the answer comes from the person at a terminal.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hasConsent } from '../../../src/modules/consent.js'
import { inventoryCommand, runInventory } from '../../../src/modules/agent-inventory/command.js'
import { inventoryLines } from '../../../src/modules/agent-inventory/inventory.js'
import { FAKE_NPM_TOKEN, putAll, tmp } from './fixtures.js'

let home: string
let project: string
let dir: string
beforeEach(() => {
  home = tmp('home')
  project = tmp('proj')
  dir = tmp('cfg')
  putAll(home, { '.claude/skills/private-client-name/SKILL.md': '# s', '.npmrc': `//r/:_authToken=${FAKE_NPM_TOKEN}\n` })
  putAll(project, { '.claude/skills/a/SKILL.md': '# a', '.mcp.json': '{"mcpServers":{"x":{}}}' })
})
afterEach(() => {
  vi.unstubAllEnvs()
  for (const d of [home, project, dir]) rmSync(d, { recursive: true, force: true })
})

const run = (consent: object = {}, extra: object = {}) => runInventory({ cwd: project, home, consent: { dir, ...consent }, ...extra })

describe('a coding agent or safe mode is never asked', () => {
  it.each([['agent', { agent: true }], ['safe mode', { safeMode: true }]])('%s: nothing is asked, no grant is written, one line says a person must run it', async (_n, extra) => {
    const ask = vi.fn(async () => true)
    const r = await run({ isTerminal: () => true, ask }, extra)
    expect(ask).not.toHaveBeenCalled()
    expect(r.consent).toBe('none')
    expect(r.inventory.user).toBeNull()
    expect(r.notes).toHaveLength(1)
    expect(r.notes[0]).toContain('person')
    expect(r.notes[0]).toContain('`shipguard agent-inventory`')
    expect(hasConsent('user-level-read', { dir })).toBe(false)
    expect(existsSync(join(dir, 'consent.json'))).toBe(false)
    expect(existsSync(join(dir, 'consent.key'))).toBe(false)
  })

  it('a yes a person gave earlier keeps working when an agent runs the command', async () => {
    expect((await run({ isTerminal: () => true, ask: async () => true })).consent).toBe('recorded')
    const ask = vi.fn(async () => true)
    const r = await run({ isTerminal: () => true, ask }, { agent: true })
    expect(ask).not.toHaveBeenCalled()
    expect(r.consent).toBe('already')
    expect(r.inventory.userState).toBe('read')
    expect(r.notes).toEqual([])
  })

  it('the command hands the agent and safe-mode state to the inventory', () => {
    const src = readFileSync(join(__dirname, '../../../src/modules/agent-inventory/command.ts'), 'utf8')
    expect(src).toMatch(/\.\.\.askBlockers\(\)/)
    const ctx = readFileSync(join(__dirname, '../../../src/core/run-context.ts'), 'utf8')
    expect(ctx).toMatch(/agent:\s*detectAgent\(\) !== 'none'/)
    expect(ctx).toMatch(/safeMode:\s*isSafeMode\(\)/)
  })
})

describe('no consent: nothing outside the project is read', () => {
  it('a run without a terminal reads only the project, says why, and writes no consent', async () => {
    const r = await run({ isTerminal: () => false, ask: async () => true })
    expect(r.consent).toBe('none')
    expect(r.inventory.userState).toBe('not-read')
    expect(r.inventory.user).toBeNull()
    expect(r.inventory.project).toMatchObject({ skills: 1, mcpFiles: 1, mcpServers: 1 })
    expect(r.notes.join(' ')).toContain('terminal')
    expect(existsSync(join(dir, 'consent.json'))).toBe(false)
    expect(inventoryLines(r.inventory).join('\n')).toContain('not read (no consent)')
  })

  it('--yes does not exist: the command refuses the option and records nothing', async () => {
    const cmd = inventoryCommand({ home: () => home }).exitOverride().configureOutput({ writeErr: () => {}, writeOut: () => {} })
    await expect(cmd.parseAsync(['node', 'agent-inventory', '--yes'])).rejects.toThrow(/unknown option/)
    expect(hasConsent('user-level-read', { dir })).toBe(false)
  })

  it('environment variables do not answer for the person', async () => {
    for (const name of ['SHIPGUARD_YES', 'SHIPGUARD_CONSENT', 'SHIPGUARD_ASSUME_YES', 'YES', 'CI', 'SHIPGUARD_CONSENT_USER_LEVEL_READ']) vi.stubEnv(name, '1')
    const r = await run()
    expect(r.consent).toBe('none')
    expect(r.inventory.user).toBeNull()
  })

  it('a hand-written consent file (even one that looks right) is refused', async () => {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    writeFileSync(join(dir, 'consent.json'), JSON.stringify({ version: 1, grants: { 'user-level-read': { at: new Date().toISOString(), proof: 'a'.repeat(64) } } }), { mode: 0o600 })
    writeFileSync(join(dir, 'consent.key'), 'b'.repeat(64) + '\n', { mode: 0o600 })
    expect(hasConsent('user-level-read', { dir })).toBe(false)
    const r = await run({ isTerminal: () => false })
    expect(r.consent).toBe('none')
    expect(r.inventory.user).toBeNull()
  })

  it('a "no" at the terminal records nothing and reads nothing', async () => {
    const r = await run({ isTerminal: () => true, ask: async () => false })
    expect(r.consent).toBe('none')
    expect(r.inventory.user).toBeNull()
    expect(hasConsent('user-level-read', { dir })).toBe(false)
  })
})

describe('consent from a terminal', () => {
  it('a yes is asked once, stored, used for the user-level counts, and not asked again', async () => {
    const ask = vi.fn().mockResolvedValue(true)
    const first = await run({ isTerminal: () => true, ask })
    expect(first.consent).toBe('recorded')
    expect(first.inventory.userState).toBe('read')
    expect(first.inventory.user).toMatchObject({ skills: 1, npmrc: { present: true, tokenLine: true } })
    const second = await run({ isTerminal: () => false, ask })
    expect(second.consent).toBe('already')
    expect(second.inventory.user?.skills).toBe(1)
    expect(ask).toHaveBeenCalledTimes(1)
  })

  it('the output (JSON and lines) holds counts only: no path, no item name, no secret value', async () => {
    const r = await run({ isTerminal: () => true, ask: async () => true })
    const text = JSON.stringify(r) + '\n' + inventoryLines(r.inventory).join('\n')
    for (const leak of [home, project, 'private-client-name', FAKE_NPM_TOKEN, '.claude']) expect(text, leak).not.toContain(leak)
    expect(readFileSync(join(dir, 'consent.json'), 'utf8')).not.toContain(home)
  })
})
