// Fake test keys below: assembled at runtime from parts, never valid (rules: tests/helpers/fake-keys.ts).
/**
 * Human-chosen values do not stop a push; random keys still do.
 *
 * A key-shaped value that a person typed (an alphabet walk, hyphenated words, a long run of
 * zeros) is a stand-in. It is listed as a LOW warning, never dropped and never a stop. A random key of the same shape
 * still stops in every folder, a checksum-valid key is never overridden, and 20,000 seeded random keys lose under 0.1%.
 * Fail-before: on 0.15.0 every value in `HUMAN` stopped the push, and the name-based path never judged a prefixed value.
 */
import { describe, expect, it, vi } from 'vitest'
import type { FileInfo, Finding, Policy } from '@agenticcli/shared'
import { looksHumanChosen } from '../../src/core/key-validators.js'
import { judgeProviderKey, secretsCheck } from '../../src/checks/secrets.js'

vi.setConfig({ testTimeout: 120_000 })

const POLICY = {
  version: 1,
  project: { name: 't', framework: 'next', risk_profile: 'standard' },
  scan: { changed_files_only: false, generate_report: false },
  block: ['hardcoded_secret', 'exposed_env'],
  report: {},
} as unknown as Policy

const file = (relativePath: string, content: string): FileInfo => ({ path: `/p/${relativePath}`, relativePath, content })
const run = (f: FileInfo): Finding[] => secretsCheck.run([f], POLICY)
const stops = (fs: Finding[]): boolean => fs.some((f) => f.blocking === true)

// Prefixes are built from parts so no literal provider key sits in this file.
const LIVE = 'sk' + '_live_'
const PROJ = 'sk' + '-proj-'
const WHSEC = 'whsec' + '_'

// Made-up human values (none is a real key).
const HUMAN = {
  walk: LIVE + 'ABCDEFGHIJKLMNOPQRSTUVWXYZ012345',
  camelZeros: PROJ + 'FakeDemoShipFixtureKeyNotARealSecretDoNotCommit00000000001',
  words: WHSEC + 'deliberately-wrong-secret-scenario-13',
  snake: LIVE + 'deliberately_hardcoded_for_scenario_15_fixture',
}

// Random-looking bodies: fixed, typed by hand, no walk, no words.
const RANDOM_BODY_32 = 'Xk93mQ7vLp2ZrT8wNc4YbH6sJd1FgA5e'
const RANDOM_LIVE = LIVE + RANDOM_BODY_32
const RANDOM_PROJ = PROJ + 'Xk93mQ7vLp2ZrT8wNc4YbH6sJd1FgA5eB0uVyE3tR9oKq7'
const RANDOM_WHSEC = WHSEC + RANDOM_BODY_32

describe('looksHumanChosen (unit)', () => {
  it('recognises an alphabet walk, a zero run, hyphenated or snake-case words', () => {
    expect(looksHumanChosen('ABCDEFGHIJKLMNOPQRSTUVWXYZ012345')).toBe(true)
    expect(looksHumanChosen('Xk93mQ7vLp2ZrT8wNc4Y' + '0'.repeat(8) + 'b1')).toBe(true)
    expect(looksHumanChosen('deliberately-wrong-secret-scenario-13')).toBe(true)
    expect(looksHumanChosen('deliberately_hardcoded_for_scenario_15_fixture')).toBe(true)
  })

  it('does not call a random-looking body human', () => {
    expect(looksHumanChosen(RANDOM_BODY_32)).toBe(false)
    expect(looksHumanChosen('Xk93mQ7vLp2ZrT8wNc4YbH6sJd1FgA5eB0uVyE3tR9oKq7')).toBe(false)
  })
})

describe('C1: a human-chosen prefixed value is listed at LOW and never stops', () => {
  const cases: Array<[string, string, string]> = [
    ['test canary in lib/*.test.ts', 'lib/analytics.test.ts', `const CANARY_TOKEN = '${HUMAN.walk}'\n`],
    ['same value in an error string', 'lib/server.test.ts', `throw new Error('bad token ${HUMAN.walk}')\n`],
    ['blog capture of a fixture', 'public/blog/post/fixture.ansi', `  openaiApiKey: "${HUMAN.camelZeros}",\n`],
  ]
  for (const [name, path, content] of cases) {
    it(name, () => {
      const fs = run(file(path, content))
      expect(fs.length).toBeGreaterThan(0) // never dropped
      expect(stops(fs)).toBe(false)
      expect(fs.every((f) => f.confidence === 'LOW')).toBe(true)
    })
  }

  it('a random key of the same shape still stops, in e2e/, in a test file and in src/', () => {
    for (const path of ['e2e/pay.spec.ts', 'lib/pay.test.ts', 'src/pay.ts']) {
      for (const key of [RANDOM_LIVE, RANDOM_PROJ]) {
        expect(stops(run(file(path, `const k = '${key}'\n`))), `${path} ${key.slice(0, 9)}`).toBe(true)
      }
    }
  })
})

describe('C1 guards: real keys are never overridden', () => {
  const B62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
  const crc32 = (text: string): number => {
    let c = 0xffffffff
    for (let i = 0; i < text.length; i++) {
      c ^= text.charCodeAt(i)
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    return (c ^ 0xffffffff) >>> 0
  }
  const base62 = (n: number): string => {
    let out = ''
    for (let v = n; v > 0; v = Math.floor(v / 62)) out = B62[v % 62] + out
    return out.padStart(6, '0')
  }
  const github = (body: string): string => 'gh' + 'p_' + body + base62(crc32(body))

  it('a checksum-valid GitHub token stops even when its body is a walk or holds a stand-in word', () => {
    for (const body of ['ABCDEFGHIJKLMNOPQRSTUVWXYZ0123', 'Xk93mfakeLp2ZrT8wNc4YbH6sJd1Fg']) {
      const key = github(body)
      expect(judgeProviderKey(key), key.slice(0, 6)).toBe('valid')
      expect(stops(run(file('lib/gh.test.ts', `const t = '${key}'\n`)))).toBe(true)
    }
  })

  it('a random whsec_ value after a secret-sounding name in e2e/ and in lib/ still stops', () => {
    for (const path of ['e2e/hook.spec.ts', 'lib/hook.test.ts', 'src/hook.ts']) {
      expect(stops(run(file(path, `const webhookSecret = '${RANDOM_WHSEC}'\n`))), path).toBe(true)
    }
  })

  function rng(seed: number): () => number {
    let a = seed >>> 0
    return () => {
      a = (a + 0x6d2b79f5) >>> 0
      let t = a
      t = Math.imul(t ^ (t >>> 15), t | 1)
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
  }

  it('20,000 seeded random keys (32/40/52/60 characters): under 0.1% are demoted', () => {
    const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
    const URLSAFE = ALNUM + '-_'
    const r = rng(20261212)
    const pick = (alphabet: string, n: number): string => {
      let s = ''
      for (let i = 0; i < n; i++) s += alphabet[Math.floor(r() * alphabet.length)]
      return s
    }
    const lengths = [32, 40, 52, 60]
    const total = 20_000
    let demoted = 0
    for (let i = 0; i < total; i++) {
      const n = lengths[i % lengths.length]
      const key = i % 3 === 0 ? LIVE + pick(ALNUM, n) : i % 3 === 1 ? PROJ + pick(URLSAFE, n) : WHSEC + pick(ALNUM, n)
      if (judgeProviderKey(key) === 'invalid') demoted++
    }
    expect(demoted / total).toBeLessThan(0.001)
  })
})

describe('C2: a prefixed value after a secret-sounding name is judged by its format', () => {
  it('the hyphenated-words whsec_ value and the snake-case sk_live_ value are listed at LOW, never a stop', () => {
    const a = run(file('e2e/scenario-13.spec.ts', `  const wrongSecret = '${HUMAN.words}';\n`))
    const b = run(file('e2e/scenario-15.spec.ts', `    "const apiKey = '${HUMAN.snake}';\\nmodule.exports = { apiKey };\\n",\n`))
    for (const fs of [a, b]) {
      expect(fs.length).toBeGreaterThan(0)
      expect(stops(fs)).toBe(false)
      expect(fs.every((f) => f.confidence === 'LOW')).toBe(true)
    }
  })

  it('the same lines with a random body still stop in e2e/ and in lib/', () => {
    for (const path of ['e2e/scenario-13.spec.ts', 'lib/scenario-13.test.ts']) {
      expect(stops(run(file(path, `  const wrongSecret = '${RANDOM_WHSEC}';\n`))), path).toBe(true)
      expect(stops(run(file(path, `  const apiKey = '${RANDOM_LIVE}';\n`))), path).toBe(true)
    }
  })
})

describe('a self-chosen key with the generic sk- prefix is not a look-alike', () => {
  // A proxy master key someone chose by hand (words, no random part): it is a real secret for that proxy.
  const MASTER = 'sk' + '-acme-prod-litellm-master-2026'

  it('the words signal does not apply to the generic sk- prefix: judged plausible, stops', () => {
    expect(judgeProviderKey(MASTER)).toBe('plausible')
    expect(stops(run(file('src/proxy.ts', `const apiKey = '${MASTER}'\n`)))).toBe(true)
    expect(stops(run(file('e2e/proxy.spec.ts', `const apiKey = '${MASTER}'\n`)))).toBe(true)
  })

  it('the same words after a prefix that is always random are still a stand-in', () => {
    for (const p of [LIVE, PROJ, WHSEC]) expect(judgeProviderKey(p + 'acme-prod-litellm-master-2026'), p).toBe('invalid')
  })

  it('the signals look at the body only: a prefix that looks like a walk or words does not count', () => {
    expect(looksHumanChosen('sk' + '-proj-' + RANDOM_BODY_32)).toBe(false)
    expect(looksHumanChosen(WHSEC + 'Xk93mQ7vLp2ZrT8wNc4Y')).toBe(false)
    expect(looksHumanChosen(WHSEC + 'deliberately-wrong-secret-scenario-13')).toBe(true)
    expect(looksHumanChosen(LIVE + 'ABCDEFGHIJKLMNOPQRSTUVWXYZ012345')).toBe(true)
  })

  it('a body of hex digits needs a longer walk than other bodies: a random hex key sits near 11% steps, not 3%', () => {
    const SHP = 'shp' + 'at_'
    // 13 of 31 steps (42%): enough for a base62 body to count as a walk, ordinary for a hex one.
    expect(looksHumanChosen(SHP + '0123456789fedcb86420864208642086')).toBe(false)
    expect(looksHumanChosen('sk' + '-proj-' + 'ABCDEFGHIJKLMNOPQRSTUVWXYZ012345')).toBe(true)
    // a real hex walk is still a stand-in
    expect(looksHumanChosen(SHP + '0123456789abcdef0123456789abcdef')).toBe(true)
    expect(looksHumanChosen('dop' + '_v1_' + '0123456789abcdef'.repeat(4))).toBe(true)
  })
})
