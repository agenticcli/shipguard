/**
 * `shipguard agents`: used vs granted access, end to end. A planted bad setup grants things its session history never used
 * (rows open), a planted good one uses everything it grants (rows clear). The history files carry made-up message text: none of
 * it may reach the screen, the JSON, the findings file or any request. Every name, row id and text here is made up.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { ensureBuilt, makeSandbox, removeSandboxes, runAgents, saveConsent, startCapture, type Sandbox } from './helpers/agents-harness.js'
import { runInProcess, servedRows } from './helpers/agents-inproc.js'
import type { RowsDeps } from '../../src/commands/agents-rows.js'
import { recordConsent } from '../../src/modules/consent.js'
import { findLeaks, historyCarriers, secretSeeds } from '../privacy/seeds.js'

vi.mock('../../src/core/auth.js', async (orig) => ({ ...(await orig<object>()), getAuthToken: () => Promise.resolve('test-credential') }))
vi.setConfig({ testTimeout: 30_000 })

beforeAll(() => ensureBuilt(), 120_000)
afterAll(() => removeSandboxes())

const J = JSON.stringify
const CANARY = 'zz-canary-transcript-words-7c2e'
const KEYS = ['history.allow-rule-never-used', 'history.server-never-called', 'history.skill-never-used']
const idOf = (key: string): string => `zz-${key.replace(/\./g, '-')}`
const rows = KEYS.map((key) => ({
  id: idOf(key), agent: 'claude-code', modes: ['any'], versionScope: { from: null, before: null },
  match: { kind: 'fact', key, equals: 'true' }, status: 'open', severity: 'medium', fix: `Made-up fix for ${key}.`,
}))

function put(sb: Sandbox, rel: string, text: string): void {
  const abs = rel.startsWith('project:') ? `${sb.project}/${rel.slice(8)}` : `${sb.home}/${rel}`
  mkdirSync(dirname(abs), { recursive: true })
  writeFileSync(abs, text)
}
const call = (name: string, input: Record<string, unknown> = {}): string =>
  J({ type: 'assistant', message: { content: [{ type: 'text', text: CANARY }, { type: 'tool_use', name, input }] }, timestamp: '2026-12-10T10:00:00.000Z' })

/** The grants: two allow rules, one tool server, one skill. */
function plantGrants(sb: Sandbox): void {
  put(sb, '.claude/settings.json', J({ permissions: { allow: ['Read', 'Bash(zzprog *)'] } }))
  put(sb, 'project:.mcp.json', J({ mcpServers: { zzsrv: { command: 'node', args: ['zz.js'] } } }))
  put(sb, '.claude/skills/zz-loose/SKILL.md', '---\nname: zz-loose\ndescription: made up\n---\nMade-up body.\n')
}
/** History that used none of it. */
function plantBadHistory(sb: Sandbox, sessions = 5): void {
  for (let n = 1; n <= sessions; n++) put(sb, `.claude/projects/zz-app/s${n}.jsonl`, [call('WebSearch', { query: CANARY }), call('Bash', { command: `echo ${CANARY}` })].join('\n') + '\n')
}
/** History that used all of it. */
function plantGoodHistory(sb: Sandbox): void {
  for (let n = 2; n <= 5; n++) put(sb, `.claude/projects/zz-app/s${n}.jsonl`, call('WebSearch') + '\n')
  put(sb, '.claude/projects/zz-app/s1.jsonl', [
    call('Read', { file_path: `/zz/${CANARY}` }), call('Bash', { command: `zzprog --flag ${CANARY} && python3 zz.py` }),
    call('mcp__zzsrv__go', { q: CANARY }), call('Skill', { skill: 'zz-loose', args: CANARY }),
  ].join('\n') + '\n')
}

interface Paid { open: Array<{ id: string }>; clear: Array<{ id: string }> }
interface UvG { read: boolean; reason?: string; sessions?: number; complete?: boolean; allowRules?: { neverUsed: string[] }; servers?: { neverUsed: string[] }; skills?: { neverUsed: string[] } }
/** A Pro run by default (the served rows load); `pro: false` is a Free run (signed out, no rows). */
const served = (pro: boolean): RowsDeps => (pro ? servedRows(rows).deps : { signedIn: () => false })
async function run(sb: Sandbox, historyConsent: boolean, pro = true): Promise<{ paid: Paid; uvg: UvG; text: string; raw: unknown }> {
  const out = await runInProcess(sb, { json: true, rows: served(pro), historyConsent: async () => historyConsent })
  const json = out.json as { paidRows: Paid; usedVsGranted: UvG }
  const screen = await runInProcess(sb, { rows: served(pro), historyConsent: async () => historyConsent })
  return { paid: json.paidRows, uvg: json.usedVsGranted, text: screen.lines.join(' ').replace(/\s+/g, ' '), raw: out.json }
}

describe('used vs granted', () => {
  it('planted bad: every row is open, the names are in the JSON, each fix prints', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    plantGrants(sb)
    plantBadHistory(sb)
    const r = await run(sb, true)
    expect(r.paid.open.map((x) => x.id).sort()).toEqual(KEYS.map(idOf).sort())
    expect(r.paid.clear).toEqual([])
    expect(r.uvg.read).toBe(true)
    expect(r.uvg.sessions).toBe(5)
    expect(r.uvg.allowRules?.neverUsed.sort()).toEqual(['Bash(python3)', 'Bash(zzprog)', 'Read'])
    expect(r.uvg.servers?.neverUsed).toEqual(['zzsrv'])
    expect(r.uvg.skills?.neverUsed).toEqual(['zz-loose'])
    // The fix text is in --json only.
    for (const k of KEYS) expect(JSON.stringify(r.paid.open)).toContain(`Made-up fix for ${k}.`)
    expect(r.text).toContain('Session history: 5 sessions read')
    expect(r.text).not.toContain(CANARY)
  })

  it('the findings file holds the used-versus-granted counts only: no rule, server or skill name', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    plantGrants(sb)
    plantBadHistory(sb)
    const r = await run(sb, true)
    // The JSON on the screen path still names them (shown, not stored).
    expect(r.uvg.servers?.neverUsed).toEqual(['zzsrv'])
    const file = readFileSync(join(sb.project, '.shipguard', 'agents-report.json'), 'utf8')
    for (const n of ['zzprog', 'zzsrv', 'zz-loose', 'python3']) expect(file).not.toContain(n)
    const disk = (JSON.parse(file) as { usedVsGranted: { read: boolean; sessions: number; allowRules: unknown; servers: unknown; skills: unknown } }).usedVsGranted
    expect(disk.read).toBe(true)
    expect(disk.sessions).toBe(5)
    expect(disk.allowRules).toEqual({ granted: 3, neverUsed: 3, judged: true })
    expect(disk.servers).toEqual({ granted: 1, neverUsed: 1, judged: true })
    expect(disk.skills).toEqual({ granted: 1, neverUsed: 1, judged: true })
  })

  it('1, 4 and 5 sessions: the never-used rows are not checked below 5, open at 5', async () => {
    for (const [n, expectOpen] of [[1, false], [4, false], [5, true]] as const) {
      const sb = makeSandbox('demo')
      await saveConsent(sb)
      plantGrants(sb)
      plantBadHistory(sb, n)
      const r = await run(sb, true)
      expect(r.uvg.sessions).toBe(n)
      const mine = (l: Array<{ id: string }>): string[] => l.filter((x) => x.id.startsWith('zz-history-')).map((x) => x.id).sort()
      expect(mine(r.paid.open)).toEqual(expectOpen ? KEYS.map(idOf).sort() : [])
      expect(mine(r.paid.clear)).toEqual([])
      if (!expectOpen) expect(r.text).toContain('Fewer than 5 sessions read: granted but never used is not checked.')
    }
  })

  it('planted good: every row is clear, nothing is called never used', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    plantGrants(sb)
    plantGoodHistory(sb)
    const r = await run(sb, true)
    expect(r.paid.open).toEqual([])
    expect(r.paid.clear.map((x) => x.id).sort()).toEqual(KEYS.map(idOf).sort())
    expect(r.uvg.allowRules?.neverUsed).toEqual([])
    expect(r.uvg.servers?.neverUsed).toEqual([])
    expect(r.uvg.skills?.neverUsed).toEqual([])
    expect(r.text).not.toContain(CANARY)
  })

  it('without the separate history yes: not read, no row open or clear, said in the JSON', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    plantGrants(sb)
    plantBadHistory(sb)
    const r = await run(sb, false)
    expect(r.uvg).toEqual({ read: false, reason: 'not-allowed' })
    expect(r.paid.open.filter((x) => x.id.startsWith('zz-history-'))).toEqual([])
    expect(r.paid.clear.filter((x) => x.id.startsWith('zz-history-'))).toEqual([])
    expect(r.text).not.toContain('Session history:')
  })

  it('without the home-folder yes the history is not read either', async () => {
    const sb = makeSandbox('demo')
    plantGrants(sb)
    plantBadHistory(sb)
    const json = (await runInProcess(sb, { json: true, consent: async () => false, historyConsent: async () => true })).json as { usedVsGranted: UvG }
    expect(json.usedVsGranted).toEqual({ read: false, reason: 'home-folder-not-read' })
  })

  it('a history file that cannot be read: exit 0, said once, nothing is called never used', async () => {
    if (process.getuid?.() === 0) return
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    plantGrants(sb)
    plantBadHistory(sb)
    put(sb, '.claude/projects/zz-app/s2.jsonl', call('Read'))
    chmodSync(join(sb.home, '.claude/projects/zz-app/s2.jsonl'), 0o000)
    const r = await run(sb, true)
    expect(r.uvg.complete).toBe(false)
    expect(r.text).toContain('could not be read, so nothing is called never used')
    expect(r.paid.open.filter((x) => x.id.startsWith('zz-history-'))).toEqual([])
    expect(r.paid.clear.filter((x) => x.id.startsWith('zz-history-'))).toEqual([])
  })

  it('a history file of garbage lines: counted as no use, exit 0', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    plantGrants(sb)
    put(sb, '.claude/projects/zz-app/s1.jsonl', `{"tool_use" ${CANARY}\n\u0000\u0001 not json ${CANARY}\n`)
    const r = await run(sb, true)
    expect(r.uvg.read).toBe(true)
    expect(r.text).not.toContain(CANARY)
  })
})

describe('used vs granted, Free run: counts only, no names', () => {
  const NAMES = ['zzprog', 'zzsrv', 'zz-loose', 'python3']

  it('planted bad: no tool, server or skill name in the JSON or on the screen; counts and the way to the details are there', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    plantGrants(sb)
    plantBadHistory(sb)
    const r = await run(sb, true, false)
    const uvg = r.uvg as unknown as { read: boolean; sessions: number; neverUsed: unknown; details: unknown }
    expect(uvg.read).toBe(true)
    expect(uvg.sessions).toBe(5)
    expect(uvg.neverUsed).toEqual({ allowRules: 3, servers: 1, skills: 1 })
    expect(uvg.details).toEqual({ included: false, how: 'shipguard upgrade' })
    const asJson = J(r.raw)
    for (const n of NAMES) { expect(asJson).not.toContain(n); expect(r.text).not.toContain(n) }
    expect(J(r.uvg)).not.toMatch(/Bash\(|"Read"/)
    expect(r.text).toContain('Session history: 5 sessions read')
    expect(r.text).toContain('Granted but never used: 3 allow rules, 1 tool servers, 1 skills.')
    expect(r.text).toContain('Pro shows the details')
    expect(r.text).not.toContain('names in --json')
  })

  it('the findings file holds no name either', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    plantGrants(sb)
    plantBadHistory(sb)
    await run(sb, true, false)
    const file = readFileSync(join(sb.project, '.shipguard', 'agents-report.json'), 'utf8')
    for (const n of NAMES) expect(file).not.toContain(n)
  })

  it('planted good: nothing never used, no names, no upsell line', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    plantGrants(sb)
    plantGoodHistory(sb)
    const r = await run(sb, true, false)
    expect((r.uvg as unknown as { neverUsed: unknown }).neverUsed).toEqual({ allowRules: 0, servers: 0, skills: 0 })
    expect(r.text).toContain('Granted but never used: 0 allow rules, 0 tool servers, 0 skills.')
    expect(r.text).not.toContain('Pro shows the details')
  })

  it('too few sessions: the not-checked line, no counts of never used', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    plantGrants(sb)
    plantBadHistory(sb, 2)
    const r = await run(sb, true, false)
    expect((r.uvg as unknown as { neverUsed: unknown }).neverUsed).toEqual({ allowRules: 0, servers: 0, skills: 0 })
    expect(r.text).toContain('Fewer than 5 sessions read')
    for (const n of NAMES) expect(J(r.raw)).not.toContain(n)
  })

  it('Pro is unchanged: names in the JSON, counts and "names in --json" on the screen', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    plantGrants(sb)
    plantBadHistory(sb)
    const r = await run(sb, true, true)
    expect(r.uvg.servers?.neverUsed).toEqual(['zzsrv'])
    expect(r.text).toContain('(names in --json)')
    expect(r.text).not.toContain('Pro shows the details')
  })
})

describe('no transcript text leaves the history files', () => {
  it('seeded secrets in every field of a history line never reach the screen, the JSON or the findings file', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    plantGrants(sb)
    put(sb, '.claude/projects/zz-app/s1.jsonl', historyCarriers().join('\n') + '\n')
    const r = await run(sb, true)
    expect(r.uvg.read).toBe(true)
    const out = r.text + J(r.uvg) + J(r.paid)
    expect(findLeaks('history', out, { secrets: secretSeeds() })).toEqual([])
  })

  it('seeded secrets typed as the first word of an allow rule never reach the screen, the JSON or the findings file', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    // A rule label is `Bash(<first word>)`: a word that has the shape of a key is dropped, never shown.
    const seeds = secretSeeds().filter((s) => /^[A-Za-z0-9_.-]+$/.test(s.value))
    expect(seeds.length).toBeGreaterThan(3)
    put(sb, '.claude/settings.json', J({ permissions: { allow: ['Read', 'Bash(zzprog *)', ...seeds.map((s) => `Bash(${s.value} --flag)`), ...seeds.map((s) => `Bash(${s.value}:*)`)] } }))
    plantBadHistory(sb)
    const r = await run(sb, true)
    expect(r.uvg.read).toBe(true)
    // The plain rules are still judged; the key-shaped ones are not listed.
    expect(r.uvg.allowRules?.neverUsed.sort()).toEqual(['Bash(python3)', 'Bash(zzprog)', 'Read'])
    const file = readFileSync(join(sb.project, '.shipguard', 'agents-report.json'), 'utf8')
    const out = r.text + J(r.uvg) + J(r.paid) + file
    expect(findLeaks('allow-rule', out, { secrets: seeds })).toEqual([])
  })

  it('the built command: not on screen, not in the JSON, not in the findings file, not in any request', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    const stored = await recordConsent('session-history-read', { dir: sb.configDir, isTerminal: () => true, ask: async () => true })
    expect(stored.ok).toBe(true)
    plantGrants(sb)
    plantGoodHistory(sb)
    plantBadHistory(sb)
    put(sb, '.claude/projects/zz-app/s1/subagents/agent-a.jsonl', call('Task', { prompt: CANARY }))
    const cap = await startCapture()
    try {
      const env = { SHIPGUARD_TELEMETRY: '1', DO_NOT_TRACK: null, SHIPGUARD_TELEMETRY_URL: cap.url }
      const asJson = await runAgents(sb, ['--json'], { env })
      const plain = await runAgents(sb, [], { env })
      expect(asJson.code).toBe(0)
      expect(plain.code).toBe(0)
      // The history WAS read (the test is not empty): the JSON says so.
      expect((JSON.parse(asJson.stdout) as { usedVsGranted: UvG }).usedVsGranted.read).toBe(true)
      expect(asJson.stdout + asJson.stderr + plain.stdout + plain.stderr).not.toContain(CANARY)
      const findings = join(sb.project, '.shipguard', 'agents-report.json')
      expect(existsSync(findings)).toBe(true)
      expect(readFileSync(findings, 'utf8')).not.toContain(CANARY)
      expect(cap.posts.map((p) => p.body).join('')).not.toContain(CANARY)
    } finally {
      await cap.close()
    }
  })
})
