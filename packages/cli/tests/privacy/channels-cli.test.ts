/**
 * Privacy gate, real built CLI: a seeded project (secrets and hidden payloads in source, agent config and lockfiles, see
 * project.ts) and a second project whose FILE NAMES carry the payloads are scanned through every channel the CLI writes to.
 * No seeded secret value and no raw hidden payload may appear in any of them. Channels: the screen, --json, --quiet, --sarif,
 * --report, --strict stderr, --changed, history, and the files under .shipguard/ and in the home folder.
 *
 * Release gate for the 0.15 privacy claim. A leak found here is a product bug: its test stays, marked as a known leak with
 * the code that causes it, until it is fixed.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { cleanupPrivacyTrees, mkSeededRepo, nameCarrierFiles, seededFiles } from './project.js'
import { cleanupPrivacyHomes, filesBelow, leaksOfFiles, leaksOfRun, mkHome, runCli, type Channel, type Ran } from './run.js'
import { findLeaks, formatLeaks, hiddenCodePoints, payloadSeeds, secretSeeds, tagEncode, type Leak } from './seeds.js'
import { cliPath } from '../helpers/cli-fixture.js'

vi.setConfig({ testTimeout: 120_000, hookTimeout: 240_000 })

const COMMANDS: Array<[string, string[]]> = [
  ['screen', ['scan']],
  ['json', ['scan', '--json']],
  ['quiet', ['scan', '--quiet']],
  ['sarif', ['scan', '--sarif']],
  ['report', ['scan', '--report']],
  ['strict', ['scan', '--strict']],
  ['changed-json', ['scan', '--changed', '--json']],
  ['history', ['history']],
  ['history-json', ['history', '--json']],
]

interface Group {
  repo: string
  home: string
  ran: Map<string, Ran>
  files: Channel[]
}

async function runGroup(repo: string): Promise<Group> {
  const home = mkHome()
  const ran = new Map<string, Ran>()
  for (const [name, args] of COMMANDS) ran.set(name, await runCli(args, { cwd: repo, home }))
  const files = [
    ...filesBelow(join(repo, '.shipguard'), 'project'),
    ...filesBelow(join(home, '.config'), 'home-config'),
    ...filesBelow(join(home, '.shipguard'), 'home-shipguard'),
  ]
  return { repo, home, ran, files }
}

const leaksOf = (g: Group): Leak[] => [...COMMANDS.flatMap(([n]) => leaksOfRun(n, g.ran.get(n) ?? { code: -1, stdout: '', stderr: '' })), ...leaksOfFiles(g.files)]
const only = (leaks: Leak[], kind: Leak['kind']): Leak[] => leaks.filter((l) => l.kind === kind)

let content: Group
let names: Group

beforeAll(async () => {
  cliPath() // the build must exist
  content = await runGroup(mkSeededRepo())
  names = await runGroup(mkSeededRepo(nameCarrierFiles(), { content: false }))
})
afterAll(() => { cleanupPrivacyTrees(); cleanupPrivacyHomes() })

describe('the detector itself', () => {
  it('flags every seed kind (a gate that cannot fail proves nothing)', () => {
    for (const s of secretSeeds()) expect(findLeaks('x', `before ${s.value} after`).map((l) => l.kind)).toContain('secret')
    for (const p of payloadSeeds()) expect(findLeaks('x', `before ${p.raw} after`).length, p.name).toBeGreaterThan(0)
    expect(hiddenCodePoints(tagEncode('A'))).toEqual(['U+E0041'])
    expect(findLeaks('x', 'cleaned: SEEDZW END, aws_access_key, 20 chars, value hidden')).toEqual([])
    // An escaped control character inside a JSON string is checked in its decoded form.
    expect(findLeaks('x', JSON.stringify({ a: 'SEED\u001b[31m' })).map((l) => l.kind)).toContain('hidden-char')
    // A database file: control bytes are fine, a seeded payload as written is not.
    expect(findLeaks('x', 'a\u0000b\u0001', { binary: true })).toEqual([])
    expect(findLeaks('x', `a\u0000${payloadSeeds()[1].raw}`, { binary: true }).map((l) => l.kind)).toEqual(['hidden-char'])
  })

  it('the seeded project really holds every seed in each carrier', () => {
    const all = Object.entries(seededFiles())
    for (const s of secretSeeds()) expect(all.some(([, body]) => body.includes(s.value) || body.includes(JSON.stringify(s.value).slice(1, -1))), s.name).toBe(true)
    for (const p of payloadSeeds()) expect(all.some(([name, body]) => name.includes(p.raw) || body.includes(p.raw) || body.includes(JSON.stringify(p.raw).slice(1, -1))), p.name).toBe(true)
    expect(Object.keys(nameCarrierFiles())).toHaveLength(payloadSeeds().length)
  })
})

describe('the real scan sees the seeded project', () => {
  it('every channel is non-empty and the scan found findings (the seeds were read, not skipped)', () => {
    for (const g of [content, names]) {
      for (const [name] of COMMANDS) {
        const r = g.ran.get(name)
        expect((r?.stdout ?? '').length + (r?.stderr ?? '').length, `${name} printed nothing`).toBeGreaterThan(0)
      }
      const json = JSON.parse(g.ran.get('json')?.stdout ?? '{}') as { findings?: unknown[] }
      expect((json.findings ?? []).length).toBeGreaterThan(0)
    }
  })

  it('writes its reports and history under .shipguard/', () => {
    expect(content.files.some((f) => f.name === 'project:reports/latest.md')).toBe(true)
    expect(content.files.some((f) => f.name === 'project:reports/latest.json')).toBe(true)
    expect(existsSync(join(content.repo, '.shipguard'))).toBe(true)
    expect(readFileSync(join(content.repo, '.shipguard', 'reports', 'latest.md'), 'utf8').length).toBeGreaterThan(100)
  })
})

describe('secrets and payloads in source, agent config and lockfiles: no seed in any output', () => {
  it.each(COMMANDS.map(([n]) => n))('%s: stdout and stderr', (name) => {
    const r = content.ran.get(name)
    expect(r).toBeDefined()
    if (!r) return
    expect(formatLeaks(leaksOfRun(name, r))).toBe('')
  })

  it('every file the CLI wrote under .shipguard/ and in the home folder', () => {
    expect(content.files.length).toBeGreaterThan(0)
    expect(formatLeaks(leaksOfFiles(content.files))).toBe('')
  })
})

// KNOWN LEAK, product bug, fix pending: a file name chosen by the repo is printed unchanged beside a finding, so a name made of
// tag, zero-width, bidi, control or escape characters, or holding a newline, reaches the screen, the JSON, the SARIF, the
// report files and the gate text raw. A name with a newline starts a line of its own: a forged `shipguard-gate:` line.
// The paths are written unchanged by: core/render.ts:240 (screen), core/outcome.ts:219 (JSON `file`), core/sarif.ts:81 (uri),
// core/report.ts:45 and :130 (report), core/gate-text.ts:183 and :195 (hook text); the agent-setup lines already clean theirs
// (modules/agent-inventory/setup.ts `clean`). `it.fails` turns red the day the leak is fixed: then change it to `it`.
describe('payloads in FILE NAMES (the path is printed beside a finding)', () => {
  it('no seeded secret in any channel', () => {
    expect(formatLeaks(only(leaksOf(names), 'secret'))).toBe('')
  })

  it.fails('no forged agent line in any channel (KNOWN LEAK: file names are printed raw)', () => {
    expect(formatLeaks(only(leaksOf(names), 'forged-line'))).toBe('')
  })

  it.fails('no raw hidden character in any channel (KNOWN LEAK: file names are printed raw)', () => {
    expect(formatLeaks(only(leaksOf(names), 'hidden-char'))).toBe('')
  })
})
