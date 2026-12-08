/**
 * Purpose: the logger shows hidden characters as visible escapes but leaves the message's own layout alone.
 * A message with real line breaks (a hint on a second line) keeps them; normal output never holds a literal "\n", "\x" or "\u".
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { logger } from '../../src/utils/logger.js'
import { escapeLines } from '../../src/core/safe-text.js'

afterEach(() => vi.restoreAllMocks())

const printed = (run: () => void): string[] => {
  const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  run()
  return spy.mock.calls.map((c) => c.join(' '))
}

describe('logger layout', () => {
  it('a message with its own line breaks keeps them (no literal backslash-n)', () => {
    const out = printed(() => {
      logger.info('Open this page:\nhttps://agenticcli.dev/activate\n\nthen: shipguard scan')
      logger.warn('line one\nline two')
      logger.error('a\tb')
    })
    expect(out[0]).toContain('Open this page:\nhttps://agenticcli.dev/activate\n\nthen: shipguard scan')
    expect(out[1]).toContain('line one\nline two')
    for (const l of out.slice(0, 2)) expect(l).not.toMatch(/\\[nxu]/)
  })

  it('normal text (accents, CJK, punctuation) is printed unchanged', () => {
    const msg = 'Scanned 12 files in café/日本語 (3 findings) — see "report.md"'
    expect(printed(() => logger.success(msg))[0]).toContain(msg)
  })

  it('hidden characters inside a line are escaped, on every line', () => {
    const out = printed(() => logger.warn(`first\u001b[2J line\nsecond ‮ line​`))[0]
    expect(out).toContain('first\\x1b[2J line\nsecond \\u202e line\\u200b')
    expect(out).not.toMatch(/[\u001b‮​]/)
  })

  it('escapeLines: only the newline survives', () => {
    expect(escapeLines('a\nb\rc\td')).toBe('a\nb\\rc\\td')
  })
})
