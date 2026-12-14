/** The layered-defense statement is shown whole, in the same words, in the plain block and in the findings file. */
import { describe, expect, it } from 'vitest'
import { buildReport, renderReport, reportJson, SCREEN_CLOSING } from '../../../src/modules/report/index.js'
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

describe('the layered-defense statement', () => {
  it('the constant is the owner sentence, word for word', () => {
    expect(LAYERED_DEFENSE_STATEMENT).toBe(SENTENCE)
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
