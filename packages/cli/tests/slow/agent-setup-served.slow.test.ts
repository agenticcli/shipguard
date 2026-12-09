/**
 * Agent setup guard against the SERVED rulebook (a measurement hook, skipped unless a folder of repos is named).
 *
 *   SHIPGUARD_AGENT_REPOS_DIR=<folder>  one sub-folder per repo (exports of repos that have agent config files)
 *   SHIPGUARD_API_KEY                   a Pro key, loaded by name by the caller (never printed here)
 *   SHIPGUARD_CLI                       optional: the installed build to test (default: dist/cli.js)
 *   run: VITEST_SLOW=1 vitest run tests/slow/agent-setup-served.slow.test.ts
 *
 * Every repo is copied to a temp folder first (the source is never touched). Per repo:
 *   1. a Pro scan: the agent setup module is on and the list line is there and says something (never empty);
 *   2. the same scan again with nothing changed: no change line (counts toward "0 of N no-change runs alert");
 *   3. one setting edited (a setting the file does not have yet is added): the next scan prints a change line.
 * The summary line says "list N of N, change alerts N of N, false alerts 0 of N" so the caller can read the three numbers.
 * Nothing here needs the network beyond the rulebook download the scan does itself.
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { runCli } from '../helpers/cli-fixture.js'

const ROOT = process.env.SHIPGUARD_AGENT_REPOS_DIR
const repos = ROOT && existsSync(ROOT) ? readdirSync(ROOT).filter((n) => statSync(join(ROOT, n)).isDirectory()).sort() : []
const temps: string[] = []
afterAll(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true })
})

/** Settings the probe may add, in order; the first one the repo's settings file does not already have is used. */
const PROBE_SETTINGS: ReadonlyArray<[string, unknown]> = [
  ['disableAllHooks', true],
  ['apiKeyHelper', 'probe-helper'],
  ['enableAllProjectMcpServers', true],
]

function editOneSetting(dir: string): void {
  const file = join(dir, '.claude', 'settings.json')
  let obj: Record<string, unknown> = {}
  if (existsSync(file)) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(file, 'utf-8'))
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) obj = parsed as Record<string, unknown>
    } catch (err) {
      // A settings file that does not parse is left alone and a local one is added beside it.
      process.stderr.write(`agent-setup-served: ${file} did not parse (${err instanceof Error ? err.message : String(err)}); using settings.local.json\n`)
      return editLocal(dir)
    }
  }
  const pick = PROBE_SETTINGS.find(([k]) => !(k in obj)) ?? PROBE_SETTINGS[0]
  obj[pick[0]] = pick[1]
  mkdirSync(join(dir, '.claude'), { recursive: true })
  writeFileSync(file, JSON.stringify(obj, null, 2) + '\n')
}

function editLocal(dir: string): void {
  mkdirSync(join(dir, '.claude'), { recursive: true })
  writeFileSync(join(dir, '.claude', 'settings.local.json'), JSON.stringify({ disableAllHooks: true }) + '\n')
}

describe.skipIf(repos.length === 0)('agent setup guard, served rulebook', () => {
  const results: Array<{ repo: string; list: boolean; quiet: boolean; alert: boolean }> = []

  for (const name of repos) {
    it(`${name}: list is there, no alert without a change, one alert after one edited setting`, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'sg-served-'))
      temps.push(dir)
      cpSync(join(ROOT as string, name), dir, { recursive: true, dereference: false })
      rmSync(join(dir, '.shipguard'), { recursive: true, force: true })
      const scan = () => runCli(['scan', '--json', '--pro'], { cwd: dir, timeoutMs: 300_000 })

      const first = await scan()
      expect(first.exitCode, 'the Pro scan itself ran').not.toBe(3)
      expect(first.json?.modules?.on, 'the agent setup module is on (its switch rule is served)').toContain('agent-inventory')
      const setup = first.json?.agentSetup as { list?: string; counts: Record<string, number> } | undefined
      const list = typeof setup?.list === 'string' && setup.list.length > 0 && Object.values(setup.counts).some((n) => n > 0)

      const again = await scan()
      const quiet = (again.json?.agentSetup as { change: string | null } | undefined)?.change === null

      editOneSetting(dir)
      const edited = await scan()
      const alert = typeof (edited.json?.agentSetup as { change: string | null } | undefined)?.change === 'string'

      results.push({ repo: name, list, quiet, alert })
      expect({ list, quiet, alert }).toEqual({ list: true, quiet: true, alert: true })
    }, 900_000)
  }

  afterAll(() => {
    const n = results.length
    const count = (f: (r: (typeof results)[number]) => boolean): number => results.filter(f).length
    process.stderr.write(`agent-setup-served: list ${count((r) => r.list)} of ${n}, change alerts ${count((r) => r.alert)} of ${n}, false alerts ${count((r) => !r.quiet)} of ${n}\n`)
  })
})
