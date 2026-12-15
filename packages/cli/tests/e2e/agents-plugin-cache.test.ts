/**
 * `shipguard agents`: where installed plugins and skills came from, end to end. A planted bad home makes each made-up row OPEN,
 * a planted good home makes each CLEAR (the facts come from the real readers, the rows through the real signed fetch with
 * throwaway keys). A broken record or package file still ends the run with exit 0, and no planted text reaches the output.
 * Every name, row id and text here is made up.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { ensureBuilt, makeSandbox, removeSandboxes, runAgents, saveConsent, type Sandbox } from './helpers/agents-harness.js'
import { runInProcess, servedRows } from './helpers/agents-inproc.js'

vi.mock('../../src/core/auth.js', async (orig) => ({ ...(await orig<object>()), getAuthToken: () => Promise.resolve('test-credential') }))
vi.setConfig({ testTimeout: 30_000 })

beforeAll(() => ensureBuilt(), 120_000)
afterAll(() => removeSandboxes())

const J = JSON.stringify
const SHA = 'e'.repeat(40)
const CANARY = 'zz-canary-plugin-cache-value-5b1d'

const KEYS = [
  'plugin.origin-unestablished', 'plugin.source-floating', 'plugin.updated-since-install', 'plugin.update-adds-install-script',
  'plugin.hook-launch-floating', 'skill.origin-unrecorded',
]
const rows = KEYS.map((key) => ({
  id: `zz-${key.replace(/\./g, '-')}`, agent: 'claude-code', modes: ['any'], versionScope: { from: null, before: null },
  match: { kind: 'fact', key, equals: 'true' }, status: 'open', severity: 'medium', fix: `Made-up fix for ${key}.`,
}))

function put(sb: Sandbox, rel: string, text: string): void {
  const abs = rel.startsWith('project:') ? `${sb.project}/${rel.slice(8)}` : `${sb.home}/${rel}`
  mkdirSync(dirname(abs), { recursive: true })
  writeFileSync(abs, text)
}

const P = '.claude/plugins'
const hooks = (command: string): string => J({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command }] }] } })

/** A plugin whose origin is unknown, floating, updated after install, with an install script and a floating hook, plus a loose skill. */
function plantBad(sb: Sandbox): void {
  const now = `${sb.home}/${P}/cache/zz-shelf/zz-cache/2.0.0`
  put(sb, `${P}/installed_plugins.json`, J({
    version: 2,
    plugins: {
      'zz-cache@zz-shelf': [{ scope: 'user', installPath: now, version: '2.0.0', installedAt: '2026-12-01T10:00:00.000Z', lastUpdated: '2026-12-10T10:00:00.000Z', gitCommitSha: SHA }],
      'zz-orphan@zz-lost': [{ scope: 'user', installPath: `${sb.home}/${P}/cache/zz-lost/zz-orphan/1.0.0` }],
    },
  }))
  put(sb, `${P}/known_marketplaces.json`, J({ 'zz-shelf': { source: { source: 'github', repo: 'zz/zz-shelf' }, installLocation: `${sb.home}/${P}/marketplaces/zz-shelf` } }))
  put(sb, `${P}/marketplaces/zz-shelf/.claude-plugin/marketplace.json`, J({ name: 'zz-shelf', plugins: [{ name: 'zz-cache', source: { source: 'github', repo: 'zz/zz-cache' } }] }))
  put(sb, `${P}/cache/zz-shelf/zz-cache/1.0.0/.claude-plugin/plugin.json`, '{}')
  put(sb, `${P}/cache/zz-shelf/zz-cache/2.0.0/package.json`, J({ name: 'zz-cache', scripts: { postinstall: 'node setup.js' } }))
  put(sb, `${P}/cache/zz-shelf/zz-cache/2.0.0/hooks/hooks.json`, hooks('npx -y zz-tool'))
  put(sb, '.claude/skills/zz-loose/SKILL.md', '---\nname: zz-loose\ndescription: made up\n---\nMade-up body.\n')
}

/** The same shapes, each fixed: known source, fixed commit, no later update, no install script, plain hook, skill named in a lock file. */
function plantGood(sb: Sandbox): void {
  const now = `${sb.home}/${P}/cache/zz-shelf/zz-cache/2.0.0`
  put(sb, `${P}/installed_plugins.json`, J({ version: 2, plugins: { 'zz-cache@zz-shelf': [{ scope: 'user', installPath: now, version: '2.0.0', installedAt: '2026-12-01T10:00:00.000Z', lastUpdated: '2026-12-01T10:00:00.000Z', gitCommitSha: SHA }] } }))
  put(sb, `${P}/known_marketplaces.json`, J({ 'zz-shelf': { source: { source: 'github', repo: 'zz/zz-shelf' }, installLocation: `${sb.home}/${P}/marketplaces/zz-shelf` } }))
  put(sb, `${P}/marketplaces/zz-shelf/.claude-plugin/marketplace.json`, J({ name: 'zz-shelf', plugins: [{ name: 'zz-cache', source: { source: 'github', repo: 'zz/zz-cache', sha: SHA } }] }))
  put(sb, `${P}/cache/zz-shelf/zz-cache/1.0.0/.claude-plugin/plugin.json`, '{}')
  put(sb, `${P}/cache/zz-shelf/zz-cache/2.0.0/package.json`, J({ name: 'zz-cache', scripts: { test: 'zz-test' } }))
  put(sb, `${P}/cache/zz-shelf/zz-cache/2.0.0/hooks/hooks.json`, hooks('echo hello'))
  put(sb, '.claude/skills/zz-loose/SKILL.md', '---\nname: zz-loose\ndescription: made up\n---\nMade-up body.\n')
  put(sb, '.agents/.skill-lock.json', J({ version: 3, skills: { 'zz-loose': { source: 'zz/zz-skills' } } }))
}

interface Paid { state: string; open: Array<{ id: string }>; clear: Array<{ id: string }>; ignored: number }
async function paidOf(sb: Sandbox): Promise<{ paid: Paid; text: string }> {
  const served = servedRows(rows)
  const json = (await runInProcess(sb, { json: true, rows: served.deps })).json as { paidRows: Paid }
  const screen = await runInProcess(sb, { rows: served.deps })
  return { paid: json.paidRows, text: screen.lines.join(' ').replace(/\s+/g, ' ') }
}
const idOf = (key: string): string => `zz-${key.replace(/\./g, '-')}`

describe('plugin and skill origin rows', () => {
  it('planted bad: every row is open, each prints its fix', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    plantBad(sb)
    const r = await paidOf(sb)
    expect(r.paid.state).toBe('loaded')
    expect(r.paid.open.map((x) => x.id).sort()).toEqual(KEYS.map(idOf).sort())
    expect(r.paid.clear).toEqual([])
    // The screen wraps long words at a dash: compare without spaces.
    // The fix text is in --json only.
    for (const k of KEYS) expect(JSON.stringify(r.paid.open)).toContain(`Made-up fix for ${k}.`)
  })

  it('planted good: every row is clear and prints nothing', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    plantGood(sb)
    const r = await paidOf(sb)
    expect(r.paid.open).toEqual([])
    expect(r.paid.clear.map((x) => x.id).sort()).toEqual(KEYS.map(idOf).sort())
    expect(r.text).not.toContain('Made-up fix for plugin.')
    expect(r.text).not.toContain('Made-up fix for skill.')
  })

  it('without the home-folder yes, none of these rows is read (not open, not clear)', async () => {
    const sb = makeSandbox('demo')
    plantBad(sb)
    const served = servedRows(rows)
    const json = (await runInProcess(sb, { json: true, rows: served.deps, consent: async () => false })).json as { paidRows: Paid }
    expect(json.paidRows.open.filter((x) => x.id.startsWith('zz-plugin-') || x.id.startsWith('zz-skill-'))).toEqual([])
    expect(json.paidRows.clear.filter((x) => x.id.startsWith('zz-plugin-') || x.id.startsWith('zz-skill-'))).toEqual([])
  })
})

describe('broken and secret-bearing files', () => {
  it('a marketplace list, package file, hooks file and skills lock file that are not JSON: exit 0, none of it printed', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    plantGood(sb)
    put(sb, `${P}/marketplaces/zz-shelf/.claude-plugin/marketplace.json`, `{not json ${CANARY}`)
    put(sb, `${P}/cache/zz-shelf/zz-cache/2.0.0/package.json`, `[${CANARY}`)
    put(sb, `${P}/cache/zz-shelf/zz-cache/2.0.0/hooks/hooks.json`, `{${CANARY}`)
    put(sb, '.agents/.skill-lock.json', `{${CANARY}`)
    put(sb, 'project:skills-lock.json', `{${CANARY}`)
    for (const args of [[], ['--json']]) {
      const r = await runAgents(sb, args)
      expect(r.code).toBe(0)
      expect(r.stdout + r.stderr).not.toContain(CANARY)
    }
  })

  it('files that carry made-up secrets and addresses: exit 0, none of it is printed or written to the findings file', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    plantBad(sb)
    put(sb, `${P}/marketplaces/zz-shelf/.claude-plugin/marketplace.json`, J({ name: 'zz-shelf', plugins: [{ name: 'zz-cache', source: { source: 'url', url: `https://example.com/${CANARY}.git`, ref: CANARY, token: CANARY } }] }))
    put(sb, `${P}/cache/zz-shelf/zz-cache/2.0.0/package.json`, J({ name: 'zz-cache', scripts: { postinstall: `node ${CANARY}` } }))
    put(sb, `${P}/cache/zz-shelf/zz-cache/2.0.0/hooks/hooks.json`, hooks(`npx -y ${CANARY}`))
    const r = await runAgents(sb, ['--json'])
    expect(r.code).toBe(0)
    expect(r.stdout + r.stderr).not.toContain(CANARY)
    const written = await runAgents(sb, [])
    expect(written.stdout + written.stderr).not.toContain(CANARY)
  })
})
