/**
 * Privacy gate, the wire: the built CLI (a published build, as users run it) scans the seeded project with every output flag,
 * with telemetry on and with telemetry off, while a recorder replaces fetch (tests/helpers/recorded-cli.ts), so nothing leaves
 * the machine and every attempted request is written down. Asserted:
 *  - telemetry off (env opt-out, Do Not Track, safe mode, the saved setting): zero requests, for every command;
 *  - telemetry on: only the usage ping to the 0.14.0 endpoint, with the 0.14.0 body fields, and no seed, no file name, no
 *    project name and no project path in it; nothing else, in particular no rulebook request without a sign-in;
 *  - every request of every run is on the 0.14.0 list of calls (network-baseline.ts);
 *  - the output of these runs is clean, the first-run notice and the ping text included.
 * The request of a signed-in scan (rulebook) is recorded in channels-pro.test.ts, where a signed release can be served.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildVariant, makeRecordedCli, type Attempt, type RecordedCli, type RecordedRun } from '../helpers/recorded-cli.js'
import { LIFECYCLE_PING_KEYS, PROD_TELEMETRY_URL, SCAN_PING_KEYS, WIRE_CALLS } from './network-baseline.js'
import { cleanupPrivacyTrees, mkSeededRepo } from './project.js'
import { findLeaks, formatLeaks, payloadSeeds, secretSeeds } from './seeds.js'

vi.setConfig({ testTimeout: 120_000, hookTimeout: 300_000 })

const ARGS: Array<[string, string[]]> = [
  ['scan', ['scan']],
  ['scan-json', ['scan', '--json']],
  ['scan-quiet', ['scan', '--quiet']],
  ['scan-sarif', ['scan', '--sarif']],
  ['scan-report', ['scan', '--report']],
  ['scan-strict', ['scan', '--strict']],
  ['scan-changed', ['scan', '--changed', '--json']],
  ['scan-general', ['scan', '--general', '--json']],
  ['scan-check-regressions', ['scan', '--check-regressions', '--json']],
  ['scan-category', ['scan', '--category', 'secrets,auth', '--json']],
  ['scan-include-tests', ['scan', '--include-tests', '--json']],
  ['history', ['history']],
  ['telemetry-status', ['telemetry', 'status']],
  ['setup-dry-run', ['setup', '--agent', 'git', '--dry-run']],
  // Offline forms: a signed-out `status` and `upgrade` ask nothing (`upgrade --dry-run` prints the request it would send);
  // `feedback` and `rate` print where to write and send nothing; `uninstall --dry-run` changes nothing.
  ['status', ['status']],
  ['status-json', ['status', '--json']],
  ['upgrade-dry-run', ['upgrade', '--dry-run']],
  ['feedback', ['feedback', 'it', 'leaked']],
  ['uninstall-dry-run', ['uninstall', '--dry-run']],
  ['ignore-file', ['ignore', 'src/config.ts', '--reason', 'privacy gate']],
  ['init', ['init']],
]

const ON = { SHIPGUARD_TELEMETRY: '1', DO_NOT_TRACK: '0' }
const OFF_MODES: Array<[string, NodeJS.ProcessEnv]> = [
  ['SHIPGUARD_TELEMETRY=0', { SHIPGUARD_TELEMETRY: '0', DO_NOT_TRACK: '0' }],
  ['DO_NOT_TRACK=1', { SHIPGUARD_TELEMETRY: '1', DO_NOT_TRACK: '1' }],
  ['SHIPGUARD_SAFE_MODE=1', { ...ON, SHIPGUARD_SAFE_MODE: '1' }],
]

let cliPath = ''
let repo = ''
const made: RecordedCli[] = []

beforeAll(() => {
  cliPath = buildVariant('published', 'privacy')
  repo = mkSeededRepo()
})
afterAll(() => { made.forEach((c) => c.cleanup()); cleanupPrivacyTrees() })

const fresh = (opts: { freshInstall?: boolean } = {}): RecordedCli => {
  const c = makeRecordedCli(cliPath, opts)
  made.push(c)
  return c
}

async function runAll(cli: RecordedCli, env: NodeJS.ProcessEnv): Promise<Array<[string, RecordedRun]>> {
  const out: Array<[string, RecordedRun]> = []
  for (const [name, args] of ARGS) out.push([name, await cli.run(args, { cwd: repo, env })])
  return out
}

const callOf = (a: Attempt): { host: string; path: string; proto: string } => {
  const u = new URL(a.url)
  return { host: u.host, path: u.pathname, proto: u.protocol }
}

function forbiddenInWire(): string[] {
  return [...secretSeeds().map((s) => s.value), ...payloadSeeds().map((p) => p.raw), 'seed-app', 'config.ts', 'handler.ts', '.mcp.json', 'settings.json', 'express', repo, 'sg-privacy']
}

describe('telemetry off: not one request', () => {
  it.each(OFF_MODES)('%s: every command makes 0 requests', async (_name, env) => {
    const cli = fresh({ freshInstall: true })
    for (const [name, r] of await runAll(cli, env)) expect(r.attempts, `${name} sent ${JSON.stringify(r.attempts)}`).toEqual([])
  })

  it('the saved setting (`telemetry disable`): every later command makes 0 requests', async () => {
    const cli = fresh({ freshInstall: true })
    const off = await cli.run(['telemetry', 'disable'], { cwd: repo, env: ON })
    expect(off.attempts).toEqual([])
    for (const [name, r] of await runAll(cli, ON)) expect(r.attempts, `${name} sent ${JSON.stringify(r.attempts)}`).toEqual([])
  })
})

describe('telemetry on: only the usage ping, and it carries no source', () => {
  let runs: Array<[string, RecordedRun]> = []
  let first: RecordedRun
  beforeAll(async () => {
    const cli = fresh({ freshInstall: true })
    first = await cli.run(['scan', '--json'], { cwd: repo, env: ON })
    runs = [['first-scan-json', first], ...(await runAll(cli, ON))]
  })

  it('control: the pings are sent (so the checks below are not vacuous)', () => {
    expect(runs.flatMap(([, r]) => r.attempts).length).toBeGreaterThan(0)
    expect(first.attempts.length).toBeGreaterThan(0)
  })

  it('every request is on the 0.14.0 list: the telemetry endpoint, nothing else', () => {
    for (const [name, r] of runs) {
      for (const a of r.attempts) {
        const c = callOf(a)
        const known = WIRE_CALLS.find((w) => w.host === c.host && w.path === c.path)
        expect(known, `${name}: unknown request ${a.url}`).toBeDefined()
        expect(c.proto).toBe('https:')
        expect(known?.needs, `${name}: ${a.url} needs a sign-in`).toBe('telemetry')
        expect(a.url).toBe(PROD_TELEMETRY_URL)
      }
    }
  })

  it('every ping body has the 0.14.0 fields only, and short enum-like values', () => {
    for (const [name, r] of runs) {
      for (const a of r.attempts) {
        const body = JSON.parse(a.body) as Record<string, unknown>
        const allowed = 'event' in body ? LIFECYCLE_PING_KEYS : SCAN_PING_KEYS
        expect(Object.keys(body).filter((k) => !allowed.includes(k)), `${name}: extra field`).toEqual([])
        expect(a.body.length, `${name}: ping size`).toBeLessThan(700)
      }
    }
  })

  it('no seed, no file name, no project name and no project path in any ping', () => {
    for (const [name, r] of runs) {
      for (const a of r.attempts) for (const f of forbiddenInWire()) expect(a.body.includes(f) || a.url.includes(f), `${name}: ping carries ${f.slice(0, 16)}`).toBe(false)
    }
  })

  it('no rulebook, sign-in or account request without a sign-in', () => {
    for (const [name, r] of runs) for (const a of r.attempts) expect(new URL(a.url).pathname, name).toBe('/api/cli-telemetry')
  })

  it('the output of these runs holds no seed (the first-run notice and the usage-ping text included)', () => {
    const leaks = runs.flatMap(([name, r]) => [...findLeaks(`${name}:stdout`, r.stdout), ...findLeaks(`${name}:stderr`, r.stderr)])
    // Only the seeds in file content are in this project; the file-name carriers are in channels-cli.test.ts.
    expect(formatLeaks(leaks)).toBe('')
  })
})
