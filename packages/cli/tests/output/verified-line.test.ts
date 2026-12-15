// Fake test keys below: assembled at runtime from parts, never valid (rules: tests/helpers/fake-keys.ts).
/**
 * The "Verified by rescan" line is printed on every screen run, in the same words as the JSON `verified.line`,
 * with a second line when every earlier blocking finding is fixed and nothing blocks now.
 */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { cleanupTrees, mkTree, runCli, ENV_KEY_LINE } from '../helpers/cli-fixture.js'

vi.setConfig({ testTimeout: 60_000 })
const env = { SHIPGUARD_TELEMETRY: '0', DO_NOT_TRACK: '1' }
afterAll(cleanupTrees)

const project = (): string =>
  mkTree({ 'package.json': '{"name":"p"}', '.env': ENV_KEY_LINE, 'index.js': 'console.log(1)\n' }, { git: true })

describe('Verified by rescan on the screen', () => {
  it('first run: the line is printed and says nothing was compared', async () => {
    const run = await runCli(['scan', project()], { env })
    expect(run.stdout.replace(/\s+/g, ' ')).toMatch(/Verified by rescan: 0 of 0 fixed, 0 new, 0 ignored \(first run, nothing to compare\)/)
  })

  it('after the fix: the line counts fixed, and the all-fixed line follows', async () => {
    const dir = project()
    await runCli(['scan', dir], { env })
    writeFileSync(join(dir, '.env'), 'AWS_REGION=us-east-1\n')
    const run = await runCli(['scan', dir], { env })
    expect(run.stdout).toMatch(/^Verified by rescan: [1-9]\d* of [1-9]\d* fixed, 0 new, 0 ignored$/m)
    expect(run.stdout).toMatch(/^Fixed: all [1-9]\d* earlier blocking findings are gone\.$/m)
  })

  it('the screen line and the JSON line are the same words', async () => {
    const dir = project()
    await runCli(['scan', dir], { env })
    writeFileSync(join(dir, '.env'), 'AWS_REGION=us-east-1\n')
    const json = (await runCli(['scan', dir, '--json'], { env })).json
    // The JSON run is the second comparison: the state now holds the clean run, so rewrite the secret and fix it again.
    writeFileSync(join(dir, '.env'), ENV_KEY_LINE)
    await runCli(['scan', dir, '--json'], { env })
    writeFileSync(join(dir, '.env'), 'AWS_REGION=us-east-1\n')
    const screen = await runCli(['scan', dir], { env })
    expect(json?.verified.line).toMatch(/^Verified by rescan: /)
    expect(screen.stdout).toContain(json?.verified.line)
  })

  it('a blocker still there: no all-fixed line', async () => {
    const dir = project()
    await runCli(['scan', dir], { env })
    const run = await runCli(['scan', dir], { env })
    expect(run.stdout).toMatch(/^Verified by rescan: 0 of [1-9]\d* fixed, 0 new, 0 ignored$/m)
    expect(run.stdout).not.toMatch(/Fixed: all/)
  })
})
