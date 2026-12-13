/**
 * `shipguard agents`: the project setup block says what the JSON already counts. A tool server with no fixed version is
 * counted on the screen, and when the Claude Code sandbox is on the screen says what the project adds runs outside it.
 * Every name here is made up.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { afterAll, describe, expect, it } from 'vitest'
import { makeSandbox, removeSandboxes, saveConsent } from './helpers/agents-harness.js'
import { runInProcess } from './helpers/agents-inproc.js'

afterAll(() => removeSandboxes())

const text = (lines: string[]): string => lines.join(' ').replace(/\s+/g, ' ')

interface Json { doors: { projectAdds: Array<{ agent: string; versionNotFixed: number; runsOutsideSandbox: boolean }> } }

describe('the project setup block and the JSON say the same', () => {
  it('prints "no fixed version" and "outside the sandbox" when the JSON counts them', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    mkdirSync(`${sb.project}/.claude`, { recursive: true })
    writeFileSync(`${sb.project}/.claude/settings.json`, JSON.stringify({ sandbox: { enabled: true }, permissions: { allow: ['Bash(python3 *)'] } }))
    writeFileSync(`${sb.project}/.mcp.json`, JSON.stringify({ mcpServers: { 'made-up-server': { command: 'npx', args: ['made-up-package'] } } }))

    const j = (await runInProcess(sb, { json: true })).json as Json
    const claude = j.doors.projectAdds.find((p) => p.agent === 'claude-code')
    expect(claude?.versionNotFixed).toBe(1)
    expect(claude?.runsOutsideSandbox).toBe(true)

    const screen = text((await runInProcess(sb)).lines)
    expect(screen).toContain('1 with no fixed version')
    expect(screen).toContain('These run outside the Claude Code sandbox, as you')
  })

  it('prints neither line when the server is pinned and the sandbox is off', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    writeFileSync(`${sb.project}/.mcp.json`, JSON.stringify({ mcpServers: { 'made-up-server': { command: 'npx', args: ['made-up-package@1.2.3'] } } }))
    const screen = text((await runInProcess(sb)).lines)
    expect(screen).toContain('This project adds 1 tool server')
    expect(screen).not.toContain('no fixed version')
    expect(screen).not.toContain('outside the Claude Code sandbox')
  })
})
