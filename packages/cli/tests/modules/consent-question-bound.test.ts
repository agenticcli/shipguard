/**
 * A stored yes belongs to the question it answered. When a question's text changes (it reads more, or says more), the old yes no
 * longer counts and the question is asked again. Both home-folder questions are bound this way; the older ones are unchanged.
 */
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hmac } from '@noble/hashes/hmac.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CONSENT_QUESTIONS, hasConsent, recordConsent } from '../../src/modules/consent.js'
import type { ConsentScope } from '../../src/modules/types.js'
import { RC_FILES } from '../../src/modules/agent-card/facts/code/rc-files.js'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sg-consent-bound-'))
  chmodSync(dir, 0o700)
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const BOUND: ConsentScope[] = ['agent-reach-read', 'session-history-read']
const yes = { isTerminal: () => true, ask: async (): Promise<boolean> => true }
const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')

describe('a stored yes is tied to the question text', () => {
  for (const scope of BOUND) {
    it(`${scope}: a yes to this text counts, a yes to an older text does not`, async () => {
      const original = CONSENT_QUESTIONS[scope]
      try {
        expect(await recordConsent(scope, { dir, ...yes })).toEqual({ ok: true })
        expect(hasConsent(scope, { dir })).toBe(true)
        CONSENT_QUESTIONS[scope] = original + 'It now also reads one more thing. '
        expect(hasConsent(scope, { dir })).toBe(false)
        // Asked again: the new yes counts for the new text.
        expect(await recordConsent(scope, { dir, ...yes })).toEqual({ ok: true })
        expect(hasConsent(scope, { dir })).toBe(true)
      } finally {
        CONSENT_QUESTIONS[scope] = original
      }
    })

    it(`${scope}: a yes stored by the earlier release (proof over scope and time only) no longer counts`, async () => {
      expect(await recordConsent(scope, { dir, ...yes })).toEqual({ ok: true })
      const key = readFileSync(join(dir, 'consent.key'), 'utf8').trim()
      const at = '2026-12-01T10:00:00.000Z'
      const enc = new TextEncoder()
      const oldProof = hex(hmac(sha256, enc.encode(key), enc.encode(`consent-v1\n${scope}\n${at}`)))
      writeFileSync(join(dir, 'consent.json'), JSON.stringify({ version: 1, grants: { [scope]: { at, proof: oldProof } } }), { mode: 0o600 })
      expect(hasConsent(scope, { dir })).toBe(false)
    })
  }

  it('the two older questions keep their stored yes (their text did not change)', async () => {
    for (const scope of ['user-level-read', 'machine-settings-read'] as const) {
      expect(await recordConsent(scope, { dir, ...yes })).toEqual({ ok: true })
      const key = readFileSync(join(dir, 'consent.key'), 'utf8').trim()
      const consent = JSON.parse(readFileSync(join(dir, 'consent.json'), 'utf8')) as { grants: Record<string, { at: string; proof: string }> }
      const at = consent.grants[scope]!.at
      const enc = new TextEncoder()
      expect(consent.grants[scope]!.proof).toBe(hex(hmac(sha256, enc.encode(key), enc.encode(`consent-v1\n${scope}\n${at}`))))
      expect(hasConsent(scope, { dir })).toBe(true)
    }
  })
})

describe('the home-folder question says what the yes opens', () => {
  const text = CONSENT_QUESTIONS['agent-reach-read']
  it('names the shell start-up files it opens', () => {
    for (const f of RC_FILES) expect(text).toContain(`~/${f}`)
  })
  it('names the home skill scripts', () => {
    expect(text).toMatch(/skill/i)
    expect(text).toMatch(/script/i)
  })
  it('says values are checked in memory and never kept, shown or sent; only a yes or no leaves', () => {
    expect(text).toMatch(/in memory/i)
    expect(text).toMatch(/never kept, shown or sent/i)
    expect(text).toMatch(/only a yes or no/i)
  })
  it('still points at the full list', () => {
    expect(text).toContain('shipguard agents --what-it-reads')
    expect(text.endsWith('Allow? [y/N] ')).toBe(true)
  })
})

describe('the session-history question says what 0.16.2 reads', () => {
  const text = CONSENT_QUESTIONS['session-history-read']
  it('says all session files are read, on every agents run including --json', () => {
    expect(text).toMatch(/all of your coding agent's saved session files/i)
    expect(text).toMatch(/every .?shipguard agents.? run/i)
    expect(text).toContain('--json')
  })
  it('names skill names and the first word of each shell command (never the arguments)', () => {
    expect(text).toMatch(/skill name/i)
    expect(text).toMatch(/first word of each shell command/i)
    expect(text).toMatch(/never the arguments/i)
  })
})
