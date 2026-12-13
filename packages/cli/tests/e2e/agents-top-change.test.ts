/**
 * `shipguard agents`: after an approval, the wide screen names the top change in one line, with "N more" when there are more.
 * Every name here is made up.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { afterAll, describe, expect, it } from 'vitest'
import { approveNow, makeSandbox, removeSandboxes, saveConsent } from './helpers/agents-harness.js'
import { runInProcess } from './helpers/agents-inproc.js'

afterAll(() => removeSandboxes())

const WIDE = { isTTY: true, columns: 100, rows: 30, color: false, unicode: true }

describe('the wide screen names the top change', () => {
  it('one skill that pre-approves two tools: the line names it; two skills: it adds "1 more"', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    await approveNow(sb, new Date().toISOString())
    const skill = (n: string): void => {
      mkdirSync(`${sb.project}/.claude/skills/${n}`, { recursive: true })
      writeFileSync(`${sb.project}/.claude/skills/${n}/SKILL.md`, `---\nname: ${n}\ndescription: made up\nallowed-tools: Bash, Read\n---\nBody.\n`)
    }
    skill('made-up-one')
    const one = (await runInProcess(sb, { screen: WIDE })).lines.join(' ').replace(/\s+/g, ' ')
    expect(one).toMatch(/1 change since you approved on [^:]+: skill made-up-one/)
    expect(one).not.toMatch(/more\)/)
    skill('made-up-two')
    const two = (await runInProcess(sb, { screen: WIDE })).lines.join(' ').replace(/\s+/g, ' ')
    expect(two).toMatch(/2 changes since you approved on [^:]+: skill made-up-\w+: [^(]+\(1 more\)/)
    expect(two).toContain('Approve: shipguard agents approve')
  })
})
