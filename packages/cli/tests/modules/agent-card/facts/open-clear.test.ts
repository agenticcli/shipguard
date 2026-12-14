/**
 * Open and clear acceptance test for the agent facts, through the same gather the scan uses, over real folders on disk.
 *
 * The open setup has every practice planted bad; the clear setup has each one fixed. For every key in the fact contract:
 *   - the open setup gives the bad value,
 *   - the clear setup gives a clear value (and not the bad one),
 *   - neither setup leaves the key out (a missing key reads "skipped" in the report: that is what this test catches).
 * A key that cannot be planted in a temp folder is named in CANNOT_PLANT with a plain reason. A contract key that is neither
 * checked nor named there fails the test, so a new key can never be added without a check.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { FACT_CONTRACT } from '../../../../src/modules/agent-card/facts/contract.js'
import { gatherReach } from '../../../../src/modules/agent-card/reach-input.js'
import { HOME_PARTS } from './homes/index.js'
import { lstatSync } from 'node:fs'
import { ADDS_EXPECT, EXTRA_EXPECT, LINK_EXPECT, plantSetup, type Expect, type Kind, type Setup, type Variant } from './open-clear-fixture.js'

/** Keys that cannot be planted in a temp folder, each with the reason. "bug:" marks a key the shipped code does not give yet. */
const CANNOT_PLANT: Record<string, string> = {
  'instr.changed-since-approval': 'needs a setup approved by an earlier scan, which a temp folder does not have',
  'env.public-prefix-secret-name': 'needs the names inside an env file, and an env file is never opened',
  'history.sessions-at-least': 'read only after a separate session-history yes; planted bad and good in tests/e2e/agents-history.test.ts',
  'history.allow-rule-never-used': 'read only after a separate session-history yes; planted bad and good in tests/e2e/agents-history.test.ts',
  'history.server-never-called': 'read only after a separate session-history yes; planted bad and good in tests/e2e/agents-history.test.ts',
  'history.skill-never-used': 'read only after a separate session-history yes; planted bad and good in tests/e2e/agents-history.test.ts',
  'trust.env-file-sets-codex-home': 'needs the names inside an env file, and an env file is never opened',
  'hook.managed-hooks-only': 'read from the managed settings file, which lives outside the folders a test can plant; the table sample covers it',
  'perm.managed-rules-only': 'read from the managed settings file, which lives outside the folders a test can plant; the table sample covers it',
  'net.managed-domains-only': 'read from the managed settings file, which lives outside the folders a test can plant; the table sample covers it',
  'sandbox.managed-excluded-commands-only': 'read from the managed settings file, which lives outside the folders a test can plant; the table sample covers it',
  'key.force-login-method': 'read from the managed settings file, which lives outside the folders a test can plant; the table sample covers it',
}

/** Keys read from file modes: nothing is read on Windows. */
const MODE_KEYS = new Set(['key.cc-credentials-mode-open', 'key.codex-auth-mode-open', 'key.session-store-mode-open', 'env.file-mode-open', 'plugin.bin-shadows-path'])
const windows = process.platform === 'win32'

/** The value each checked key reads in the open and in the clear setup, written by hand, and the setup that plants it. */
const CHECKS: { key: string; variant: Variant; want: Expect[string] }[] = []
const add = (variant: Variant, e: Expect): void => { for (const [key, want] of Object.entries(e)) CHECKS.push({ key, variant, want }) }
add('main', Object.assign({}, ...Object.values(HOME_PARTS).map((p) => p.expect)) as Expect)
add('main', EXTRA_EXPECT)
add('claude-link', LINK_EXPECT['claude-link'])
add('skill-link', LINK_EXPECT['skill-link'])
add('adds', ADDS_EXPECT)

const setups: Setup[] = []
const facts = new Map<string, Map<string, string[]>>()
const slot = (kind: Kind, variant: Variant): string => `${kind}/${variant}`

beforeAll(async () => {
  for (const variant of ['main', 'claude-link', 'skill-link', 'adds'] as Variant[]) {
    if (variant !== 'main' && windows) continue
    for (const kind of ['open', 'clear'] as Kind[]) {
      const s = plantSetup(kind, variant)
      setups.push(s)
      // The scan reads PATH from the environment: show it only the planted folder, then put the machine's own PATH back.
      const realPath = process.env['PATH']
      process.env['PATH'] = s.pathEnv
      let g: Awaited<ReturnType<typeof gatherReach>>
      try {
        // The `adds` setup looks at key file names: only paths inside the planted folders are answered, so a socket on this machine cannot change the result.
        const presence = variant === 'adds' ? { lstat: (p: string) => { if (p.startsWith(s.root)) return lstatSync(p); throw Object.assign(new Error('not found'), { code: 'ENOENT' }) } } : undefined
        g = await gatherReach({ projectDir: s.project, homeDir: s.home, consent: async () => true, ...(presence ? { presence } : {}) })
      } finally {
        if (realPath === undefined) delete process.env['PATH']
        else process.env['PATH'] = realPath
      }
      const byKey = new Map<string, string[]>()
      // The agent facts, and the older one-word facts the served rows read (built from the same read).
      for (const f of [...g.report.localFacts.facts, ...g.rowFacts(null).facts]) if (f.kind === 'fact') byKey.set(f.key, [...(byKey.get(f.key) ?? []), f.value])
      facts.set(slot(kind, variant), byKey)
    }
  }
})
afterAll(() => { for (const s of setups) s.cleanup() })

describe('every contract key is checked or named as not plantable', () => {
  it('no contract key is left out of both lists', () => {
    const checked = new Set(CHECKS.map((c) => c.key))
    expect(Object.keys(FACT_CONTRACT).filter((k) => !checked.has(k) && CANNOT_PLANT[k] === undefined)).toEqual([])
  })
  it('both lists name only contract keys, and no key is in both', () => {
    for (const k of [...CHECKS.map((c) => c.key), ...Object.keys(CANNOT_PLANT)]) expect(FACT_CONTRACT[k], k).toBeDefined()
    expect(CHECKS.filter((c) => CANNOT_PLANT[c.key] !== undefined).map((c) => c.key)).toEqual([])
  })
  it('every entry of the not-plantable list has a reason', () => {
    for (const [k, why] of Object.entries(CANNOT_PLANT)) expect(why.length, k).toBeGreaterThan(8)
  })
  it('a key is checked in one setup only', () => {
    const keys = CHECKS.map((c) => c.key)
    expect(keys.filter((k, i) => keys.indexOf(k) !== i)).toEqual([])
  })
})

describe('open setup gives the bad value, clear setup gives the clear value', () => {
  for (const { key, variant, want } of CHECKS) {
    if (CANNOT_PLANT[key] !== undefined) continue
    const skip = windows && (variant !== 'main' || MODE_KEYS.has(key))
    it.skipIf(skip)(`${key}: open reads "${want.bad}", clear reads "${want.clean}"`, () => {
      const open = facts.get(slot('open', variant))?.get(key)
      const clear = facts.get(slot('clear', variant))?.get(key)
      expect(open, `${key} missing from the open setup (would read skipped)`).toBeDefined()
      expect(clear, `${key} missing from the clear setup (would read skipped)`).toBeDefined()
      expect(open).toContain(want.bad)
      expect(clear).toContain(want.clean)
      expect(clear).not.toContain(want.bad)
    })
  }
})
