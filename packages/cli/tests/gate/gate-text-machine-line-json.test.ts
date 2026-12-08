/**
 * The machine line's `rerun` field is one JSON string (RFC 8259) even when the target path holds characters that are
 * hidden on screen: soft hyphen, NEL and a tag character (above U+FFFF, so a surrogate pair in JSON).
 */
import { describe, expect, it } from 'vitest'
import { failClosedText, rerunCommand, type GateTextContext } from '../../src/core/gate-text.js'

const SHY = String.fromCharCode(0x00ad)
const NEL = String.fromCharCode(0x0085)
const TAG_A = String.fromCodePoint(0xe0041)

function ctx(rerun: string): GateTextContext {
  return { kind: 'push', command: 'git push', checked: null, warnings: [], reportPath: null, rerun, rulesNote: null }
}

describe('machine line rerun stays valid JSON', () => {
  for (const [name, ch] of [['U+00AD', SHY], ['U+0085', NEL], ['U+E0041', TAG_A]] as const) {
    it(`a path holding ${name} parses back to the exact command`, () => {
      const target = `app${ch}x`
      const rerun = rerunCommand(target)
      const text = failClosedText(ctx(rerun), { code: 'CONFIG_ERROR', agentAction: 'ask_human', what: 'did not run.', lines: [], withRerun: true })
      const last = text.split('\n').pop() ?? ''
      const field = last.slice(last.indexOf(' rerun=') + ' rerun='.length)
      expect(JSON.parse(field)).toBe(rerun) // fails before: the last guard wrote \xad, \x85 or \u{e0041}
      expect(text).not.toContain(ch) // still nothing hidden on the line
    })
  }
})
