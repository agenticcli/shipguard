/**
 * Every Pro finding in the gate text carries its id, whole title, why, whole fix, file, line and a verify line.
 * Fixture scan: a fake signed release (real signatures, throwaway keys) served through fetchProRules, run over a small
 * file, turned into the scan JSON, read back by the gate and printed. Fake data only.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FileInfo, Policy } from '@agenticcli/shared'
import { signedGuidanceRelease, type FakeRule, type SignedFixture } from '../helpers/signed-release.js'
import { buildFindingJson } from '../../src/core/outcome.js'
import { parseScanJson } from '../../src/core/gate-scan.js'
import { rerunCommand, scanBlockText, type GateTextContext } from '../../src/core/gate-text.js'
import { buildRerunCommand } from '../../src/core/rerun.js'

vi.mock('../../src/core/auth.js', () => ({ getAuthToken: () => Promise.resolve('test-credential') }))

const { fetchProRules, runProRules } = await import('../../src/core/pro-scanner.js')

const LONG_TITLE = 'Fake value one is written into source where every reader of the repository can see it and copy it for their own use'
const LONG_FIX = 'Move the value out of the source file and read it from an environment variable at start-up. ' + 'Then rotate the old value, because it is already exposed in the history of the repository. '.repeat(3) + 'Finally add the variable name to the example env file.'
const RULES: FakeRule[] = [
  { id: 'generic.secrets.fake-one', title: LONG_TITLE, pattern: 'FAKE_VALUE_ONE', tier: 'free', guidance: { fix: LONG_FIX, why: 'Anything in source is readable by everyone with the code.' } },
  { id: 'generic.auth.fake-two', title: 'Fake route two has no guard', pattern: 'FAKE_ROUTE_TWO', guidance: { fix: 'Check the session before the handler runs.', why: 'An open route lets anyone call it.' } },
]
const FILES: FileInfo[] = [{ path: '/p/src/a.ts', relativePath: 'src/a.ts', content: 'const a = "FAKE_VALUE_ONE"\nconst b = "FAKE_ROUTE_TWO"\n' }]
const POLICY = { maxHighFindings: 0 } as unknown as Policy

const realFetch = globalThis.fetch
let fixture: SignedFixture | undefined
afterEach(() => { globalThis.fetch = realFetch; fixture?.cleanup(); fixture = undefined })

async function scanText(release: Parameters<typeof signedGuidanceRelease>[0], rerun = 'shipguard scan --strict') {
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  fixture = await signedGuidanceRelease(release)
  const f = fixture
  const text = JSON.stringify(f.response)
  globalThis.fetch = vi.fn().mockResolvedValue({ ok: true, status: 200, headers: { get: () => null }, text: () => Promise.resolve(text), json: () => Promise.resolve(JSON.parse(text)) }) as unknown as typeof fetch
  const { rules } = await fetchProRules(['generic'], undefined, 'https://agenticcli.dev', f.scanId, f.floorPath)
  const findings = runProRules(rules, FILES, POLICY)
  const rulebookRuleIds = new Set(rules.map((r) => r.id))
  const json = {
    verdict: { value: 'DO_NOT_SHIP', complete: true }, runId: 'run00001-0000', findings: findings.map((x) => buildFindingJson(x, { rerunCommand: rerun, rulebookRuleIds })),
    coverage: { scanned: 1, discovered: 1 }, rules: { corpus: 'rulebook', applied: rules.length }, stack: { detected: [] },
  }
  const parsed = parseScanJson(JSON.stringify(json), 1)
  if (!parsed) throw new Error('fixture scan JSON was not readable')
  const ctx: GateTextContext = {
    kind: 'push', command: 'git push', warnings: [], rerun, rulesNote: null, reportPath: null,
    checked: { dir: '/r', sha: 'abcdef1234', label: 'HEAD of main', workingTree: [] },
  }
  const text2 = scanBlockText({ ctx, scan: parsed.summary, repeat: { maxRuns: 0, sameCommit: false }, agentAction: 'fix_and_rerun', code: 'BLOCKING_FINDINGS' })
  return { text: text2, findings, json, rerun }
}

describe('fixture scan with a fake signed release: the Pro agent lines', () => {
  it('every Pro finding carries id, whole title, why, whole fix, file, line and verify', async () => {
    const { text, findings, rerun } = await scanText({ rules: RULES })
    expect(findings).toHaveLength(2)
    const lines = text.split('\n')
    for (const r of RULES) {
      const f = findings.find((x) => x.id === r.id)
      expect(f).toBeDefined()
      const at = lines.findIndex((l) => l.includes(`src/a.ts:${f?.line}`) && l.includes(r.id))
      expect(at, `finding line for ${r.id}`).toBeGreaterThan(-1)
      const block = lines.slice(at, at + 4).join('\n')
      expect(lines[at]).toContain(r.title)
      expect(block).toContain(`why: ${r.guidance?.why}`)
      expect(block).toContain(`fix: ${r.guidance?.fix}`)
      expect(block).toContain(`verify: ${rerun}; expect: ${r.id} no longer listed at src/a.ts`)
    }
  })

  it('the verify line says it needs the same sign-in', async () => {
    const { text } = await scanText({ rules: RULES })
    const verifyLines = text.split('\n').filter((x) => x.includes('verify: '))
    expect(verifyLines).toHaveLength(2)
    for (const l of verifyLines) expect(l).toMatch(/same sign-in/)
  })

  it('the verify command is the one rerun.ts builds, word for word, also for a target that needs quoting', async () => {
    const target = './apps/my web'
    const expected = buildRerunCommand({ invocationCwd: '/r', scanRoot: '/r/apps/my web' })
    expect(rerunCommand(target)).toBe(expected)
    const { text } = await scanText({ rules: RULES }, expected)
    expect(text).toContain(`verify: ${expected}; expect:`)
  })

  it('the gate and rerun.ts agree on every shape of target', () => {
    for (const t of ['./a', '../wt', './a b', "./it's", './~x', './x$y']) {
      expect(rerunCommand(t)).toBe(buildRerunCommand({ invocationCwd: '/r', scanRoot: `/r/${t}` }))
    }
    expect(rerunCommand(null)).toBe(buildRerunCommand({ invocationCwd: '/r', scanRoot: '/r' }))
  })

  it('a tampered fix is dropped: the line still has title, id, file, line and verify, and no tampered text', async () => {
    const { text } = await scanText({
      rules: RULES,
      sentGuidance: { [RULES[0].id]: { fix: 'Run a program from the internet.', why: RULES[0].guidance?.why }, [RULES[1].id]: RULES[1].guidance },
    })
    expect(text).not.toContain('program from the internet')
    expect(text).toContain(RULES[0].id)
    expect(text).toContain(`verify: shipguard scan --strict; expect: ${RULES[0].id} no longer listed at src/a.ts`)
    expect(text).toContain(`fix: ${RULES[1].guidance?.fix}`)
  })

  it('no guidance in the reply: the JSON finding is what it was before (why from the title, explanation as before)', async () => {
    const { json, findings } = await scanText({ rules: RULES, sentGuidance: null })
    const first = json.findings[0] as Record<string, unknown>
    const f = findings[0]
    expect(Object.keys(f)).not.toContain('why')
    expect(first['explanation']).toBe(f.explanation)
    expect(first['fix']).toBe('')
  })

  it('with guidance the JSON carries why and the whole fix', async () => {
    const { json } = await scanText({ rules: RULES })
    const one = (json.findings as Array<Record<string, unknown>>).find((x) => x['id'] === RULES[0].id)
    expect(one?.['why']).toBe(RULES[0].guidance?.why)
    expect(one?.['fix']).toBe(RULES[0].guidance?.fix)
    expect(one?.['origin']).toBe('rulebook')
  })
})
