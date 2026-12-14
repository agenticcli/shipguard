/** The layered-defense statement is shown whole, in the same words, on every screen form and in the findings file. */
import { describe, expect, it } from 'vitest'
import { buildReport, renderReport, renderSquares, reportJson, SCREEN_CLOSING, type SquaresOptions } from '../../../src/modules/report/index.js'
import { LAYERED_DEFENSE_STATEMENT } from '../../../src/modules/report/constants.js'
import { agent, base, keyFile } from './fixtures.js'

const SENTENCE = 'One layer of a layered defense, not the single source of truth: your coding agent validates.'
// eslint-disable-next-line no-control-regex
const stripColor = (s: string): string => s.replace(/\u001b\[[0-9;]*m/g, '')
const flat = (lines: string[]): string => lines.map(stripColor).join(' ').replace(/\s+/g, ' ')

const report = () =>
  buildReport(base({
    localFacts: { ...base().localFacts, agents: [agent({ axes: { ...agent().axes, runPrograms: { judged: true, value: 'silent' } }, runAnything: ['Bash(cp *)'] })] },
    keyFiles: { project: [keyFile({ exists: true, mode: '0644', ownerOnly: false })], home: null },
    options: { version: '0.16.0' },
  }))

const opts = (over: Partial<SquaresOptions> = {}): SquaresOptions => ({
  columns: 100, rows: 30, color: false, unicode: true, tier: 'free', found: [{ kind: 'key files', project: 1, user: null }],
  header: { agents: ['Claude Code'], project: '~/code/demo', when: '13 Dec 09:12' }, ...over,
})

describe('the layered-defense statement', () => {
  it('the constant is the owner sentence, word for word', () => {
    expect(LAYERED_DEFENSE_STATEMENT).toBe(SENTENCE)
  })

  it.each([[120, 30], [100, 30], [80, 24]])('the Squares screen at %i columns carries the whole sentence', (columns, rows) => {
    const lines = renderSquares(report(), opts({ columns, rows }))
    expect(lines.length).toBeLessThanOrEqual(rows)
    expect(flat(lines)).toContain(SENTENCE)
    for (const l of lines) expect(Array.from(stripColor(l)).length).toBeLessThanOrEqual(columns)
  })

  it('at 100 columns the sentence is one row', () => {
    expect(renderSquares(report(), opts()).map(stripColor)).toContain(` ${SENTENCE}`)
  })

  it('the plain block carries the whole sentence in at most 4 rows of 46 columns', () => {
    expect(flat([...SCREEN_CLOSING])).toBe(SENTENCE)
    expect(SCREEN_CLOSING.length).toBeLessThanOrEqual(4)
    expect(flat(renderReport(report(), { columns: 46 }))).toContain(SENTENCE)
  })

  it('the findings file carries the sentence', () => {
    expect(reportJson(report()).about).toContain(SENTENCE)
  })
})
