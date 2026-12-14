/**
 * The one-line progress text of `shipguard agents`: shown on a terminal only, never with --json, never when piped, erased
 * before the report prints, and made of fixed words (nothing read from the machine). Every name here is made up.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { runAgents } from '../../src/commands/agents.js'
import { startProgress } from '../../src/commands/agents-progress.js'
import { makeSandbox, removeSandboxes, type Sandbox } from './helpers/agents-harness.js'

afterAll(() => removeSandboxes())

function sink(isTTY: boolean, columns = 100): { writes: string[]; sink: { write: (t: string) => void; isTTY: boolean; columns: number } } {
  const writes: string[] = []
  return { writes, sink: { write: (t) => void writes.push(t), isTTY, columns } }
}

const base = (sb: Sandbox) => ({ projectDir: sb.project, homeDir: sb.home, lockDir: sb.configDir, consent: async () => false, rows: { signedIn: () => false } })

describe('scan progress line', () => {
  it('terminal: writes the steps to the progress sink and ends with the line erased', async () => {
    const sb = makeSandbox('demo')
    const s = sink(true)
    await runAgents({}, { ...base(sb), screen: { isTTY: true, columns: 100, rows: 40 }, progress: s.sink })
    const all = s.writes.join('')
    expect(all).toContain('Reading agent settings...')
    expect(all).toContain('Building the report...')
    expect(s.writes[s.writes.length - 1]).toBe('\r\x1b[2K')
  })

  it('--json: nothing is written, even on a terminal', async () => {
    const sb = makeSandbox('demo')
    const s = sink(true)
    await runAgents({ json: true }, { ...base(sb), screen: { isTTY: true, columns: 100, rows: 40 }, progress: s.sink })
    expect(s.writes).toEqual([])
  })

  it('piped output: nothing is written', async () => {
    const sb = makeSandbox('demo')
    const s = sink(true)
    await runAgents({}, { ...base(sb), screen: { isTTY: false }, progress: s.sink })
    expect(s.writes).toEqual([])
  })

  it('the progress text never reaches the report lines', async () => {
    const sb = makeSandbox('demo')
    const s = sink(true)
    const out = await runAgents({}, { ...base(sb), screen: { isTTY: true, columns: 100, rows: 40 }, progress: s.sink })
    expect(out.lines.join('\n')).not.toContain('\x1b[2K')
    expect(out.lines.join('\n')).not.toContain('Reading agent settings')
  })

  it('a terminal whose error stream is not a terminal gets no line', () => {
    const s = sink(false)
    const p = startProgress(s.sink, true)
    p.step('Reading agent settings...')
    p.done()
    expect(s.writes).toEqual([])
  })

  it('a dumb terminal or a very narrow one gets no line; a long text is cut to the width', () => {
    const dumb = sink(true)
    startProgress(dumb.sink, true, { TERM: 'dumb' }).step('x')
    expect(dumb.writes).toEqual([])
    const narrow = sink(true, 10)
    startProgress(narrow.sink, true).step('x')
    expect(narrow.writes).toEqual([])
    const cut = sink(true, 30)
    startProgress(cut.sink, true).step('a'.repeat(100))
    expect(cut.writes.join('')).toBe(`\r\x1b[2K${'a'.repeat(29)}`)
  })

  it('done is safe to repeat and writes nothing when no line was shown', () => {
    const s = sink(true)
    const p = startProgress(s.sink, true)
    p.done()
    p.step('hello there, this is a step')
    p.done()
    p.done()
    expect(s.writes.filter((w) => w === '\r\x1b[2K')).toHaveLength(1)
  })
})
