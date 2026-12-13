/**
 * Privacy gate, the wire, telemetry on: the built CLI (a published build, as users run it) scans the seeded project with every
 * output flag, with telemetry on, while a recorder replaces fetch (tests/helpers/recorded-cli.ts), so nothing leaves the machine
 * and every attempted request is written down. Asserted:
 *  - telemetry on: only the usage ping to the 0.14.0 endpoint, with the 0.14.0 body fields, and no seed, no file name, no
 *    project name and no project path in it; nothing else, in particular no rulebook request without a sign-in;
 *  - every request of every run is on the 0.14.0 list of calls (network-baseline.ts);
 *  - the output of these runs is clean, the first-run notice and the ping text included.
 * The four ways to be off (env opt-out, Do Not Track, safe mode, the saved setting) are one file each: network-cli-off-*.test.ts,
 * with the shared commands and helpers in network-cli-shared.ts.
 * The request of a signed-in scan (rulebook) is recorded in channels-pro.test.ts, where a signed release can be served.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { type RecordedRun } from '../helpers/recorded-cli.js'
import { LIFECYCLE_PING_KEYS, PROD_TELEMETRY_URL, SCAN_PING_KEYS, WIRE_CALLS } from './network-baseline.js'
import { ON, callOf, forbiddenInWire, fresh, repo, runAll, useSeededWire } from './network-cli-shared.js'
import { findLeaks, formatLeaks } from './seeds.js'

vi.setConfig({ testTimeout: 120_000, hookTimeout: 300_000 })

useSeededWire('privacy-on')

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
