import { describe, expect, it } from 'vitest'
import { globMatch } from '../../../../src/modules/agent-card/facts/code/glob.js'

describe('globMatch', () => {
  it('star stays inside one folder, double star crosses folders, question mark is one non-slash character', () => {
    expect(globMatch('.claude/settings*.json', '.claude/settings.local.json')).toBe(true)
    expect(globMatch('*.json', 'a/b.json')).toBe(false)
    expect(globMatch('**.json', 'a/b.json')).toBe(true)
    expect(globMatch('a/**/c', 'a/b/x/c')).toBe(true)
    expect(globMatch('.env.?', '.env.a', { questionMark: true })).toBe(true)
    expect(globMatch('.env.?', '.env.ab', { questionMark: true })).toBe(false)
    expect(globMatch('.env.?', '.env.?')).toBe(true)
    expect(globMatch('a.b', 'aXb')).toBe(false)
    expect(globMatch('', '')).toBe(true)
  })
  it('16 wildcards that do not match finish in under 100 ms', () => {
    const text = 'x'.repeat(200)
    for (const pattern of [`${'*x'.repeat(16)}Z`, `${'**x'.repeat(16)}Z`, `${'*?'.repeat(16)}Z`]) {
      const t0 = Date.now()
      expect(globMatch(pattern, text, { questionMark: true })).toBe(false)
      expect(Date.now() - t0).toBeLessThan(100)
    }
  })
})
