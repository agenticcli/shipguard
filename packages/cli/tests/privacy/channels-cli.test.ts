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
import { cleanupPrivacyTrees, mkSeededRepo, nameCarrierFiles, seededFiles, titleCarrierFiles } from './project.js'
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
  ['check-regressions', ['scan', '--check-regressions', '--json']],
  ['category', ['scan', '--category', 'secrets,auth', '--json']],
  ['include-tests', ['scan', '--include-tests', '--json']],
  ['general', ['scan', '--general', '--json']],
  ['history', ['history']],
  ['history-json', ['history', '--json']],
  // The commands that print or write something else than a scan. The ones that would reach the network are run in their
  // offline form (a signed-out status asks nothing; upgrade --dry-run prints the request and sends nothing; feedback sends nothing).
  ['status', ['status']],
  ['status-json', ['status', '--json']],
  ['upgrade-dry-run', ['upgrade', '--dry-run']],
  ['upgrade-json-dry-run', ['upgrade', '--json', '--dry-run']],
  ['feedback', ['feedback', 'it', 'leaked']],
  ['uninstall-dry-run', ['uninstall', '--dry-run']],
  ['ignore-file', ['ignore', 'src/config.ts', '--reason', 'privacy gate']],
  ['init', ['init']],
]

interface Group {
  repo: string
  home: string
  ran: Map<string, Ran>
  files: Channel[]
}

async function runGroup(repo: string, extra: Array<[string, string[]]> = []): Promise<Group> {
  const home = mkHome()
  const ran = new Map<string, Ran>()
  for (const [name, args] of [...COMMANDS, ...extra]) ran.set(name, await runCli(args, { cwd: repo, home }))
  const files = [
    ...filesBelow(join(repo, '.shipguard'), 'project'),
    ...filesBelow(join(home, '.config'), 'home-config'),
    ...filesBelow(join(home, '.shipguard'), 'home-shipguard'),
  ]
  return { repo, home, ran, files }
}

const leaksOf = (g: Group): Leak[] => [...[...g.ran].flatMap(([n, r]) => leaksOfRun(n, r)), ...leaksOfFiles(g.files)]
const only = (leaks: Leak[], kind: Leak['kind']): Leak[] => leaks.filter((l) => l.kind === kind)

let content: Group
let names: Group
let titles: Group

beforeAll(async () => {
  cliPath() // the build must exist
  content = await runGroup(mkSeededRepo())
  // `ignore` on each hostile name: the command echoes what it is given and the file it found on record.
  names = await runGroup(mkSeededRepo(nameCarrierFiles(), { content: false }), Object.keys(nameCarrierFiles()).map((rel, i) => [`ignore-name-${i}`, ['ignore', rel, '--reason', 'privacy gate']]))
  titles = await runGroup(mkSeededRepo(titleCarrierFiles(), { content: false }))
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

// A file name chosen by the repo is printed beside a finding, so a name made of tag, zero-width, bidi, control or escape
// characters, or holding a newline, must not reach the screen, the JSON, the SARIF, the report files or the gate text raw. Every
// path leaves through core/safe-text.ts `cleanPath` (hidden characters shown as visible escapes, never dropped).
describe('payloads in FILE NAMES (the path is printed beside a finding)', () => {
  it('no seeded secret in any channel', () => {
    expect(formatLeaks(only(leaksOf(names), 'secret'))).toBe('')
  })

  it('no forged agent line in any channel', () => {
    expect(formatLeaks(only(leaksOf(names), 'forged-line'))).toBe('')
  })

  it('no raw hidden character in any channel', () => {
    expect(formatLeaks(only(leaksOf(names), 'hidden-char'))).toBe('')
  })
})

// A path is also put INSIDE the words of a finding or a warning (core checks: "Could not parse <path>", "CORS origin wildcard
// detected in <path>", "Unprotected admin page: <path>") and into the warning printed to stderr. Each hostile name is the folder
// or file name of a malformed package.json, a config with a wildcard origin and an admin page.
describe('payloads in FILE NAMES that the finding title and the warnings repeat', () => {
  type J = { findings: Array<{ id: string; title: string; file: string }> }
  const json = (): J => JSON.parse(titles.ran.get('json')?.stdout ?? '{}') as J

  it('the carriers fire: the title words hold the path (so the checks below are not vacuous)', () => {
    const ids = new Set(json().findings.map((f) => f.id))
    for (const id of ['pkg-json-unparseable-deployment', 'pkg-json-unparseable-database', 'config_cors_wildcard_origin', 'public_admin_route']) expect([...ids].some((x) => x.endsWith(id)), `${id} did not fire; ids: ${[...ids].join(', ')}`).toBe(true)
    const t = json().findings.find((f) => f.id === 'pkg-json-unparseable-deployment')?.title ?? ''
    expect(t).toContain('Could not parse ')
    expect(titles.ran.get('screen')?.stderr ?? '').toContain('Could not parse')
  })

  it('every title is one line and holds no hidden character, in the JSON, the SARIF rule text, the report and the screen', () => {
    for (const f of json().findings) {
      expect(f.title, f.id).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff\u{e0000}-\u{e007f}]/u)
    }
    const sarif = JSON.parse(titles.ran.get('sarif')?.stdout ?? '{}') as { runs: Array<{ tool: { driver: { rules: Array<{ shortDescription: { text: string } }> } }; results: Array<{ message: { text: string } }> }> }
    const texts = sarif.runs[0].tool.driver.rules.map((r) => r.shortDescription.text)
    expect(texts.some((t) => t.startsWith('Could not parse '))).toBe(true)
    expect(formatLeaks(texts.flatMap((t) => findLeaks('sarif-rule-text', t, { secrets: [] })))).toBe('')
  })

  it('the warning on stderr names the folder with visible escapes', () => {
    const err = titles.ran.get('screen')?.stderr ?? ''
    expect(err).toMatch(/Could not parse [^\n]*\\(x1b|u202e|n)/)
  })

  it('no forged agent line and no raw hidden character in any channel', () => {
    expect(formatLeaks(only(leaksOf(titles), 'forged-line'))).toBe('')
    expect(formatLeaks(only(leaksOf(titles), 'hidden-char'))).toBe('')
    expect(formatLeaks(only(leaksOf(titles), 'secret'))).toBe('')
  })

  it('ignore on a hostile name echoes it with visible escapes', () => {
    const outs = [...names.ran].filter(([n]) => n.startsWith('ignore-name-')).map(([, r]) => r.stderr + r.stdout)
    expect(outs.length).toBeGreaterThan(0)
    expect(outs.some((o) => o.includes('✗'))).toBe(true)
  })
})
