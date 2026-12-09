/**
 * WP-01 seam: SHIPGUARD_OFF is never silent (plan v9 section 5.1 "SHIPGUARD_OFF visibility test", edge 61).
 * `SHIPGUARD_OFF=packages` prints the off line on scan, gate and the git pre-push path, and `modules.off` lists it in
 * the JSON. (The receipt records it from 0.15.2, WP-35.)
 */
import { afterEach, describe, it, expect } from 'vitest'
import { MODULE_IDS, REGISTRY, offLines, parseShipguardOff, planModules, settleModules } from '../../src/modules/index.js'
import { runGate } from '../../src/commands/gate.js'
import { SECRET_MARKER, claudeInput, cleanup, commitFile, git, mkDeps, mkRepo } from '../gate/gate-fixtures.js'

describe('SHIPGUARD_OFF parsing', () => {
  it('splits on commas, trims, lower-cases and drops repeats', () => {
    expect(parseShipguardOff(' Packages , receipts,packages ')).toEqual({ ids: ['packages', 'receipts'], unknown: [] })
    expect(parseShipguardOff(undefined)).toEqual({ ids: [], unknown: [] })
    expect(parseShipguardOff('')).toEqual({ ids: [], unknown: [] })
  })

  it('names an unknown module instead of ignoring it silently, and neutralises odd characters', () => {
    expect(parseShipguardOff('packges,\u001b[31mx')).toEqual({ ids: [], unknown: ['packges', '??31mx'] })
    const lines = offLines(planModules({ env: { SHIPGUARD_OFF: 'packges' } }))
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain('"packges"')
    expect(lines[0]).toContain(MODULE_IDS.join(', '))
  })
})

describe('the off line and modules.off (scan)', () => {
  it('a run with SHIPGUARD_OFF=receipts prints one line naming it and lists it in the JSON report, even though it is a stub', () => {
    // Stubs only: a module built since the seam is on and would be listed in `on`.
    const plan = planModules({ env: { SHIPGUARD_OFF: 'receipts' }, registry: REGISTRY.filter((m) => !m.built) })
    expect(offLines(plan)).toEqual([
      'ShipGuard: modules switched off by SHIPGUARD_OFF: receipts. This result does not include their checks.',
    ])
    expect(settleModules(plan, undefined).report()).toEqual({ on: [], off: [{ id: 'receipts', reason: 'SHIPGUARD_OFF' }] })
  })

  it('no SHIPGUARD_OFF: no line, and the only thing reported is the Pro module that has no switch rule served', () => {
    const plan = planModules({ env: {} })
    expect(offLines(plan)).toEqual([])
    expect(settleModules(plan, undefined).report()).toEqual({
      on: ['agent-file-keys', 'free-agent-checks', 'packages'],
      off: [{ id: 'agent-inventory', reason: 'NO_SWITCH_RULE' }],
    })
  })

  it('every module can be switched off at once, and each is listed', () => {
    const plan = planModules({ env: { SHIPGUARD_OFF: MODULE_IDS.join(',') } })
    expect(settleModules(plan, undefined).report()!.off).toHaveLength(MODULE_IDS.length)
  })
})

afterEach(cleanup)

const lastLine = (text: string): string => text.trimEnd().split('\n').pop() ?? ''

describe('the off line on the gate and the git pre-push path', () => {
  function pushStdin(main: string): string {
    const first = git(main, 'rev-parse', 'HEAD')
    commitFile(main, 'x.ts', 'export const x = 1\n')
    return `refs/heads/main ${git(main, 'rev-parse', 'HEAD')} refs/heads/main ${first}\n`
  }

  it('git pre-push, pass: the off line comes first and the gate contract line stays last', async () => {
    const main = mkRepo()
    const { deps, out } = mkDeps(main, pushStdin(main), {}, { SHIPGUARD_OFF: 'packages' })
    expect(await runGate({ host: 'git', hook: 'pre-push' }, deps)).toBe(0)
    expect(out.stderr.startsWith('ShipGuard: modules switched off by SHIPGUARD_OFF: packages.')).toBe(true)
    expect(lastLine(out.stderr)).toMatch(/^shipguard-gate: code=/)
  })

  it('git pre-push, block: a blocked push says it too (the off line cannot hide in a pass)', async () => {
    const main = mkRepo()
    const first = git(main, 'rev-parse', 'HEAD')
    commitFile(main, 'x.ts', `s = "${SECRET_MARKER}"\n`)
    const stdin = `refs/heads/main ${git(main, 'rev-parse', 'HEAD')} refs/heads/main ${first}\n`
    const { deps, out } = mkDeps(main, stdin, {}, { SHIPGUARD_OFF: 'packages, receipts' })
    expect(await runGate({ host: 'git', hook: 'pre-push' }, deps)).toBe(1)
    expect(out.stderr).toContain('modules switched off by SHIPGUARD_OFF: packages, receipts.')
    expect(out.stderr).toContain('SHIPGUARD BLOCKED:')
  })

  it('claude hook: the off line is in the answer the agent reads', async () => {
    const main = mkRepo()
    const { deps, out } = mkDeps(main, claudeInput('git push origin main', main), {}, { SHIPGUARD_OFF: 'packages' })
    expect(await runGate({ host: 'claude' }, deps)).toBe(0)
    expect(JSON.parse(out.stdout).hookSpecificOutput.additionalContext).toContain('modules switched off by SHIPGUARD_OFF: packages.')
  })

  it('without SHIPGUARD_OFF there is no off line', async () => {
    const main = mkRepo()
    const { deps, out } = mkDeps(main, pushStdin(main))
    expect(await runGate({ host: 'git', hook: 'pre-push' }, deps)).toBe(0)
    expect(out.stderr).not.toContain('SHIPGUARD_OFF')
  })

  it('a command the gate does not judge stays silent even with SHIPGUARD_OFF set', async () => {
    const main = mkRepo()
    const { deps, out } = mkDeps(main, claudeInput('git status', main), {}, { SHIPGUARD_OFF: 'packages' })
    expect(await runGate({ host: 'claude' }, deps)).toBe(0)
    expect(out.stdout + out.stderr).toBe('')
  })
})
