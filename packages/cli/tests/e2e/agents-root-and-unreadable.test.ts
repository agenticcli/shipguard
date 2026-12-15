/**
 * Two promises of the built command:
 *   1. Run from a sub-folder, the findings file lands at the project root (the nearest folder with a .git entry) and the
 *      approved-setup baseline is keyed there, so a second run does not call everything new.
 *   2. A settings, hooks, tool-server, config or plugins file that cannot be read is said so, and the exit code stays 0.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { approveNow, ensureBuilt, jsonOf, makeSandbox, removeSandboxes, runAgents, saveConsent } from './helpers/agents-harness.js'

beforeAll(() => ensureBuilt(), 120_000)
afterAll(() => removeSandboxes())

const FILE = '.shipguard/agents-report.json'

describe('run from a sub-folder', () => {
  it('writes the findings file at the project root, and the baseline made there is still found', async () => {
    const sb = makeSandbox('demo')
    mkdirSync(join(sb.project, '.git'), { recursive: true })
    const deep = join(sb.project, 'packages', 'app')
    mkdirSync(deep, { recursive: true })
    await saveConsent(sb)
    await approveNow(sb)
    const r = await runAgents(sb, [], { cwd: deep })
    expect(r.code).toBe(0)
    expect(existsSync(join(sb.project, FILE))).toBe(true)
    expect(existsSync(join(deep, '.shipguard'))).toBe(false)
    // A second run from the same sub-folder and one from the root both see an approved setup with nothing new.
    const again = await runAgents(sb, ['--json'], { cwd: deep })
    const fromRoot = await runAgents(sb, ['--json'])
    const stateOf = (x: typeof again): string => (JSON.parse(x.stdout) as { changes: { state: string } }).changes.state
    expect(stateOf(again)).toBe('quiet')
    expect(stateOf(fromRoot)).toBe('quiet')
    expect(jsonOf(again).report).toEqual(jsonOf(fromRoot).report)
    // The file written at the root is the one compared against, wherever the command ran.
    expect(jsonOf(again).report['lastRun']).not.toBeNull()
  })
})

describe('a file that cannot be read is said so and the exit code stays 0', () => {
  const cases: Array<[string, (sb: ReturnType<typeof makeSandbox>) => void]> = [
    ['the project settings file', (sb) => writeFileSync(join(sb.project, '.claude', 'settings.json'), '{ not json')],
    ['the project tool-server file', (sb) => writeFileSync(join(sb.project, '.mcp.json'), '{ not json')],
    ['the project hooks in the settings file', (sb) => writeFileSync(join(sb.project, '.claude', 'settings.local.json'), '{"hooks": [')],
    ['the Codex config file', (sb) => writeFileSync(join(sb.home, '.codex', 'config.toml'), '[[[ not toml')],
    ['the plugins entry of the settings file', (sb) => writeFileSync(join(sb.project, '.claude', 'settings.local.json'), '{"enabledPlugins": "oops"}')],
  ]
  for (const [name, plant] of cases) {
    it(name, async () => {
      const sb = makeSandbox('demo')
      mkdirSync(join(sb.project, '.claude'), { recursive: true })
      await saveConsent(sb)
      plant(sb)
      const r = await runAgents(sb, [])
      expect(r.code).toBe(0)
      expect(r.timedOut).toBe(false)
      expect(r.stdout.replace(/\s+/g, ' ')).toMatch(/could not (be )?read/)
      const j = await runAgents(sb, ['--json'])
      expect(j.code).toBe(0)
    })
  }
})
