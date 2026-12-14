/**
 * `shipguard agents --json` never waits for an answer to the consent question; the same run on a terminal asks.
 * The question is answered by a stand-in that records whether it was asked. Every name here is made up.
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import { runAgents } from '../../src/commands/agents.js'
import { recordConsent } from '../../src/modules/consent.js'
import { makeSandbox, removeSandboxes, type Sandbox } from './helpers/agents-harness.js'

let asked = 0
let configDir = ''
vi.mock('../../src/modules/agent-card/cred-presence.js', async (orig) => {
  const real = await orig<typeof import('../../src/modules/agent-card/cred-presence.js')>()
  return {
    ...real,
    agentReachConsent: async (deps: { isTerminal?: () => boolean } = {}) =>
      recordConsent('agent-reach-read', { dir: configDir, isTerminal: deps.isTerminal ?? (() => true), ask: async () => { asked += 1; return true } }),
  }
})
afterAll(() => removeSandboxes())

const run = (sb: Sandbox, json: boolean) =>
  runAgents(json ? { json: true } : {}, { projectDir: sb.project, homeDir: sb.home, lockDir: sb.configDir, rows: { signedIn: () => false }, screen: { isTTY: false } })

describe('consent with --json', () => {
  it('--json: the question is not asked, the home folder is not read and the reason is said', async () => {
    const sb = makeSandbox('demo')
    configDir = sb.configDir
    asked = 0
    const { json } = await run(sb, true)
    expect(asked).toBe(0)
    expect((json as { homeFolder: { read: boolean; reason?: string } }).homeFolder).toMatchObject({ read: false, reason: 'not-a-terminal' })
  })
  it('without --json on a terminal the question is asked', async () => {
    const sb = makeSandbox('demo')
    configDir = sb.configDir
    asked = 0
    await run(sb, false)
    expect(asked).toBe(1)
  })
})
