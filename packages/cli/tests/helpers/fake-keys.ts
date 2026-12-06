/**
 * Fake test keys. Rules for every key-shaped value under tests/:
 *  - Never write a real-format provider key as one literal (GitHub secret scanning flags it, even when fake).
 *    Assemble it at runtime from parts ('AI' + 'za' + body) or with fakeRealFormatKey(). Guard:
 *    tests/contract/no-literal-provider-keys.test.ts.
 *  - Name every variable or helper that holds one so it reads as fake (TEST_ONLY_FAKE_*, fakeRealFormatKey).
 *  - Tests about LOOK-ALIKE keys put DUMMY / TEST / EXAMPLE in the value itself.
 *  - Do NOT put those words in values that test REAL-format detection: the validators deliberately demote
 *    keys containing them, so such a test would stop testing a real key. Keep those random, built from parts.
 */

export type FakeKeyKind = 'google' | 'aws' | 'github' | 'stripe' | 'openai' | 'anthropic'

const BODY = 'Xk93mQ7vLp2ZrT8wNc4YbH6sJd1FgA5eB0uVyE3tR9o'

/** Fake test key, assembled at runtime, never valid. Random-looking on purpose (no DUMMY/TEST/EXAMPLE marker). */
export function fakeRealFormatKey(kind: FakeKeyKind): string {
  switch (kind) {
    case 'google': return 'AI' + 'za' + 'Sy' + BODY.slice(0, 33)
    case 'aws': return 'AK' + 'IA' + 'Q7XK23MVLP2ZRT7W'
    case 'github': return 'gh' + 'p_' + BODY.slice(0, 36)
    case 'stripe': return 'sk' + '_live_' + BODY.slice(0, 24)
    case 'openai': return 'sk' + '-proj-' + BODY.slice(0, 32)
    case 'anthropic': return 'sk' + '-ant-api03-' + BODY.slice(0, 32)
  }
}
