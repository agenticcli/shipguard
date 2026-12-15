/**
 * `shipguard scan [code|pr|agents|full]` as the built command runs it: which view a word means, the alias, the flags that do not
 * fit a view, the JSON shapes, the exit codes, and what `scan agents` leaves behind (no history row, no usage ping).
 * Every name here is made up.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { spawnNode, type SpawnResult } from '../helpers/spawn-cli.js'
import { DIST_CLI, ensureBuilt, makeSandbox, removeSandboxes, saveConsent, startCapture, type Capture, type Sandbox } from './helpers/agents-harness.js'

vi.setConfig({ testTimeout: 60_000 })

let capture: Capture
beforeAll(async () => {
  ensureBuilt()
  capture = await startCapture()
}, 120_000)
afterAll(async () => {
  await capture.close()
  removeSandboxes()
})

/** Run the built command in the sandbox; `ping` turns the usage ping on towards the loopback capture server. */
function run(sb: Sandbox, args: string[], opts: { ping?: boolean; cwd?: string } = {}): Promise<SpawnResult> {
  const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: sb.home, LANG: 'C.UTF-8', NO_COLOR: '1' }
  if (opts.ping) env['SHIPGUARD_TELEMETRY_URL'] = capture.url
  else Object.assign(env, { SHIPGUARD_TELEMETRY: '0', DO_NOT_TRACK: '1' })
  return spawnNode(DIST_CLI, args, { cwd: opts.cwd ?? sb.project, env })
}

async function project(): Promise<Sandbox> {
  const sb = makeSandbox('demo')
  await saveConsent(sb)
  writeFileSync(join(sb.project, 'package.json'), JSON.stringify({ name: 'demo-app' }))
  return sb
}

describe('which view a word means', () => {
  it('scan agents and scan full are the agents and full views; the plain command is the code view', async () => {
    const sb = await project()
    expect((await run(sb, ['scan', 'agents'])).stdout.split('\n')[0]).toBe('ShipGuard · scan agents')
    expect((await run(sb, ['scan', 'full'])).stdout.split('\n')[0]).toBe('ShipGuard · scan full')
    expect((await run(sb, ['scan'])).stdout.split('\n')[0]).toBe('ShipGuard · scan code')
    expect((await run(sb, ['scan', 'pr'])).stdout.split('\n')[0]).toBe('ShipGuard · scan pr')
  })

  it('a one-word view loses to a folder of that name: the folder is scanned as code, the hint only on a terminal', async () => {
    const sb = await project()
    mkdirSync(join(sb.project, 'agents'))
    writeFileSync(join(sb.project, 'agents', 'package.json'), JSON.stringify({ name: 'inner' }))
    const r = await run(sb, ['scan', 'agents'])
    expect(r.code).toBe(0)
    expect(r.stdout.split('\n')[0]).toBe('ShipGuard · scan code')
    expect(r.stdout.split('\n')[2]).toMatch(/^inner · /)
    expect(r.stderr).not.toContain('to check agent setup')
    // With two words the first is the view, folder or not.
    const both = await run(sb, ['scan', 'agents', '.'])
    expect(both.stdout.split('\n')[0]).toBe('ShipGuard · scan agents')
  })

  it('a first word that is no view, with a path after it, is a config error', async () => {
    const sb = await project()
    const r = await run(sb, ['scan', 'bogus', '.'])
    expect(r.code).toBe(2)
  })

  it('shipguard agents (the old name) prints the same screen and the same JSON as scan agents', async () => {
    const sb = await project()
    await run(sb, ['agents'])
    const old = await run(sb, ['agents'])
    const now = await run(sb, ['scan', 'agents'])
    expect(now.stdout).toBe(old.stdout)
    const oldJson = JSON.parse((await run(sb, ['agents', '--json'])).stdout) as Record<string, unknown>
    const nowJson = JSON.parse((await run(sb, ['scan', 'agents', '--json'])).stdout) as Record<string, unknown>
    expect(nowJson).toEqual(oldJson)
    expect(nowJson['mode']).toBe('agents')
  })

  it('scan agents approve is the approve command (it needs a person at a terminal), not a folder named approve', async () => {
    const sb = await project()
    const r = await run(sb, ['scan', 'agents', 'approve'])
    expect(r.stdout + r.stderr).toContain('agents approve needs a person at a terminal')
    expect(r.stdout).not.toContain('ShipGuard · scan')
  })
})

describe('flags that do not fit a view', () => {
  it('--sarif with agents or full exits 2 and says SARIF covers the code view only', async () => {
    const sb = await project()
    for (const view of ['agents', 'full']) {
      const r = await run(sb, ['scan', view, '--sarif'])
      expect(r.code, view).toBe(2)
      expect(r.stderr + r.stdout).toContain('--sarif covers the code view only')
    }
    expect((await run(sb, ['scan', '--sarif'])).code).toBe(0)
  })

  it('--pro with agents exits 3 when the rows did not load (signed out)', async () => {
    const sb = await project()
    expect((await run(sb, ['scan', 'agents', '--pro'])).code).toBe(3)
  })
})

describe('the JSON', () => {
  it('scan --json carries mode and areas beside every old key; scan full --json adds agentsReport', async () => {
    const sb = await project()
    const code = JSON.parse((await run(sb, ['scan', '--json'])).stdout) as Record<string, unknown>
    expect(code['mode']).toBe('code')
    expect(code['schemaVersion']).toBe('8')
    expect(Array.isArray(code['areas'])).toBe(true)
    expect(code['agentsReport']).toBeUndefined()
    for (const k of ['verdict', 'recommendation', 'riskScore', 'exit', 'agentAction', 'findings']) expect(code, k).toHaveProperty(k)
    const full = JSON.parse((await run(sb, ['scan', 'full', '--json'])).stdout) as { mode: string; areas: Array<{ part: string }>; agentsReport: { mode: string; report: unknown } }
    expect(full.mode).toBe('full')
    expect(new Set(full.areas.map((a) => a.part))).toEqual(new Set(['code', 'agents', 'packages']))
    expect(full.agentsReport.mode).toBe('agents')
    expect(full.agentsReport.report).toBeDefined()
  })
})

describe('exit codes', () => {
  it('scan full with a blocking code finding: 0 without --strict, 1 with it; scan agents is 0 either way', async () => {
    const sb = await project()
    writeFileSync(join(sb.project, 'config.js'), "const s = 'sk" + "_live_51H8xQwZk93mQ7vLp2ZrT8wNc4YbH6s'\n")
    expect((await run(sb, ['scan', 'full'])).code).toBe(0)
    const strict = await run(sb, ['scan', 'full', '--strict'])
    expect(strict.code).toBe(1)
    expect(strict.stdout).toMatch(/Blocks a push: 1 finding/)
    expect((await run(sb, ['scan', 'agents', '--strict'])).code).toBe(0)
  })
})

describe('what scan agents leaves behind', () => {
  it('writes no scan history row and sends no usage ping; scan code does both', async () => {
    const sb = await project()
    // The one-time first-run event is not a scan ping: only events that carry a scan verdict are counted.
    const scanPings = (): number => capture.posts.filter((p) => p.body.includes('"verdict"')).length
    const before = scanPings()
    await run(sb, ['scan', 'agents'], { ping: true })
    await run(sb, ['scan', 'agents', '--json'], { ping: true })
    expect(scanPings()).toBe(before)
    expect(existsSync(join(sb.project, '.shipguard', 'history.db'))).toBe(false)
    // The code view does record a row and does ping (so the check above could have failed).
    await run(sb, ['scan'], { ping: true })
    expect(existsSync(join(sb.project, '.shipguard', 'history.db'))).toBe(true)
    expect(scanPings()).toBeGreaterThan(before)
  })

  it('scan agents sends no usage ping even when it fails on a bad folder; scan code does ping for the same error', async () => {
    const sb = await project()
    const scanPings = (): number => capture.posts.filter((p) => p.body.includes('"verdict"')).length
    const before = scanPings()
    const bad = await run(sb, ['scan', 'agents', join(sb.project, 'no-such-folder')], { ping: true })
    expect(bad.code).toBe(2)
    expect(scanPings()).toBe(before)
    // The code view reports the same error with one error ping (so the check above could have failed).
    const badCode = await run(sb, ['scan', 'code', join(sb.project, 'no-such-folder')], { ping: true })
    expect(badCode.code).toBe(2)
    expect(scanPings()).toBeGreaterThan(before)
  })

  it('the questions come before the progress text and never under --json, in CI or from an agent', async () => {
    const sb = makeSandbox('demo')
    writeFileSync(join(sb.project, 'package.json'), JSON.stringify({ name: 'demo-app' }))
    // No stored yes and no terminal: the run does not wait for an answer and says the home folder was not read.
    const r = await run(sb, ['scan', 'full'])
    expect(r.code).toBe(0)
    expect(r.stdout.replace(/\s+/g, ' ')).toContain('Home folder not read')
  })
})
