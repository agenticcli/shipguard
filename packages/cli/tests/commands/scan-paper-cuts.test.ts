/**
 * Paper cuts in the scan output.
 *
 * FAIL-BEFORE: (1) the header said "scanning my-app" for any folder without a policy file;
 * (2) with DO_NOT_TRACK=1 the first run still printed the "usage-ping id" write line;
 * (3) JSON said coverage.complete:false together with agentAction:proceed.
 * PASS-AFTER: (1) the header names the package or the folder; (2) nothing about a usage ping is printed or
 * written; (3) incomplete coverage never says proceed.
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanupTrees, mkTree, runCli } from '../helpers/cli-fixture.js'

vi.setConfig({ testTimeout: 30_000 })

const homes: string[] = []
function freshHome(): string {
  const h = mkdtempSync(join(tmpdir(), 'sg-home-'))
  homes.push(h)
  return h
}
afterEach(() => {
  cleanupTrees()
  for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true })
})

// eslint-disable-next-line no-control-regex
const stripAnsi = (s: string): string => s.replace(/\x1b\[[0-9;]*m/g, '')

describe('scan header names the project', () => {
  it('uses the package name when there is no policy file', async () => {
    const dir = mkTree({ 'package.json': '{"name":"plain-app"}', 'ok.js': 'const ok = 1\n' })
    const r = await runCli(['scan', dir], { env: { HOME: freshHome() } })
    expect(stripAnsi(r.stdout + r.stderr)).toContain('scanning plain-app')
    expect(stripAnsi(r.stdout + r.stderr)).not.toContain('scanning my-app')
  })

  it('uses the folder name when there is no package name', async () => {
    const dir = mkTree({ 'pyproject.toml': '[project]\nname = "x"\n', 'ok.py': 'ok = 1\n' })
    const r = await runCli(['scan', dir], { env: { HOME: freshHome() } })
    const folder = dir.split('/').pop() as string
    expect(stripAnsi(r.stdout + r.stderr)).toContain(`scanning ${folder}`)
  })

  it('keeps the name written in a policy file', async () => {
    const dir = mkTree({
      'package.json': '{"name":"plain-app"}',
      'shipguard.policy.yml': 'version: 1\nproject:\n  name: named-in-policy\n  framework: auto\n  risk_profile: standard\n',
      'ok.js': 'const ok = 1\n',
    })
    const r = await runCli(['scan', dir], { env: { HOME: freshHome() } })
    expect(stripAnsi(r.stdout + r.stderr)).toContain('scanning named-in-policy')
  })
})

describe('DO_NOT_TRACK prints and writes nothing about a usage ping', () => {
  const CLEAN = { 'package.json': '{"name":"fixture"}', 'ok.js': 'const ok = 1\n' }

  it('first run with DO_NOT_TRACK=1: still names what was written, no usage-ping text', async () => {
    const home = freshHome()
    const r = await runCli(['scan', mkTree(CLEAN)], { env: { HOME: home, DO_NOT_TRACK: '1', SHIPGUARD_TELEMETRY: '' } })
    expect(stripAnsi(r.stdout + r.stderr).toLowerCase()).not.toContain('usage-ping')
    expect(stripAnsi(r.stdout + r.stderr).toLowerCase()).not.toContain('usage ping')
    expect(stripAnsi(r.stderr)).toContain('wrote .shipguard/ (reports, history; ignored by git)')
    expect(existsSync(join(home, '.config', 'shipguard', 'telemetry-first-run-sent'))).toBe(false)
    expect(existsSync(join(home, '.config', 'shipguard', 'telemetry.json'))).toBe(false)
  })

  const notices = (r: { stdout: string; stderr: string }): string => stripAnsi(r.stdout + r.stderr).toLowerCase()
  const NOENV = { DO_NOT_TRACK: '', SHIPGUARD_TELEMETRY: '' }

  it('first run after `telemetry disable`: no usage-ping id in the write line', async () => {
    const home = freshHome()
    await runCli(['telemetry', 'disable'], { env: { HOME: home, ...NOENV } })
    const r = await runCli(['scan', mkTree(CLEAN)], { env: { HOME: home, ...NOENV } })
    expect(notices(r)).not.toContain('usage-ping')
    expect(stripAnsi(r.stderr)).toContain('wrote .shipguard/ (reports, history; ignored by git)')
  })

  it('first run with the project policy turning pings off: no usage-ping id in the write line', async () => {
    const dir = mkTree({
      ...CLEAN,
      'shipguard.policy.yml': 'version: 1\nproject:\n  name: p\n  framework: auto\n  risk_profile: standard\ntelemetry:\n  enabled: false\n',
    })
    const r = await runCli(['scan', dir], { env: { HOME: freshHome(), ...NOENV } })
    expect(notices(r)).not.toContain('usage-ping')
    expect(stripAnsi(r.stderr)).toContain('wrote .shipguard/ (reports, history; ignored by git)')
  })

  it('first run with SHIPGUARD_TELEMETRY=0: no usage-ping id in the write line', async () => {
    const r = await runCli(['scan', mkTree(CLEAN)], { env: { HOME: freshHome(), DO_NOT_TRACK: '', SHIPGUARD_TELEMETRY: '0' } })
    expect(notices(r)).not.toContain('usage-ping')
  })

  it('first run without it still prints the write line (unchanged)', async () => {
    const r = await runCli(['scan', mkTree(CLEAN)], { env: { HOME: freshHome(), DO_NOT_TRACK: '', SHIPGUARD_TELEMETRY: '' } })
    expect(stripAnsi(r.stdout + r.stderr)).toContain('usage-ping id')
  })
})

describe('coverage.complete false never goes with proceed', () => {
  it('a note-class unscanned file stays listed as a note, coverage stays complete, action stays proceed', async () => {
    const dir = mkTree({
      'package.json': '{"name":"fixture"}',
      'ok.js': 'const ok = 1\n',
      'blob.dat': Buffer.from([0, 1, 2, 3, 0, 255, 254, 0, 9, 8, 7, 0, 1, 2, 3, 0]),
    })
    const r = await runCli(['scan', dir, '--json'], { env: { HOME: freshHome() } })
    expect(r.json?.coverage.complete).toBe(true)
    expect(r.json?.coverage.notScanned.some((e: { class: string }) => e.class === 'note')).toBe(true)
    expect(r.json?.agentAction).toBe('proceed')
  })

  it('a stop-class gap (a source file that is not valid UTF-8) means complete false and not proceed', async () => {
    const dir = mkTree({ 'package.json': '{"name":"fixture"}', 'ok.js': 'const ok = 1\n', 'bad.js': Buffer.from([0x63, 0x6f, 0x6e, 0x73, 0x74, 0x20, 0xff, 0xfe, 0xc3, 0x28, 0x0a]) })
    const r = await runCli(['scan', dir, '--json'], { env: { HOME: freshHome() } })
    expect(r.json?.coverage.complete).toBe(false)
    expect(r.json?.agentAction).not.toBe('proceed')
  })

  it('complete:false and proceed never appear together; a clean folder is complete and proceeds', async () => {
    const dir = mkTree({ 'package.json': '{"name":"fixture"}', 'ok.js': 'const ok = 1\n' })
    const r = await runCli(['scan', dir, '--json'], { env: { HOME: freshHome() } })
    expect(r.json?.coverage.complete).toBe(true)
    expect(r.json?.agentAction).toBe('proceed')
  })
})
