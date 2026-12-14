/**
 * `shipguard agents --json`: what a project adds is counted exactly. A tool server with no fixed version is counted, and when
 * the Claude Code sandbox is on the count says what the project adds runs outside it. Every name here is made up.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { afterAll, describe, expect, it } from 'vitest'
import { makeSandbox, removeSandboxes, saveConsent } from './helpers/agents-harness.js'
import { runInProcess } from './helpers/agents-inproc.js'

afterAll(() => removeSandboxes())

interface Json {
  doors: { projectAdds: Array<{ agent: string; versionNotFixed: number; runsOutsideSandbox: boolean }> }
  agentSetup: { projectAdds: { servers: number; hooks: number } }
}

describe('the JSON counts what the project adds', () => {
  it('counts "no fixed version" and "outside the sandbox"', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    mkdirSync(`${sb.project}/.claude`, { recursive: true })
    writeFileSync(`${sb.project}/.claude/settings.json`, JSON.stringify({ sandbox: { enabled: true }, permissions: { allow: ['Bash(python3 *)'] } }))
    writeFileSync(`${sb.project}/.mcp.json`, JSON.stringify({ mcpServers: { 'made-up-server': { command: 'npx', args: ['made-up-package'] } } }))

    const j = (await runInProcess(sb, { json: true })).json as Json
    const claude = j.doors.projectAdds.find((p) => p.agent === 'claude-code')
    expect(claude?.versionNotFixed).toBe(1)
    expect(claude?.runsOutsideSandbox).toBe(true)
    expect(j.agentSetup.projectAdds.servers).toBe(1)
  })

  it('counts neither when the server is pinned and the sandbox is off', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    writeFileSync(`${sb.project}/.mcp.json`, JSON.stringify({ mcpServers: { 'made-up-server': { command: 'npx', args: ['made-up-package@1.2.3'] } } }))
    const j = (await runInProcess(sb, { json: true })).json as Json
    const claude = j.doors.projectAdds.find((p) => p.agent === 'claude-code')
    expect(claude?.versionNotFixed ?? 0).toBe(0)
    expect(claude?.runsOutsideSandbox ?? false).toBe(false)
    expect(j.agentSetup.projectAdds.servers).toBe(1)
  })
})
