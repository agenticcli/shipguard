/** The first-run usage ping: held until `agents` has finished its work; unchanged for every other command. */
import { createServer, type Server } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Command } from 'commander'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFirstRunPing } from '../../src/core/first-run-ping.js'

let server: Server
let hits: Array<{ event: string }>
let cfg: string
let env: NodeJS.ProcessEnv
let stderr: string[]

beforeEach(async () => {
  hits = []
  cfg = mkdtempSync(join(tmpdir(), 'sg-ping-'))
  server = createServer((req, res) => {
    let b = ''
    req.on('data', (d) => (b += d))
    req.on('end', () => {
      hits.push(JSON.parse(b) as { event: string })
      res.statusCode = 204
      res.end()
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/cli-telemetry`
  env = { SHIPGUARD_TELEMETRY_URL: url, SHIPGUARD_TELEMETRY: '1' }
  stderr = []
  vi.spyOn(process.stderr, 'write').mockImplementation((s: unknown) => {
    stderr.push(String(s))
    return true
  })
})
afterEach(async () => {
  vi.restoreAllMocks()
  await new Promise<void>((r) => server.close(() => r()))
  rmSync(cfg, { recursive: true, force: true })
})

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

function build(onAgents: () => Promise<void>, onScan: () => Promise<void> = async () => {}): Command {
  const program = new Command().exitOverride()
  installFirstRunPing(program, { published: true, env, configDir: cfg })
  const agents = program.command('agents').action(onAgents)
  agents.command('approve').action(onAgents)
  program.command('scan').action(onScan)
  program.command('gate').action(async () => {})
  return program
}

describe('agents: nothing is sent before the run ends', () => {
  it('no request while the action runs, one request after it returns', async () => {
    let during = -1
    const program = build(async () => {
      await wait(150)
      during = hits.length
    })
    await program.parseAsync(['node', 'sg', 'agents'])
    expect(during).toBe(0)
    expect(hits.map((h) => h.event)).toEqual(['cli_first_run'])
  })
  it('the notice about the ping is also printed after the work, not before', async () => {
    let noticeBefore = true
    const program = build(async () => {
      await wait(50)
      noticeBefore = stderr.join('').length > 0
    })
    await program.parseAsync(['node', 'sg', 'agents'])
    expect(noticeBefore).toBe(false)
  })
  it('a subcommand of agents is held too', async () => {
    let during = -1
    const program = build(async () => {
      await wait(100)
      during = hits.length
    })
    await program.parseAsync(['node', 'sg', 'agents', 'approve'])
    expect(during).toBe(0)
    expect(hits).toHaveLength(1)
  })
  it('nothing is sent when the action fails', async () => {
    const program = build(async () => {
      throw new Error('boom')
    })
    await expect(program.parseAsync(['node', 'sg', 'agents'])).rejects.toThrow('boom')
    expect(hits).toEqual([])
  })
  it('nothing is sent when the action catches its error and sets a failure exit code', async () => {
    const before = process.exitCode
    const program = build(async () => {
      process.exitCode = 3
    })
    try {
      await program.parseAsync(['node', 'sg', 'agents'])
      expect(hits).toEqual([])
    } finally {
      process.exitCode = before
    }
  })
  it.each([
    ['DO_NOT_TRACK=1', { DO_NOT_TRACK: '1' }],
    ['SHIPGUARD_TELEMETRY=0', { SHIPGUARD_TELEMETRY: '0' }],
  ])('opt-out %s: nothing is sent and nothing is printed', async (_n, extra) => {
    env = { ...env, ...extra }
    const program = build(async () => {})
    await program.parseAsync(['node', 'sg', 'agents'])
    expect(hits).toEqual([])
    expect(stderr.join('')).toBe('')
  })
})

describe('other commands are unchanged', () => {
  it('scan still pings before its action', async () => {
    let during = -1
    const program = build(async () => {}, async () => {
      during = hits.length
    })
    await program.parseAsync(['node', 'sg', 'scan'])
    expect(during).toBe(1)
    expect(hits).toHaveLength(1)
  })
  it('gate never pings', async () => {
    await build(async () => {}).parseAsync(['node', 'sg', 'gate'])
    expect(hits).toEqual([])
  })
})
