import { describe, it, expect } from 'vitest'
import { approvalFacts, INSTRUCTIONS_CHANGED } from '../../../../src/modules/agent-card/facts/approval.js'
import type { Change, ChangeReport } from '../../../../src/modules/change-guard/types.js'

const change = (kind: Change['kind'], headline = false): Change => ({
  key: `${kind}:x`, kind, change: 'changed', class: headline ? 'headline-wider' : 'quiet-edit', headline, old: 'a', new: 'b', text: `${kind} x changed`,
} as Change)

const report = (headlines: Change[], quiet: Change[]): ChangeReport => ({
  state: headlines.length > 0 ? 'headlines' : 'quiet-changes', approvedAt: '2026-01-01T00:00:00Z', headlines,
  quiet: { count: quiet.length, items: quiet }, cellChanges: [], unchanged: 0, surfaces: 1,
})

const value = (facts: ReturnType<typeof approvalFacts>) => facts.find((f) => f.key === INSTRUCTIONS_CHANGED)?.value

describe('instruction files changed since the setup was approved', () => {
  it('is true when an instruction file is among the quiet changes', () => {
    expect(value(approvalFacts(report([], [change('instruction')]), 'changes'))).toBe('true')
  })

  it('is true when an instruction file is a headline change', () => {
    expect(value(approvalFacts(report([change('instruction', true)], []), 'changes'))).toBe('true')
  })

  it('is false when only other things changed', () => {
    expect(value(approvalFacts(report([change('server', true)], [change('setting')]), 'changes'))).toBe('false')
  })

  it('is false when the approved setup is unchanged', () => {
    expect(value(approvalFacts(null, 'quiet'))).toBe('false')
  })

  it('says nothing when there is no approved setup or it could not be read', () => {
    for (const state of ['lock-missing', 'project-not-approved', 'lock-tampered', 'key-changed', undefined]) {
      expect(approvalFacts(null, state)).toEqual([])
    }
  })
})
