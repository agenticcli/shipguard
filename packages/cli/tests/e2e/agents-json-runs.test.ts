/**
 * Whole-command check of `shipguard agents --json` over the made-up homes: three identical runs, the published shape,
 * no network call, no served rows, and nothing written to the home folder or the project.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { validateAgentReach } from '../modules/agent-card/schema-check.js'
import {
  ensureBuilt, jsonOf, makeSandbox, networkCalls, removeSandboxes, runAgents, saveConsent, straceUsable, treeListing,
} from './helpers/agents-harness.js'

vi.setConfig({ testTimeout: 60_000 })

const strace = straceUsable()
if (!strace.ok) console.warn(`[agents e2e] no-network checks skipped: ${strace.why}`)

beforeAll(() => ensureBuilt(), 120_000)
afterAll(() => removeSandboxes())

const HOMES = ['demo', 'auto-mode', 'bare'] as const

describe.each(HOMES)('home %s', (name) => {
  describe.each([{ stored: false }, { stored: true }])('stored consent: $stored', ({ stored }) => {
    const setup = async () => {
      const sb = makeSandbox(name)
      if (stored) await saveConsent(sb)
      return sb
    }

    it('three runs print the same JSON, in the published shape', async () => {
      const sb = await setup()
      const runs = [await runAgents(sb, ['--json']), await runAgents(sb, ['--json']), await runAgents(sb, ['--json'])]
      for (const r of runs) {
        expect(r.code).toBe(0)
        expect(r.stderr).toBe('')
      }
      // The first run has no earlier run to compare; the next ones carry it (same setup, same report).
      expect(runs[2]!.stdout).toBe(runs[1]!.stdout)
      expect(jsonOf(runs[0]!).report['lastRun']).toBeNull()
      expect(jsonOf(runs[1]!).report['lastRun']).toMatchObject({ fixed: [] })
      const body = jsonOf(runs[0]!)
      expect(Object.keys(body)).toEqual(['mode', 'agentReach', 'homeFolder', 'agentSetup', 'doors', 'keyFiles', 'changes', 'paidRows', 'report', 'account', 'upgrade', 'usedVsGranted'])
      expect(body.homeFolder).toMatchObject({ read: stored })
      expect(validateAgentReach(body.agentReach)).toEqual([])
      expect(body.agentReach.scope).toBe(stored ? 'machine' : 'project')
    })

    it('three runs print the same text', async () => {
      const sb = await setup()
      const runs = [await runAgents(sb, []), await runAgents(sb, []), await runAgents(sb, [])]
      expect(runs.map((r) => r.code)).toEqual([0, 0, 0])
      expect(runs[2]!.stdout).toBe(runs[1]!.stdout)
      expect(runs[0]!.stdout).toBe(runs[1]!.stdout)
    })

    it('serves no rows and leaves the disk as it was', async () => {
      const sb = await setup()
      const before = [treeListing(sb.home), treeListing(sb.project)]
      const json = await runAgents(sb, ['--json'])
      const text = await runAgents(sb, [])
      expect(jsonOf(json).agentReach).not.toHaveProperty('rows')
      expect(jsonOf(json).report.rows).toBeNull()
      expect(JSON.stringify({ ...jsonOf(json), report: undefined })).not.toMatch(/"rows"/)
      // No served row finding: nothing on the screen carries the Pro marker.
      expect(text.stdout).not.toMatch(/^(HIGH|MED|LOW)\b.*\sPro$/m)
      // The only thing a run adds is the findings file (and the ignore file beside it) inside the project.
      const own = (l: string): boolean => / \/\.shipguard(\/|$)/.test(l) || /^dir \/\.shipguard$/.test(l)
      expect(treeListing(sb.home)).toEqual(before[0])
      expect(treeListing(sb.project).filter((l) => !own(l))).toEqual(before[1])
      expect(treeListing(sb.project).filter(own).map((l) => l.replace(/ \d+$/, ''))).toEqual([
        'dir /.shipguard', 'file /.shipguard/.gitignore', 'file /.shipguard/agents-report.json',
      ])
    })

    it.skipIf(!strace.ok)('makes no network call at all, with the usage ping switched off', async () => {
      const sb = await setup()
      for (const args of [['--json'], []]) {
        const r = await runAgents(sb, args, { trace: ['socket', 'connect', 'sendto', 'sendmsg'] })
        expect(r.code).toBe(0)
        expect(networkCalls(r.trace)).toEqual([])
      }
    })
  })
})

describe('the made-up homes differ where they should', () => {
  it('names no agent in a project and home that have none', async () => {
    const sb = makeSandbox('bare', { keyFiles: false })
    await saveConsent(sb)
    const json = await runAgents(sb, ['--json'])
    expect(jsonOf(json).agentReach.agents).toEqual([])
    const text = (await runAgents(sb, [])).stdout
    expect(text).not.toContain('Claude Code')
    expect(text).not.toContain('Codex can')
  })

  it('says a stock current install is a model deciding, not manual mode', async () => {
    const sb = makeSandbox('auto-mode')
    await saveConsent(sb)
    const claude = jsonOf(await runAgents(sb, ['--json'])).agentReach.agents.find((a: { id: string }) => a.id === 'claude-code')
    expect(claude.mode.value).toBe('auto')
    expect(claude.axes.runPrograms.value).toBe('a model decides')
  })

  it('says both cases when the Claude Code version is unknown', async () => {
    const sb = makeSandbox('auto-mode', { claudeVersion: null })
    await saveConsent(sb)
    const claude = jsonOf(await runAgents(sb, ['--json'])).agentReach.agents.find((a: { id: string }) => a.id === 'claude-code')
    expect(claude.version.value).toBeNull()
    expect(claude.mode.value).toBeNull()
    expect(claude.mode.alternatives.length).toBeGreaterThan(1)
  })
})
