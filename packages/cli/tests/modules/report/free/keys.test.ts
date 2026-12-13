/** Free checks over key facts: no fact is not run, a bad value is a hit, a good value runs with no hit. */
import { describe, expect, it } from 'vitest'
import { FREE_KEYS } from '../../../../src/modules/report/free/keys.js'
import { REASON } from '../../../../src/modules/report/constants.js'

const CASES: Array<{ id: string; key: string; bad: string; good: string; path: string }> = [
  { id: 'keys.claude-env-not-scrubbed', key: 'key.subprocess-env-scrub', bad: 'off', good: 'on', path: 'Claude Code settings' },
  { id: 'keys.codex-env-inherit-all', key: 'key.codex-env-inherit', bad: 'all', good: 'core', path: '~/.codex/config.toml' },
  { id: 'keys.server-env-inherit-all', key: 'key.server-env-inherit-all', bad: 'true', good: 'false', path: '~/.codex/config.toml' },
  { id: 'keys.claude-login-file-open', key: 'key.cc-credentials-mode-open', bad: 'true', good: 'false', path: '~/.claude/.credentials.json' },
  { id: 'keys.codex-login-file-open', key: 'key.codex-auth-mode-open', bad: 'true', good: 'false', path: '~/.codex/auth.json' },
]

describe('Free key checks', () => {
  it('one check per case, each with its own id', () => {
    expect(FREE_KEYS.map((c) => c([]).id)).toEqual(CASES.map((c) => c.id))
  })
  for (const [n, c] of CASES.entries()) {
    const check = FREE_KEYS[n]!
    it(`${c.id}: no fact is not run`, () => {
      const r = check([{ kind: 'fact', key: 'key.unrelated', value: 'true' }])
      expect(r).toMatchObject({ id: c.id, dimension: 'keys', ran: false, reason: REASON.factNotRead })
      expect(r.hit).toBeUndefined()
    })
    it(`${c.id}: bad value is a hit with a display path and one fix`, () => {
      const r = check([{ kind: 'fact', key: c.key, value: c.bad }])
      expect(r.ran).toBe(true)
      expect(r.hit?.evidence.path).toBe(c.path)
      expect(r.hit?.fix).toMatch(/\.$/)
      expect(JSON.stringify(r.hit)).not.toMatch(/\/home\//)
    })
    it(`${c.id}: good value ran with no hit`, () => {
      expect(check([{ kind: 'fact', key: c.key, value: c.good }])).toMatchObject({ ran: true })
      expect(check([{ kind: 'fact', key: c.key, value: c.good }]).hit).toBeUndefined()
    })
  }
})
