/**
 * A fix path for warnings an agent can fix on its own: `agentFixable` on the finding, a `fix_warning` next step.
 * A warning is agent-fixable when it does not block, is not suppressed, has fix text, and its check is not low confidence.
 * (The measured scan, fix, rescan loop on a real coding agent is a separate measurement, not covered here.)
 */
import { describe, expect, it } from 'vitest'
import type { Finding } from '@agenticcli/shared'
import { NEXT_STEP_KINDS, agentFixable, buildFindingJson, buildNextSteps, decideAgentAction } from '../../src/core/outcome.js'
import type { OutcomeInput } from '../../src/core/outcome.js'

const finding = (over: Partial<Finding> = {}): Finding =>
  ({
    id: 'made_up_warning', title: 'A made up warning', severity: 'medium', category: 'config', file: 'a.ts', line: 3,
    explanation: 'Because.', recommendation: 'Do it.', fix: 'Set the option to true.', blocking: false, confidence: 'HIGH', ...over,
  }) as Finding

describe('agentFixable', () => {
  it('true for a non-blocking, active finding with fix text and a high or medium confidence', () => {
    expect(agentFixable(finding())).toBe(true)
    expect(agentFixable(finding({ confidence: 'MEDIUM' }))).toBe(true)
  })

  it('false for a blocking finding (the blocker path owns it)', () => {
    expect(agentFixable(finding({ blocking: true }))).toBe(false)
  })

  it('false without fix text, or with fix text that is only blanks', () => {
    expect(agentFixable(finding({ fix: undefined }))).toBe(false)
    expect(agentFixable(finding({ fix: '   ' }))).toBe(false)
  })

  it('false for a low confidence check', () => {
    expect(agentFixable(finding({ confidence: 'LOW' }))).toBe(false)
  })

  it('false for a suppressed finding: someone already chose to leave it', () => {
    expect(agentFixable(finding({ suppressed: true }))).toBe(false)
  })

  it('is a key of every finding in the JSON', () => {
    const ctx = { rerunCommand: 'shipguard scan', rulebookRuleIds: new Set<string>() }
    expect(buildFindingJson(finding(), ctx).agentFixable).toBe(true)
    expect(buildFindingJson(finding({ confidence: 'LOW' }), ctx).agentFixable).toBe(false)
    expect(buildFindingJson(finding({ blocking: true }), ctx).agentFixable).toBe(false)
  })
})

describe('fix_warning next steps', () => {
  const base: OutcomeInput = {
    value: 'REVIEW_BEFORE_SHIP', blockingFindings: [], degraded: false, degradedReasons: [], notScanned: [], sinceLastRun: null,
    warnings: [], rerunCommand: 'shipguard scan', reportMarkdown: '.shipguard/reports/latest.md',
  }

  it('fix_warning is a declared step kind', () => {
    expect(NEXT_STEP_KINDS).toContain('fix_warning')
  })

  it('one step per agent-fixable warning occurrence, with its fix text and a note to fix the code, not ignore it', () => {
    const steps = buildNextSteps({
      ...base,
      fixableWarnings: [finding(), finding({ line: 40 }), finding({ id: 'made_up_other', file: 'b.ts', title: 'Other', fix: 'Remove the line.' })],
    })
    const fw = steps.filter((s) => s.kind === 'fix_warning')
    expect(fw).toHaveLength(2) // two matches of one rule in one file share one occurrence key
    expect(fw[0]).toMatchObject({ findingId: 'made_up_warning', file: 'a.ts', blocking: false, safe: false, command: null, fix: 'Set the option to true.' })
    expect(fw[0].occurrence).toMatch(/^[0-9a-f]{12}$/)
    for (const s of fw) expect(String(s.note)).toMatch(/Do not add an ignore comment/i)
    expect(String(fw[0].note)).toMatch(/shipguard ignore/)
  })

  it('comes after any blocking fix step, before the review and re-run steps, and never blocks', () => {
    const steps = buildNextSteps({
      ...base, value: 'DO_NOT_SHIP', blockingFindings: [finding({ id: 'made_up_blocker', blocking: true })], fixableWarnings: [finding()],
    })
    expect(steps.map((s) => s.kind)).toEqual(['fix', 'fix_warning', 'rerun'])
    expect(steps[1].blocking).toBe(false)
  })

  it('no warnings, no step; the steps of an input without the field are unchanged', () => {
    expect(buildNextSteps(base).some((s) => s.kind === 'fix_warning')).toBe(false)
    expect(buildNextSteps({ ...base, fixableWarnings: [] })).toEqual(buildNextSteps(base))
  })

  it('does not change the agent action: warnings never turn a proceed into a fix_and_rerun or a stop', () => {
    const steps = buildNextSteps({ ...base, fixableWarnings: [finding()] })
    expect(decideAgentAction({ value: 'REVIEW_BEFORE_SHIP', blockingCount: 0, degraded: false, steps, sinceLastRun: null })).toBe('proceed')
  })
})
