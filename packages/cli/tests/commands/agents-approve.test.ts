import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Command } from 'commander'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { agentsApproveCommand, runApprove } from '../../src/commands/agents-approve.js'
import { checkSetup, lockPath, readLock } from '../../src/modules/change-guard/index.js'
import { baseFacts, edit } from '../helpers/setup-facts.js'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sg-approve-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const yes = vi.fn(async () => true)
const base = () => ({ dir, env: {}, isTerminal: () => true, ask: yes, print: () => undefined, now: () => Date.parse('2026-12-14T10:00:00Z') })
const collect = () => baseFacts()

describe('agents approve: terminal only', () => {
  beforeEach(() => yes.mockClear())

  it('is refused without a terminal, and writes nothing', async () => {
    const out = await runApprove(collect, {}, { ...base(), isTerminal: () => false })
    expect(out).toMatchObject({ approved: false, reason: 'not-a-terminal', exitCode: 2 })
    expect(existsSync(lockPath(dir))).toBe(false)
    expect(yes).not.toHaveBeenCalled()
  })

  it('is refused with --yes, even in a terminal, and writes nothing', async () => {
    const out = await runApprove(collect, { yes: true }, base())
    expect(out).toMatchObject({ approved: false, reason: 'yes-flag', exitCode: 2 })
    expect(existsSync(lockPath(dir))).toBe(false)
    expect(yes).not.toHaveBeenCalled()
  })

  for (const env of [{ SHIPGUARD_YES: '1' }, { SHIPGUARD_AGENTS_APPROVE: 'true' }, { SHIPGUARD_ASSUME_YES: '1' }, { CI: 'true' }, { GITHUB_ACTIONS: 'true' }]) {
    it(`is refused with ${Object.keys(env)[0]} set, and writes nothing`, async () => {
      const out = await runApprove(collect, {}, { ...base(), env })
      expect(out).toMatchObject({ approved: false, reason: 'env-answer', exitCode: 2 })
      expect(existsSync(lockPath(dir))).toBe(false)
      expect(yes).not.toHaveBeenCalled()
    })
  }

  it('the real command refuses --yes (and -y), exits 2 and prints one JSON body with --json', async () => {
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    const before = process.exitCode
    try {
      for (const flag of ['--yes', '-y']) {
        const program = new Command().exitOverride()
        program.addCommand(agentsApproveCommand(collect, base()))
        await program.parseAsync(['node', 'x', 'approve', flag, '--json'])
        expect(process.exitCode).toBe(2)
      }
      const body = JSON.parse(String(write.mock.calls[0]?.[0])) as { approved: boolean; reason: string }
      expect(body).toMatchObject({ approved: false, reason: 'yes-flag' })
      expect(existsSync(lockPath(dir))).toBe(false)
    } finally {
      write.mockRestore()
      process.exitCode = before
    }
  })
})

describe('agents approve: in a terminal', () => {
  it('writes the lock at mode 600 after a yes, and the setup then reads all quiet', async () => {
    const out = await runApprove(collect, {}, base())
    expect(out).toMatchObject({ approved: true, exitCode: 0 })
    expect(statSync(lockPath(dir)).mode & 0o777).toBe(0o600)
    expect(readLock(dir).state).toBe('ok')
    expect(checkSetup(baseFacts(), { dir }).state).toBe('quiet')
  })

  it('writes nothing after a no or no answer', async () => {
    const no = await runApprove(collect, {}, { ...base(), ask: async () => false })
    expect(no).toMatchObject({ approved: false, reason: 'declined', exitCode: 0 })
    const late = await runApprove(collect, {}, { ...base(), ask: async () => null })
    expect(late).toMatchObject({ approved: false, reason: 'timed-out' })
    expect(existsSync(lockPath(dir))).toBe(false)
  })

  it('prints the could-rewrite line only when an agent runs programs silently and unsandboxed', async () => {
    const quiet = await runApprove(collect, {}, base())
    expect(quiet.lines.join('\n')).not.toContain('could rewrite this lock')
    const silent = () => edit(baseFacts(), (c) => (c.cells.runPrograms = { value: 'silent', judged: true, sandboxed: false }))
    const out = await runApprove(silent, {}, base())
    expect(out.lines.join('\n')).toContain('an agent here can run programs or write outside the project without asking, so it could rewrite this lock')
  })

  it('shows the changes against the old lock before asking, and says when the old lock cannot be trusted', async () => {
    await runApprove(collect, {}, base())
    const drifted = () => edit(baseFacts(), (c) => c.allowRules.push({ rule: 'Bash(node *)', runsAnything: true, scope: 'user' }))
    const seen: string[] = []
    await runApprove(drifted, {}, { ...base(), ask: async () => (seen.push('asked'), false), print: (l) => seen.push(l) })
    expect(seen).toContain('new always-allow: Bash(node *)')
    expect(seen.indexOf('asked')).toBeGreaterThan(seen.indexOf('new always-allow: Bash(node *)'))

    const fs = await import('node:fs')
    fs.writeFileSync(lockPath(dir), '{broken', { mode: 0o600 })
    const out = await runApprove(collect, {}, base())
    expect(out.lines.join('\n')).toContain('cannot be trusted')
    expect(out.approved).toBe(true)
    expect(readLock(dir).state).toBe('ok')
  })
})
