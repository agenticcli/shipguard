/**
 * One test walks the whole fact table: every line, run alone, gives its expected value on the bad sample, a different
 * value on the good sample (so a good setup reads as followed, not as unknown), and nothing at all when its files could
 * not be read.
 */
import { describe, expect, it } from 'vitest'
import { TABLE } from '../../../../src/modules/agent-card/facts/table/index.js'
import { runTable } from '../../../../src/modules/agent-card/facts/table-run.js'
import { FACT_CONTRACT } from '../../../../src/modules/agent-card/facts/contract.js'
import type { TableLine } from '../../../../src/modules/agent-card/facts/table.js'
import { HOME } from '../fixtures.js'
import { sampleFiles, sampleInputs, inputsFrom } from './helpers.js'
import { TABLE_SAMPLES, sampleKey } from './table-samples.js'

const values = (line: TableLine, facts: { kind: string; key: string; value: string }[]): string[] =>
  facts.filter((f) => f.kind === (line.kind ?? 'fact') && f.key === line.fact).map((f) => f.value)

describe('fact table', () => {
  it('every line names a contract key', () => {
    for (const line of TABLE) expect(FACT_CONTRACT[line.fact], line.fact).toBeDefined()
  })

  it('every line has a sample and every sample names a line', () => {
    const keys = TABLE.map(sampleKey)
    expect(new Set(keys).size, 'sample keys must be unique').toBe(keys.length)
    expect(keys.filter((k) => TABLE_SAMPLES[k] === undefined), 'lines without a sample').toEqual([])
    expect(Object.keys(TABLE_SAMPLES).filter((k) => !keys.includes(k)), 'samples without a line').toEqual([])
  })

  for (const [n, line] of TABLE.entries()) {
    const samples = TABLE_SAMPLES[sampleKey(line)]
    if (samples === undefined) continue
    const name = `${line.fact} (#${n})`
    describe(name, () => {
      it('the bad sample gives the expected value', () => {
        expect(values(line, runTable([line], sampleInputs(line, samples.bad)))).toContain(line.expect ?? 'true')
      })

      it('the good sample is read and gives another value', () => {
        const got = values(line, runTable([line], sampleInputs(line, samples.good)))
        expect(got.length, 'a good setup must read as followed, not as unknown').toBeGreaterThan(0)
        expect(got).not.toContain(line.expect ?? 'true')
      })

      // A stat line reads metadata only, so a file whose content could not be read is still answered; every other line must give no answer.
      if (line.op === 'stat') {
        it('a file whose content could not be read is still answered from its metadata', () => {
          const { files, modes } = sampleFiles(line, samples.bad)
          const broken = Object.fromEntries(Object.keys(files).map((k) => [k, { unreadable: 'permission denied' }]))
          const bad = values(line, runTable([line], sampleInputs(line, samples.bad)))
          expect(bad.length, 'the bad sample must give an answer').toBeGreaterThan(0)
          expect(values(line, runTable([line], inputsFrom(broken, { modes })))).toEqual(bad)
        })
      } else {
        it('files that could not be read give no answer', () => {
          const { files } = sampleFiles(line, samples.bad)
          const broken = Object.fromEntries(Object.keys(files).map((k) => [k, { unreadable: 'permission denied' }]))
          expect(values(line, runTable([line], inputsFrom(broken)))).toEqual([])
        })
      }

      if (Object.keys(sampleFiles(line, samples.bad).files).some((k) => k.startsWith(`${HOME}/`))) {
        it('without a yes for the home folder there is no answer from it', () => {
          const { files } = sampleFiles(line, samples.bad)
          expect(values(line, runTable([line], inputsFrom(files, { homeRead: false })))).toEqual([])
        })
      }
    })
  }
})
