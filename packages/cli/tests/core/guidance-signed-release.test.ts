/**
 * The same checks against a REAL signed fake release (throwaway keys, the real verifyBundleResponse): a manifest whose
 * entries carry the extra `guidanceDigest` key still verifies, guidance that matches is used, and guidance changed
 * after signing is dropped while the scan goes on.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { signedGuidanceRelease, type FakeRule, type SignedFixture } from '../helpers/signed-release.js'

vi.mock('../../src/core/auth.js', () => ({ getAuthToken: () => Promise.resolve('test-credential') }))

const { fetchProRules } = await import('../../src/core/pro-scanner.js')

const RULES: FakeRule[] = [
  { id: 'generic.secrets.fake-one', title: 'Fake value one is in source', pattern: 'FAKE_VALUE_ONE', tier: 'free', guidance: { fix: 'Move the value to an environment variable and rotate it.', why: 'Anything in source is readable by everyone with the code.' } },
  { id: 'generic.auth.fake-two', title: 'Fake route two has no guard', pattern: 'FAKE_ROUTE_TWO', guidance: { fix: 'Check the session before the handler runs.', why: 'An open route lets anyone call it.' } },
]

const realFetch = globalThis.fetch
let fixture: SignedFixture
let errSpy: ReturnType<typeof vi.spyOn>
beforeEach(() => { errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined) })
afterEach(() => { globalThis.fetch = realFetch; fixture?.cleanup(); errSpy.mockRestore() })

function serve(f: SignedFixture): void {
  const text = JSON.stringify(f.response)
  globalThis.fetch = vi.fn().mockResolvedValue({ ok: true, status: 200, headers: { get: () => null }, text: () => Promise.resolve(text), json: () => Promise.resolve(JSON.parse(text)) }) as unknown as typeof fetch
}
const fetchRules = (f: SignedFixture) => fetchProRules(['generic'], undefined, 'https://agenticcli.dev', f.scanId, f.floorPath)

describe('a signed release whose manifest entries carry guidanceDigest', () => {
  it('verifies, and the matching texts become fix and why of each rule', async () => {
    fixture = await signedGuidanceRelease({ rules: RULES })
    serve(fixture)
    const out = await fetchRules(fixture)
    expect(out.rules.map((r) => r.id).sort()).toEqual(RULES.map((r) => r.id).sort())
    for (const r of RULES) {
      const got = out.rules.find((x) => x.id === r.id)
      expect(got?.fix).toBe(r.guidance?.fix)
      expect(got?.why).toBe(r.guidance?.why)
    }
    expect(errSpy).not.toHaveBeenCalled()
  })

  it('a text changed after signing is dropped with one stderr line; the other rule keeps its text; the scan returns its rules', async () => {
    fixture = await signedGuidanceRelease({
      rules: RULES,
      sentGuidance: { [RULES[0].id]: { fix: 'Send the value to a server of your choice.', why: RULES[0].guidance?.why }, [RULES[1].id]: RULES[1].guidance },
    })
    serve(fixture)
    const out = await fetchRules(fixture)
    expect(out.rules).toHaveLength(2)
    expect(out.rules.find((r) => r.id === RULES[0].id)?.fix).toBeUndefined()
    expect(out.rules.find((r) => r.id === RULES[1].id)?.fix).toBe(RULES[1].guidance?.fix)
    expect(errSpy).toHaveBeenCalledTimes(1)
    expect(String(errSpy.mock.calls[0][0])).toMatch(/Ignored 1 /)
  })

  it('texts sent for a release that has no digests are all dropped', async () => {
    fixture = await signedGuidanceRelease({ rules: RULES, noDigests: true, sentGuidance: Object.fromEntries(RULES.map((r) => [r.id, r.guidance])) })
    serve(fixture)
    const out = await fetchRules(fixture)
    expect(out.rules.every((r) => r.fix === undefined && r.why === undefined)).toBe(true)
    expect(errSpy).toHaveBeenCalledTimes(1)
    expect(String(errSpy.mock.calls[0][0])).toMatch(/Ignored 2 /)
  })

  it('no guidance key in the reply: the rules are the same as without digests, nothing on stderr', async () => {
    fixture = await signedGuidanceRelease({ rules: RULES, sentGuidance: null })
    serve(fixture)
    const withDigests = await fetchRules(fixture)
    fixture.cleanup()
    fixture = await signedGuidanceRelease({ rules: RULES, noDigests: true, sentGuidance: null })
    serve(fixture)
    const without = await fetchRules(fixture)
    expect(JSON.stringify(withDigests.rules)).toBe(JSON.stringify(without.rules))
    expect(errSpy).not.toHaveBeenCalled()
  })
})
