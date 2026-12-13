/**
 * Privacy gate, the wire, mode SHIPGUARD_SAFE_MODE=1: the built CLI (a published build, as users run it) runs every command
 * on the seeded project while a recorder replaces fetch (tests/helpers/recorded-cli.ts); not one request may be attempted.
 * One file per mode (see network-cli-shared.ts); the telemetry-on mode and its checks are in network-cli-on.test.ts.
 */
import { describe, expect, it, vi } from 'vitest'
import { OFF_SAFE, fresh, runAll, useSeededWire } from './network-cli-shared.js'

vi.setConfig({ testTimeout: 120_000, hookTimeout: 300_000 })

useSeededWire('privacy-off-safe')

describe('telemetry off: not one request', () => {
  it.each([OFF_SAFE])('%s: every command makes 0 requests', async (_name, env) => {
    const cli = fresh({ freshInstall: true })
    for (const [name, r] of await runAll(cli, env)) expect(r.attempts, `${name} sent ${JSON.stringify(r.attempts)}`).toEqual([])
  })
})
