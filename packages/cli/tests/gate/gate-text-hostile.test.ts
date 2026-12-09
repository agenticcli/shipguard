/**
 * The text a hook prints, field by field: a hostile value (every payload of the privacy gate) is put in ONE field of the scan
 * JSON the gate reads, and the block text and the pass text are checked for a raw hidden character or a forged agent line.
 * End-to-end runs of the same text are in tests/privacy/.
 *
 * Every field the gate prints from the scan JSON (file name, rule title, rule id, Pro why and fix, not-scanned file) is cleaned in the
 * gate text itself (core/gate-text.ts), so the text does not depend on the child's JSON having been clean. Evidence and the
 * agent-setup lines are not printed or are cleaned in core/gate-scan.ts.
 */
import { describe, expect, it } from 'vitest'
import { buildFindingJson } from '../../src/core/outcome.js'
import { parseScanJson } from '../../src/core/gate-scan.js'
import { passText, scanBlockText, type GateTextContext } from '../../src/core/gate-text.js'
import { findLeaks, formatLeaks, payloadSeeds } from '../privacy/seeds.js'
import type { Finding } from '@agenticcli/shared'

const ctx: GateTextContext = {
  kind: 'push', command: 'git push', warnings: [], rerun: 'shipguard scan --strict', rulesNote: null, reportPath: null,
  checked: { dir: '/r', sha: 'abcdef1234', label: 'HEAD of main', workingTree: [] },
}

type Field = 'file' | 'title' | 'id' | 'why' | 'fix' | 'evidence' | 'notScannedFile' | 'agentSetupFact' | 'agentSetupChange'

/** A scan JSON with one Pro finding, one not-scanned file and an agent-setup block, `value` put in `field`. */
function scanJsonWith(field: Field, value: string): string {
  const f: Finding = {
    id: field === 'id' ? `generic.config.${value}` : 'generic.config.fake-rule',
    title: field === 'title' ? value : 'Fake rule fired', severity: 'high', category: 'config',
    file: field === 'file' ? `src/${value}.ts` : 'src/a.ts', line: 3,
    evidence: field === 'evidence' ? value : 'const a = 1', explanation: 'Because it is risky.', recommendation: 'Remove it.', blocking: true,
    fix: field === 'fix' ? value : 'Remove the line.', why: field === 'why' ? value : 'Because it is risky.',
  }
  const id = f.id
  const json = {
    verdict: { value: 'DO_NOT_SHIP', complete: field !== 'notScannedFile' }, runId: 'run00001-0000',
    findings: [buildFindingJson(f, { rerunCommand: 'shipguard scan --strict', rulebookRuleIds: new Set([id]) })],
    coverage: {
      scanned: 1, discovered: field === 'notScannedFile' ? 2 : 1,
      notScanned: field === 'notScannedFile' ? [{ file: `src/${value}.ts`, code: 'SYMLINK_OUTSIDE_ROOT', bytes: null, counts: true, class: 'stop' }] : [],
    },
    rules: { corpus: 'rulebook', applied: 1 }, stack: { detected: [] },
    agentSetup: { change: field === 'agentSetupChange' ? value : null, facts: field === 'agentSetupFact' ? [value] : ['MCP server "files" (project, .mcp.json)'], counts: { settings: 0, skills: 0, plugins: 0, mcpFiles: 1, instructions: 0 }, changeBasis: 'last-scan' },
  }
  return JSON.stringify(json)
}

function textsWith(field: Field, value: string): string[] {
  const parsed = parseScanJson(scanJsonWith(field, value), 1)
  if (!parsed) throw new Error(`the gate could not read the scan JSON for field ${field}`)
  const block = scanBlockText({ ctx, scan: parsed.summary, repeat: { maxRuns: 0, sameCommit: false }, agentAction: 'fix_and_rerun', code: 'BLOCKING_FINDINGS' })
  const passing = parseScanJson(scanJsonWith(field, value).replace('"DO_NOT_SHIP"', '"REVIEW_BEFORE_SHIP"'), 1)
  return [block, ...(passing ? [passText({ ctx, scan: passing.summary, gapLine: null }).text] : [])]
}

const FIELDS: Field[] = ['file', 'title', 'id', 'why', 'fix', 'evidence', 'notScannedFile', 'agentSetupFact', 'agentSetupChange']

describe('the hook text with one hostile field', () => {
  it('control: the detector sees a hostile value when it is printed (a gate that cannot fail proves nothing)', () => {
    expect(findLeaks('x', `a ${payloadSeeds()[0].raw} b`, { secrets: [] }).length).toBeGreaterThan(0)
    const t = textsWith('title', 'SEEDPLAIN').join('\n')
    expect(t).toContain('SEEDPLAIN')
    expect(textsWith('why', 'SEEDWHY').join('\n')).toContain('SEEDWHY')
    expect(textsWith('agentSetupFact', 'SEEDFACT').join('\n')).toContain('SEEDFACT')
    expect(textsWith('notScannedFile', 'SEEDNS').join('\n')).toContain('SEEDNS')
  })

  for (const field of FIELDS) {
    it(`${field}: no raw hidden character and no forged agent line, for every payload`, () => {
      const leaks = payloadSeeds().flatMap((p) => textsWith(field, `SEEDHEAD ${p.raw} SEEDTAIL`).flatMap((t) => findLeaks(`${field}:${p.name}`, t, { secrets: [] })))
      expect(formatLeaks(leaks)).toBe('')
    })
  }
})
