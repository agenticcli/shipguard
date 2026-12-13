/**
 * Privacy gate, the wire, mode "the saved setting": after `telemetry disable` the built CLI (a published build, as users run it)
 * runs every command on the seeded project while a recorder replaces fetch (tests/helpers/recorded-cli.ts); not one request may
 * be attempted. One file per mode (see network-cli-shared.ts); the telemetry-on mode and its checks are in network-cli-on.test.ts.
 */
import { describe, expect, it, vi } from 'vitest'
import { ON, fresh, repo, runAll, useSeededWire } from './network-cli-shared.js'

vi.setConfig({ testTimeout: 120_000, hookTimeout: 300_000 })

useSeededWire('privacy-off-saved')

describe('telemetry off: not one request', () => {
  it('the saved setting (`telemetry disable`): every later command makes 0 requests', async () => {
    const cli = fresh({ freshInstall: true })
    const off = await cli.run(['telemetry', 'disable'], { cwd: repo, env: ON })
    expect(off.attempts).toEqual([])
    for (const [name, r] of await runAll(cli, ON)) expect(r.attempts, `${name} sent ${JSON.stringify(r.attempts)}`).toEqual([])
  })
})
