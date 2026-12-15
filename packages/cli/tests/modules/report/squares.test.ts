/** The squares of an area: as many as its best practices, most serious first. */
import { describe, expect, it } from 'vitest'
import { buildReport, squaresOf, type Report } from '../../../src/modules/report/index.js'
import { agent, base, clearRow, keyFile, openRow } from './fixtures.js'

const freeReport = (): Report =>
  buildReport(base({
    localFacts: { ...base().localFacts, agents: [agent({ axes: { ...agent().axes, runPrograms: { judged: true, value: 'silent' } }, runAnything: ['Bash(cp *)'] })] },
    keyFiles: { project: [keyFile({ exists: true, mode: '0644', ownerOnly: false })], home: null },
    options: { levels: {}, version: '0.16.0' },
  }))

const proReport = (): Report =>
  buildReport(base({
    tier: 'pro',
    keyFiles: { project: [keyFile({ exists: true, mode: '0644', ownerOnly: false })], home: null },
    rows: {
      open: [
        openRow('t-perm-1', { severity: 'high', match: { kind: 'setting', key: 'aSetting' }, evidence: 'made-up permission evidence', advisory: undefined }),
        openRow('t-srv-1', { severity: 'medium', match: { kind: 'fact', key: 'server-a' }, evidence: 'made-up server evidence' }),
        openRow('t-box-1', { severity: 'high', match: { kind: 'setting', key: 'sandboxSetting' }, evidence: 'made-up sandbox evidence' }),
        openRow('t-sub-1', { severity: 'low', match: { kind: 'agentFile', key: 'agent-a' }, evidence: 'made-up sub-agent evidence' }),
      ],
      clear: [
        clearRow('t-perm-2', { match: { kind: 'setting', key: 'bSetting' } }),
        clearRow('t-srv-2', { match: { kind: 'fact', key: 'server-b' } }),
        clearRow('t-box-2', { match: { kind: 'setting', key: 'sandboxOther' } }),
        clearRow('t-plug-1', { match: { kind: 'fact', key: 'skill-a' } }),
      ],
      skipped: [],
      ignored: 0,
    },
    options: { levels: {}, version: '0.16.0' },
  }))

describe('squaresOf', () => {
  const reports: Array<[string, Report]> = [['free', freeReport()], ['pro', proReport()]]
  it('the squares of an area are as many as its best practices, in the order not followed, uncovered, followed, not checked', () => {
    for (const [, report] of reports) for (const d of report.dimensions) {
      const kinds = squaresOf(d, report.findings)
      expect(kinds.length).toBe(d.total)
      expect(kinds.filter((k) => k === 'followed').length).toBe(d.followed)
      expect(kinds.filter((k) => k === 'high' || k === 'medium' || k === 'low').length).toBe(d.notFollowed)
      const order = ['high', 'medium', 'low', 'uncovered', 'followed', 'notChecked']
      const idx = kinds.map((k) => order.indexOf(k))
      expect(idx).toEqual([...idx].sort((a, b) => a - b))
    }
  })
})
