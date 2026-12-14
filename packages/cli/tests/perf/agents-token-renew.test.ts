/**
 * A signed-in `agents` run renews an expired sign-in with the real sign-in code (a made-up server answer, no network), and that
 * rewrites the sign-in file. `--what-it-reads` must say so: the only write beyond a run with a valid sign-in is that one file,
 * and every file the run writes is named in the Written list. Node's file calls are traced for writes. Everything here is made up.
 */
import { chmodSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

const trace = vi.hoisted(() => ({ on: false, written: new Set<string>() }))
// The sign-in code fixes the home folder when it loads: point the home folder at a throwaway one before anything loads.
const fake = vi.hoisted(() => {
  const fs = process.getBuiltinModule('node:fs')
  const os = process.getBuiltinModule('node:os')
  const path = process.getBuiltinModule('node:path')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-renew-'))
  const home = path.join(root, 'home')
  fs.mkdirSync(home, { recursive: true })
  process.env['HOME'] = home
  delete process.env['SHIPGUARD_API_KEY']
  return { root, home }
})
vi.mock('node:fs', async (orig) => {
  const real = await orig<typeof import('node:fs')>()
  const note = (p: unknown): void => {
    if (trace.on && typeof p === 'string') trace.written.add(p)
  }
  const writing = real.constants.O_WRONLY | real.constants.O_RDWR | real.constants.O_CREAT
  const open = ((...a: Parameters<typeof real.openSync>) => {
    const flags = a[1]
    const writes = typeof flags === 'string' ? /[wax+]/.test(flags) : ((flags ?? 0) & writing) !== 0
    if (writes) note(a[0])
    return real.openSync(...a)
  }) as typeof real.openSync
  const writeFile = ((...a: Parameters<typeof real.writeFileSync>) => {
    note(a[0])
    return real.writeFileSync(...a)
  }) as typeof real.writeFileSync
  const append = ((...a: Parameters<typeof real.appendFileSync>) => {
    note(a[0])
    return real.appendFileSync(...a)
  }) as typeof real.appendFileSync
  const rename = ((...a: Parameters<typeof real.renameSync>) => {
    note(a[1])
    return real.renameSync(...a)
  }) as typeof real.renameSync
  return { ...real, openSync: open, writeFileSync: writeFile, appendFileSync: append, renameSync: rename }
})
vi.setConfig({ testTimeout: 60_000 })

// The setup files have already loaded the file helpers with the real node:fs: load everything again with the traced one.
vi.resetModules()
const { runAgents } = await import('../../src/commands/agents.js')
const { allReadJson } = await import('../../src/modules/agent-card/read-paths.js')

const root = fake.root
const home = fake.home
const project = join(root, 'project')
const signInFile = join(home, '.config', 'shipguard', 'credentials.json')
const realFetch = globalThis.fetch
const b64 = (o: object): string => Buffer.from(JSON.stringify(o)).toString('base64url')
const fakeToken = (name: string): string => `${b64({ alg: 'none' })}.${b64({ sub: name })}.TEST_ONLY_FAKE_SIGNATURE`

function plantSignIn(expiresAt: number): void {
  mkdirSync(join(signInFile, '..'), { recursive: true })
  writeFileSync(signInFile, JSON.stringify({ accessToken: fakeToken('old-subject'), refreshToken: 'TEST_ONLY_FAKE_REFRESH', expiresAt, apiUrl: 'https://agenticcli.dev' }))
  chmodSync(signInFile, 0o600)
}

beforeAll(() => {
  expect(process.env['HOME']).toBe(home)
  mkdirSync(join(project, '.git'), { recursive: true })
  writeFileSync(join(project, '.git', 'HEAD'), 'ref: refs/heads/main\n')
  writeFileSync(join(project, 'CLAUDE.md'), 'made up\n')
})
afterAll(() => rmSync(root, { recursive: true, force: true }))
afterEach(() => {
  globalThis.fetch = realFetch
})

/** The refresh answer is a made-up new token; the rulebook request fails like a lost network, so no rules and no floor are touched. */
function stubServer(): { refreshCalls: number } {
  const seen = { refreshCalls: 0 }
  globalThis.fetch = (async (url: unknown) => {
    if (String(url).endsWith('/api/auth/device/refresh')) {
      seen.refreshCalls++
      const text = JSON.stringify({ access_token: fakeToken('new-subject'), refresh_token: 'TEST_ONLY_FAKE_REFRESH_2', expires_in: 900 })
      return { ok: true, status: 200, headers: { get: () => null }, text: () => Promise.resolve(text), json: () => Promise.resolve(JSON.parse(text)) }
    }
    throw new TypeError('made-up network failure')
  }) as unknown as typeof fetch
  return seen
}

async function signedInRun(): Promise<string[]> {
  trace.written.clear()
  trace.on = true
  try {
    const NOW = (): Date => new Date('2026-12-14T10:00:00.000Z')
    await runAgents({ json: true }, { projectDir: project, homeDir: home, consent: async () => true, lockDir: join(root, 'lock'), rows: {}, now: NOW })
  } finally {
    trace.on = false
  }
  return [...trace.written]
}

// A temporary copy the guarded writer makes beside a file while it is written: process id and random hex.
const TMP = /\.\d+\.[0-9a-f]{16}\.tmp$/
const base = (abs: string): string => abs.replace(TMP, '')

/** The Written list as made-up-home paths: exact files, and `~/` entries whose <words> stand for any name. */
function writtenList(): { exact: Set<string>; patterns: RegExp[] } {
  const list = allReadJson().writes
  const exact = new Set(list.filter((w) => !w.startsWith('~/')).flatMap((w) => [join(project, w), join(home, '.config', 'shipguard', w)]))
  const patterns = list.filter((w) => w.startsWith('~/')).map((w) => new RegExp(`^${join(home, w.slice(2)).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/<[^>]*>/g, '[^/]+')}$`))
  return { exact, patterns }
}

describe('renewing an expired sign-in', () => {
  it('rewrites only the sign-in file beyond a run with a valid sign-in, and the Written list names it', async () => {
    const server = stubServer()
    plantSignIn(Date.now() + 3_600_000)
    const valid = await signedInRun()
    expect(server.refreshCalls).toBe(0)
    expect(valid.map(base)).not.toContain(signInFile)

    plantSignIn(Date.now() - 60_000)
    const expired = await signedInRun()
    expect(server.refreshCalls).toBe(1)
    // The expired token was renewed on disk, still owner-only, with the made-up new token.
    expect(JSON.parse(readFileSync(signInFile, 'utf-8')).refreshToken).toBe('TEST_ONLY_FAKE_REFRESH_2')
    expect(statSync(signInFile).mode & 0o777).toBe(0o600)

    const extra = [...new Set(expired.map(base))].filter((p) => !new Set(valid.map(base)).has(p))
    expect(extra).toEqual([signInFile])

    // Every file the run wrote, including the renewed sign-in file and its temporary copy, is named in the Written list.
    const { exact, patterns } = writtenList()
    const unnamed = expired.filter((p) => !p.startsWith(`${root}/lock`) && !exact.has(base(p)) && !patterns.some((r) => r.test(p)))
    expect(unnamed).toEqual([])
  })
})
