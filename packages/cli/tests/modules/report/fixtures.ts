/** Made-up facts and made-up row ids only. */
import type { DoorsResultWithNotSeen } from '../../../src/modules/agent-card/doors.js'
import type { KeyFilePresence } from '../../../src/modules/agent-card/cred-presence.js'
import type { RowMatch, SkippedRow } from '../../../src/modules/fact-rows/engine.js'
import type { ReportAgent, ReportInput, ReportLocalFacts, ReportOpenRow, ReportServers } from '../../../src/modules/report/types.js'

export const agent = (over: Partial<ReportAgent> = {}): ReportAgent => ({
  id: 'claude',
  name: 'Claude Code',
  mode: 'default',
  managedLayer: 'none-found',
  axes: {
    runPrograms: { judged: true, value: 'asks' },
    writeOutsideProject: { judged: true, value: 'asks' },
    network: { judged: true, value: 'asks' },
    readKeyFiles: { judged: true, value: 'none' },
  },
  runAnything: [],
  unreadable: [],
  ...over,
})

export const servers = (over: Partial<ReportServers> = {}): ReportServers => ({
  read: true, unreadable: [], servers: [], hooks: [], approvedWithoutAsking: false, runsOutsideSandbox: false, ...over,
})

export const facts = (over: Partial<ReportLocalFacts> = {}): ReportLocalFacts => ({ agents: [agent()], servers: servers(), ...over })

export const noDoors = (): DoorsResultWithNotSeen => ({ doors: [], projectAdds: [], unsettled: [], notSeen: [] })

export const keyFile = (over: Partial<KeyFilePresence> = {}): KeyFilePresence => ({
  id: 'k1', name: '.env', scope: 'project', exists: false, type: null, mode: null, ownerOnly: null, symlink: false, ...over,
})

export const openRow = (id: string, over: Partial<ReportOpenRow> = {}): ReportOpenRow => ({
  id, agent: 'claude', status: 'open', severity: 'medium', evidence: 'made-up evidence', fix: 'Made-up fix.',
  match: { kind: 'setting', key: 'madeUpSetting' }, ...over,
})

export const clearRow = (id: string, over: Partial<RowMatch> = {}): RowMatch => ({
  id, agent: 'claude', status: 'clear', evidence: 'made-up clear', match: { kind: 'setting', key: 'madeUpClear' }, ...over,
})

export const skippedRow = (id: string, reason: SkippedRow['reason'], over: Partial<SkippedRow> = {}): SkippedRow => ({
  id, agent: 'claude', reason, severity: 'medium', match: { kind: 'setting', key: 'madeUpSkip' }, ...over,
})

export const base = (over: Partial<ReportInput> = {}): ReportInput => ({
  tier: 'free', localFacts: facts(), doors: noDoors(), keyFiles: { project: [keyFile()], home: [] }, changes: null, rows: null,
  // No measure by default: the screens and counts in these tests are about an unmeasured Free check. The shipped levels file is tested in confidence.test.ts.
  options: { levels: {} },
  ...over,
})
