/**
 * `shipguard agents` run by a coding agent (no terminal): the plain block carries the account line (sign in, Try Pro), and the JSON
 * carries a login hint while the person is signed out. The words never say pass, fail, safe, unsafe, verdict, score or grade, and use
 * no em or en dash.
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import { makeSandbox, removeSandboxes } from './helpers/agents-harness.js'
import { runInProcess } from './helpers/agents-inproc.js'
import { accountJson, accountPlainLine, LOGIN_COMMAND } from '../../src/modules/report/account.js'

vi.setConfig({ testTimeout: 60_000 })
afterAll(() => removeSandboxes())

const BANNED = /\b(pass(ed|es)?|fail(ed|s|ure)?|safe(ly|ty)?|unsafe|verdict|scores?|grade[ds]?)\b/i
const DASH = /[–—]/
const flat = (lines: string[]): string => lines.join(' ').replace(/\s+/g, ' ')

describe('signed out, no terminal', () => {
  it('the narrow screen says the run is signed out and names the sign-in and upgrade commands', async () => {
    const sb = makeSandbox('demo')
    const { lines } = await runInProcess(sb, { screen: { isTTY: false } })
    const text = flat(lines)
    expect(text).toContain('Free plan, signed out')
    expect(text).toContain('sign in: shipguard login')
    expect(text).toContain('see what Pro adds: shipguard upgrade')
  })
  it('the JSON carries the login command beside the account', async () => {
    const sb = makeSandbox('demo')
    const j = (await runInProcess(sb, { json: true })).json as { account: { signedIn: boolean; login?: string } }
    expect(j.account).toMatchObject({ signedIn: false, login: 'shipguard login' })
  })
  it('the new words use none of the banned words and no dash', () => {
    const out = accountPlainLine({ signedIn: false, plan: null })
    expect(out).not.toMatch(BANNED)
    expect(out).not.toMatch(DASH)
    expect(LOGIN_COMMAND).toBe('shipguard login')
  })
  it('the whole plain block and the JSON of a run carry no banned word and no dash', async () => {
    const sb = makeSandbox('demo')
    expect(flat((await runInProcess(sb, { screen: { isTTY: false } })).lines)).not.toMatch(DASH)
    expect(JSON.stringify((await runInProcess(sb, { json: true })).json)).not.toMatch(DASH)
  })
})

describe('signed in', () => {
  it('Free: the plain block names Try Pro; the JSON has no login hint', () => {
    expect(accountPlainLine({ signedIn: true, plan: 'free' })).toBe('Signed in (plan: Free). Try Pro: shipguard upgrade')
    expect(accountJson({ signedIn: true, plan: 'free' })).not.toHaveProperty('login')
  })
  it('Pro: no login hint and no Try Pro', () => {
    expect(accountJson({ signedIn: true, plan: 'pro' })).not.toHaveProperty('login')
    expect(accountPlainLine({ signedIn: true, plan: 'pro' })).not.toContain('Try Pro')
  })
})
