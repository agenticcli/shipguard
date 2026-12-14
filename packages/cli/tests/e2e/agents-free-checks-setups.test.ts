/**
 * `shipguard agents`, Free checks end to end on setups that are common and careful:
 *   - the sandbox is on and no shell command is denied: the "block shell commands or use the sandbox" check is followed;
 *   - only Claude Code is installed (no Codex): the server and hook checks read followed, not "not checked".
 * Every file here is made up.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { ensureBuilt, makeSandbox, removeSandboxes, type Sandbox } from './helpers/agents-harness.js'
import { runInProcess } from './helpers/agents-inproc.js'

vi.setConfig({ testTimeout: 60_000 })
beforeAll(() => ensureBuilt(), 120_000)
afterAll(() => removeSandboxes())

type Check = { id: string; status: string; reason?: string }
type Dim = { id: string; checks: Check[] }
const dims = async (sb: Sandbox): Promise<Dim[]> => ((await runInProcess(sb, { json: true })).json as { report: { dimensions: Dim[] } }).report.dimensions
const check = (d: Dim[], id: string): Check | undefined => d.flatMap((x) => x.checks).find((c) => c.id === id)

function put(sb: Sandbox, where: 'home' | 'project', rel: string, value: unknown): void {
  const file = join(sb[where], rel)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(value))
}

describe('sandbox on, no shell command denied', () => {
  it('the shell check is followed when the sandbox is on, and not followed when it is off', async () => {
    const on = makeSandbox('bare', { keyFiles: false })
    put(on, 'home', '.claude/settings.json', { sandbox: { enabled: true } })
    const a = await dims(on)
    expect(check(a, 'permissions.bash-deny')?.status).toBe('followed')

    const off = makeSandbox('bare', { keyFiles: false })
    put(off, 'home', '.claude/settings.json', { sandbox: { enabled: false } })
    expect(check(await dims(off), 'permissions.bash-deny')?.status).toBe('not-followed')

    const unset = makeSandbox('bare', { keyFiles: false })
    put(unset, 'home', '.claude/settings.json', { permissions: { defaultMode: 'default' } })
    expect(check(await dims(unset), 'permissions.bash-deny')?.status).toBe('not-followed')
  })
})

describe('Claude Code only (no Codex installed)', () => {
  it('the server and hook checks read followed on a setup with no servers and no hooks', async () => {
    const sb = makeSandbox('bare', { keyFiles: false })
    put(sb, 'home', '.claude/settings.json', { sandbox: { enabled: true }, permissions: { defaultMode: 'default' } })
    const d = await dims(sb)
    const wildcard = check(d, 'servers.wildcard-approval')
    const hooks = check(d, 'servers.hook-repo-count')
    expect(wildcard, JSON.stringify(wildcard)).toMatchObject({ status: 'followed' })
    expect(hooks, JSON.stringify(hooks)).toMatchObject({ status: 'followed' })
    const notChecked = d.filter((x) => x.id === 'mcp' || x.id === 'hooks').flatMap((x) => x.checks).filter((c) => c.status === 'not-checked')
    expect(notChecked.map((c) => `${c.id}: ${c.reason ?? ''}`)).toEqual([])
  })
})
