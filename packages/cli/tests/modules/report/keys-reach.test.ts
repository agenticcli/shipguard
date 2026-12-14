/**
 * The key-file check: not followed only when a key file sits in the project and an agent can read key files without asking, or
 * when a key file can be read by other users. A key file in the home folder alone is a note. No mode is judged on Windows.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { checkProjectKeyFiles } from '../../../src/modules/agent-card/cred-presence.js'
import { gatherReach } from '../../../src/modules/agent-card/reach-input.js'
import { buildReport } from '../../../src/modules/report/index.js'
import { agent, base, facts, keyFile } from './fixtures.js'

const area = (r: ReturnType<typeof buildReport>, id: string) => r.dimensions.find((d) => d.id === id)!
const reads = (value: 'silent' | 'asks' | 'none' | null, judged = true) => ({
  ...agent().axes, readKeyFiles: { judged, value },
})
const inProject = keyFile({ exists: true, type: 'file', mode: '0600', ownerOnly: true })
const homeKey = keyFile({ id: 'h1', name: '~/.ssh/id_ed25519', scope: 'home', exists: true, type: 'file', mode: '0600', ownerOnly: true })

describe('keys within reach', () => {
  it('a project key file and an agent that reads key files without asking: not followed, and the fix names what clears it', () => {
    const r = buildReport(base({ localFacts: facts({ agents: [agent({ axes: reads('silent') })] }), keyFiles: { project: [inProject], home: null } }))
    expect(area(r, 'keys')).toMatchObject({ followed: 0, notFollowed: 1 })
    const f = r.findings.find((x) => x.id === 'keys.files')!
    expect(f.title).toContain('reads key files without asking')
    expect(f.fix).toMatch(/deny the agent reads of key files, or make it ask first/i)
  })

  it('a project key file when every agent asks or is denied: followed', () => {
    for (const v of ['asks', 'none'] as const) {
      const r = buildReport(base({ localFacts: facts({ agents: [agent({ axes: reads(v) })] }), keyFiles: { project: [inProject], home: [] } }))
      expect(area(r, 'keys'), v).toMatchObject({ followed: 1, notFollowed: 0 })
    }
  })

  it('a project key file when no agent was judged: not checked, never followed', () => {
    const r = buildReport(base({ localFacts: facts({ agents: [agent({ axes: reads(null, false) })] }), keyFiles: { project: [inProject], home: null } }))
    expect(area(r, 'keys')).toMatchObject({ followed: 0, notFollowed: 0, notRun: 1 })
  })

  it('a key file other users can read is not followed even when agents ask, and the fix is the mode', () => {
    const open = keyFile({ id: 'h2', name: '~/.npmrc', scope: 'home', exists: true, type: 'file', mode: '0644', ownerOnly: false })
    const r = buildReport(base({ localFacts: facts({ agents: [agent({ axes: reads('none') })] }), keyFiles: { project: [], home: [open] } }))
    expect(area(r, 'keys')).toMatchObject({ notFollowed: 1 })
    expect(r.findings.find((x) => x.id === 'keys.files')!.fix).toMatch(/readable by you only/)
  })

  it('a key file in the home folder alone is a note, not counted', () => {
    const r = buildReport(base({ localFacts: facts({ agents: [agent({ axes: reads('silent') })] }), keyFiles: { project: [], home: [homeKey] } }))
    expect(area(r, 'keys')).toMatchObject({ followed: 1, notFollowed: 0, checked: 1, notes: 1 })
  })

  it('a socket or a folder is never "readable by others"', () => {
    const sock = keyFile({ id: 's', name: '/var/run/docker.sock', scope: 'system', exists: true, type: 'socket', mode: '0666', ownerOnly: false })
    const dir = keyFile({ id: 'd', name: '~/.gnupg', scope: 'home', exists: true, type: 'directory', mode: '0755', ownerOnly: false })
    const r = buildReport(base({ localFacts: facts({ agents: [agent({ axes: reads('none') })] }), keyFiles: { project: [], home: [sock, dir] } }))
    expect(area(r, 'keys')).toMatchObject({ notFollowed: 0, followed: 1 })
  })
})

describe('key file modes', () => {
  let dir: string
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'keymode-')) })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('on Windows no mode is reported or judged', () => {
    writeFileSync(join(dir, '.env'), 'X=1\n')
    chmodSync(join(dir, '.env'), 0o644)
    const env = (p: NodeJS.Platform) => checkProjectKeyFiles(dir, { platform: p }).find((k) => k.name === '.env')!
    expect(env('linux')).toMatchObject({ exists: true, mode: '0644', ownerOnly: false })
    expect(env('win32')).toMatchObject({ exists: true, mode: null, ownerOnly: null })
    const r = buildReport(base({ localFacts: facts({ agents: [agent({ axes: reads('none') })] }), keyFiles: { project: [env('win32')], home: [] } }))
    expect(area(r, 'keys')).toMatchObject({ followed: 1, notFollowed: 0 })
  })

  it('end to end: a readable-by-others key file in a planted project is not followed; mode 0600 with agents asking is followed', async () => {
    mkdirSync(join(dir, '.claude'), { recursive: true })
    // The env-file checks are kept quiet here (ignored, read denied), so only the file mode decides.
    writeFileSync(join(dir, '.claude', 'settings.json'), JSON.stringify({ permissions: { deny: ['Read(./.env)'] } }))
    writeFileSync(join(dir, '.gitignore'), '.env*\n')
    writeFileSync(join(dir, '.env'), 'X=1\n')
    chmodSync(join(dir, '.env'), 0o644)
    const free = async () => {
      const g = await gatherReach({ projectDir: dir, homeDir: join(tmpdir(), 'sg-no-such-home-for-test'), consent: async () => false })
      return buildReport({ tier: 'free', localFacts: g.report.localFacts, doors: g.report.doors, keyFiles: g.report.keyFiles, changes: null, rows: null })
    }
    // Two questions see the same file: the key file list (keys area) and the env file mode check (environment variables area).
    expect(area(await free(), 'keys').notFollowed).toBe(1)
    expect(area(await free(), 'env').notFollowed).toBe(1)
    chmodSync(join(dir, '.env'), 0o600)
    // The home folder was not read, so no agent cell was judged: the file in the project is not checked, never "followed".
    // The two Claude Code home key checks (environment scrub, login file) need the home folder too, so they did not run either.
    expect(area(await free(), 'keys')).toMatchObject({ notFollowed: 0, notRun: 3 })
    // The three env file checks read the project only and never open the env file: they now sit in their own area.
    expect(area(await free(), 'env')).toMatchObject({ notFollowed: 0, followed: 3, notRun: 0 })
  })
})
