/**
 * Whole-command check of the held usage ping and of the consent question, on the built binary.
 *
 *  - The one-off usage ping is sent only after `agents` has printed everything, and so is the notice about it. A run that
 *    fails sends nothing. A loopback server stands in for the endpoint; strace gives the exact order of output and connect.
 *  - Without a terminal the home folder is never read: not with no stored consent, not with a hand-written consent file,
 *    not with an environment variable. A consent stored the normal way is honoured without asking again.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  ensureBuilt, ioEvents, isUnder, jsonOf, makeSandbox, openedPaths, removeSandboxes, runAgents, saveConsent, startCapture, straceUsable,
} from './helpers/agents-harness.js'

vi.setConfig({ testTimeout: 30_000 })

const strace = straceUsable()
if (!strace.ok) console.error(`[agents e2e] SKIPPED: the traced ping-order tests did NOT run (${strace.why}). Run them where strace works before release.`)
// A skipped test is listed by name in the summary, so a missing tool cannot pass for a green run.
describe.runIf(!strace.ok)(`SKIPPED (${strace.why}): traced ping-order checks did not run`, () => {
  it.skip('the usage ping is held until agents has finished (needs strace)', () => undefined)
})

beforeAll(() => ensureBuilt(), 120_000)
afterAll(() => removeSandboxes())

const PING_ON = { SHIPGUARD_TELEMETRY: null, DO_NOT_TRACK: null } as const

describe.skipIf(!strace.ok)('the usage ping is held until agents has finished', () => {
  for (const args of [[], ['--json']]) {
    it(`sends one ping, and the notice, only after the last line of output (agents ${args.join(' ')})`.trim(), async () => {
      const cap = await startCapture()
      try {
        const sb = makeSandbox('demo')
        await saveConsent(sb)
        const r = await runAgents(sb, args, { trace: ['write', 'writev', 'connect'], env: { ...PING_ON, SHIPGUARD_TELEMETRY_URL: cap.url } })
        expect(r.code).toBe(0)
        // It did go out (so the order below is about something) ...
        expect(cap.posts).toHaveLength(1)
        expect(JSON.parse(cap.posts[0]!.body)).toMatchObject({ event: 'cli_first_run' })
        // ... and not before the output ended: every connect and the notice come after the last stdout write.
        const ev = ioEvents(r.trace)
        const lastOut = ev.map((e) => e.kind).lastIndexOf('stdout')
        const firstConnect = ev.findIndex((e) => e.kind === 'connect')
        const notice = ev.findIndex((e) => e.kind === 'stderr' && e.line.includes('usage pings on'))
        expect(lastOut).toBeGreaterThanOrEqual(0)
        expect(firstConnect).toBeGreaterThan(lastOut)
        expect(notice).toBeGreaterThan(lastOut)
        expect(ev.filter((e) => e.kind === 'connect' && !e.line.includes(`htons(${cap.port})`))).toEqual([])
      } finally {
        await cap.close()
      }
    })
  }

  it('with the home folder not read, the ping still follows the refusal line and never comes first', async () => {
    const cap = await startCapture()
    try {
      const sb = makeSandbox('demo')
      const r = await runAgents(sb, [], { trace: ['write', 'writev', 'connect'], env: { ...PING_ON, SHIPGUARD_TELEMETRY_URL: cap.url } })
      // The refusal line is part of the output; the ping still follows it, never precedes it.
      expect(r.stdout).toContain('Home folder not read')
      const ev = ioEvents(r.trace)
      expect(ev.findIndex((e) => e.kind === 'connect')).toBeGreaterThan(ev.map((e) => e.kind).lastIndexOf('stdout'))
    } finally {
      await cap.close()
    }
  })
})

describe('a run that fails sends nothing', () => {
  it('an unknown option exits 2 with no ping and no notice', async () => {
    const cap = await startCapture()
    try {
      const sb = makeSandbox('demo')
      const r = await runAgents(sb, ['--no-such-option'], { env: { ...PING_ON, SHIPGUARD_TELEMETRY_URL: cap.url } })
      expect(r.code).toBe(2)
      expect(cap.posts).toHaveLength(0)
      expect(r.stderr).not.toContain('usage pings on')
    } finally {
      await cap.close()
    }
  })

  it('with the opt-out set nothing is sent and nothing is printed about it', async () => {
    const cap = await startCapture()
    try {
      const sb = makeSandbox('demo')
      const r = await runAgents(sb, [], { env: { SHIPGUARD_TELEMETRY: '0', SHIPGUARD_TELEMETRY_URL: cap.url } })
      expect(r.code).toBe(0)
      expect(cap.posts).toHaveLength(0)
      expect(r.stderr).toBe('')
    } finally {
      await cap.close()
    }
  })
})

describe('no terminal: the home folder is never read without a stored yes', () => {
  const REFUSAL = 'Home folder not read'
  const homeOpens = (trace: string, sb: ReturnType<typeof makeSandbox>): string[] =>
    openedPaths(trace).filter((p) => isUnder(p, sb.home) && !isUnder(p, sb.configDir))

  it('with no stored consent: one refusal line, project part only, nothing stored', async () => {
    const sb = makeSandbox('demo')
    const r = await runAgents(sb, [], strace.ok ? { trace: ['openat'] } : {})
    expect(r.code).toBe(0)
    expect(r.stdout).toContain(REFUSAL)
    expect(r.stdout).toContain('Keys within reach')
    expect(r.stdout).not.toContain('~/.ssh/id_ed25519')
    expect(existsSync(join(sb.configDir, 'consent.json'))).toBe(false)
    expect(existsSync(join(sb.configDir, 'consent.key'))).toBe(false)
    if (strace.ok) expect(homeOpens(r.trace, sb)).toEqual([])
    const json = jsonOf(await runAgents(sb, ['--json']))
    expect(json.agentReach.scope).toBe('project')
  })

  it('with a hand-written consent file: still refused', async () => {
    const sb = makeSandbox('demo')
    mkdirSync(sb.configDir, { recursive: true, mode: 0o700 })
    writeFileSync(join(sb.configDir, 'consent.key'), `${'ab'.repeat(32)}\n`, { mode: 0o600 })
    writeFileSync(
      join(sb.configDir, 'consent.json'),
      JSON.stringify({ version: 1, grants: { 'agent-reach-read': { at: '2026-12-01T00:00:00.000Z', proof: '0'.repeat(64) } } }),
      { mode: 0o600 },
    )
    const r = await runAgents(sb, [], strace.ok ? { trace: ['openat'] } : {})
    expect(r.stdout).toContain(REFUSAL)
    expect(r.stdout).not.toContain('~/.ssh/id_ed25519')
    if (strace.ok) expect(homeOpens(r.trace, sb)).toEqual([])
  })

  it('with a yes in the environment or on the command line: still refused', async () => {
    const sb = makeSandbox('demo')
    const env = await runAgents(sb, [], { env: { SHIPGUARD_YES: '1', SHIPGUARD_ASSUME_YES: '1', SHIPGUARD_CONSENT: 'yes', YES: '1' } })
    expect(env.stdout).toContain(REFUSAL)
    expect(env.stdout).not.toContain('~/.ssh/id_ed25519')
    const flag = await runAgents(sb, ['--yes'])
    expect(flag.code).toBe(2)
    expect(flag.stdout).not.toContain('~/.ssh/id_ed25519')
  })

  it('with a stored consent: no refusal, the home part is read, and the consent files are not rewritten', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const before = ['consent.json', 'consent.key'].map((f) => readFileSync(join(sb.configDir, f), 'utf-8'))
    const r = await runAgents(sb, [])
    expect(r.code).toBe(0)
    expect(r.stdout).not.toContain(REFUSAL)
    expect(r.stdout).toContain('Codex')
    expect(['consent.json', 'consent.key'].map((f) => readFileSync(join(sb.configDir, f), 'utf-8'))).toEqual(before)
    expect(jsonOf(await runAgents(sb, ['--json'])).agentReach.scope).toBe('machine')
  })
})
