/**
 * `scan agents --general` sends no rulebook request, and `--quiet` never asks a question, even on a terminal.
 * Every name here is made up; the rows request and the question are stand-ins.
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

const run = (sb: Sandbox, o: { general?: boolean; quiet?: boolean }, fetchRules: () => Promise<never>) =>
  runAgents(o, { projectDir: sb.project, homeDir: sb.home, lockDir: sb.configDir, rows: { signedIn: () => true, fetchRules, cachedPlan: async () => null }, screen: { isTTY: false } })

describe('--general on the agents view', () => {
  it('sends no rulebook request when signed in', async () => {
    const sb = makeSandbox('demo')
    configDir = sb.configDir
    let calls = 0
    const spy = async (): Promise<never> => { calls += 1; throw new Error('no network in this test') }
    const out = await run(sb, { general: true }, spy)
    expect(calls).toBe(0)
    expect(out.outcome?.paid.state).toBe('off')
  })
  it('without --general a signed-in run does ask for the rows', async () => {
    const sb = makeSandbox('demo')
    configDir = sb.configDir
    let calls = 0
    const spy = async (): Promise<never> => { calls += 1; throw new Error('no network in this test') }
    await run(sb, {}, spy)
    expect(calls).toBe(1)
  })
})

describe('--quiet on the agents view', () => {
  it('never asks the home-folder question', async () => {
    const sb = makeSandbox('demo')
    configDir = sb.configDir
    asked = 0
    await run(sb, { quiet: true }, async () => { throw new Error('no network in this test') })
    expect(asked).toBe(0)
  })
  it('without --quiet on a terminal the question is asked', async () => {
    const sb = makeSandbox('demo')
    configDir = sb.configDir
    asked = 0
    await run(sb, {}, async () => { throw new Error('no network in this test') })
    expect(asked).toBe(1)
  })
})
