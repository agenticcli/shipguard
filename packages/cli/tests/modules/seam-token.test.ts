/**
 * WP-01 seam: the module token handshake (plan v9 section 5.1, final judge must-fix 1).
 * (a) a module sends its token only when built in and not SHIPGUARD_OFF;
 * (b) with its switch rule in the verified rules the module is on; without it (or no verified bundle) it is off with one
 *     line in `modules.off`, never degraded, never a block;
 * (c) `sgmod-*` rules appear in no rule-count line;
 * (d) the request stays within 20 frameworks and 64 characters per token.
 */
import { describe, it, expect } from 'vitest'
import { planModules, requestFrameworks, settleModules, withoutModuleRules, type ScanModule } from '../../src/modules/index.js'
import { MAX_REQUEST_FRAMEWORKS, switchRuleId, tokenProblem, withTokens } from '../../src/modules/token.js'

const canary: ScanModule = { id: 'canary', built: true, token: 'sgmod-canary' }
const packages: ScanModule = { id: 'packages', built: true, token: 'sgmod-packages' }
const plain: ScanModule = { id: 'receipts', built: true }
const stubWithToken: ScanModule = { id: 'chat-logs', built: false, token: 'sgmod-chat-logs' }
const registry = [canary, packages, plain, stubWithToken]

describe('(a) the token is sent only when the module is built in and not switched off', () => {
  it('adds the token of every built, not-off module after the detected names', () => {
    const plan = planModules({ env: {}, registry })
    expect(requestFrameworks(plan, ['nextjs'])).toEqual(['nextjs', 'sgmod-canary', 'sgmod-packages'])
  })

  it('does not send the token of a stub, even one that names a token', () => {
    const plan = planModules({ env: {}, registry })
    expect(requestFrameworks(plan, ['generic'])).not.toContain('sgmod-chat-logs')
  })

  it('does not send the token of a module named in SHIPGUARD_OFF', () => {
    const plan = planModules({ env: { SHIPGUARD_OFF: 'canary' }, registry })
    expect(requestFrameworks(plan, ['nextjs'])).toEqual(['nextjs', 'sgmod-packages'])
  })

  it('sends no token for a module without one', () => {
    const plan = planModules({ env: {}, registry: [plain] })
    const fw = ['nextjs']
    expect(requestFrameworks(plan, fw)).toBe(fw)
  })
})

describe('(b) a module is on only when its switch rule is in the verified rules', () => {
  const plan = () => planModules({ env: {}, registry: [canary, packages, plain] })

  it('switch rule present: on', () => {
    const active = settleModules(plan(), [{ id: switchRuleId('sgmod-canary') }, { id: 'generic.secrets.x' }])
    expect(active.report()).toEqual({
      on: expect.arrayContaining(['canary', 'receipts']),
      off: [{ id: 'packages', reason: 'NO_SWITCH_RULE' }],
    })
  })

  it('switch rule absent: off with one NO_SWITCH_RULE entry, the module without a token stays on', () => {
    const active = settleModules(plan(), [{ id: 'generic.secrets.x' }])
    const report = active.report()!
    expect(report.on).toEqual(['receipts'])
    expect(report.off).toEqual([
      { id: 'canary', reason: 'NO_SWITCH_RULE' },
      { id: 'packages', reason: 'NO_SWITCH_RULE' },
    ])
  })

  it('no verified bundle (undefined rules): every token module is off, nothing throws', () => {
    const active = settleModules(plan(), undefined)
    expect(active.report()!.off.map((o) => o.reason)).toEqual(['NO_SWITCH_RULE', 'NO_SWITCH_RULE'])
  })

  it('a rule that only looks like a switch rule does not turn a module on', () => {
    const near = [{ id: 'sgmod-canary.switch.off' }, { id: 'generic.sgmod-canary.switch.on' }, { id: 'sgmod-canary2.switch.on' }]
    const active = settleModules(plan(), near)
    expect(active.report()!.off.find((o) => o.id === 'canary')?.reason).toBe('NO_SWITCH_RULE')
  })

  it('an off module is never a block: the module checks of an off module do not run', () => {
    let ran = 0
    const guarded: ScanModule = { id: 'packages', built: true, token: 'sgmod-packages', run: () => { ran++; return [] } }
    const active = settleModules(planModules({ env: {}, registry: [guarded] }), [])
    active.run([], {} as never)
    expect(ran).toBe(0)
  })

  it('a token the request could not carry (rejected) puts the module off as TOKEN_REJECTED', () => {
    const many = Array.from({ length: MAX_REQUEST_FRAMEWORKS }, (_, i) => `fw${i}`)
    const p = planModules({ env: {}, registry: [canary] })
    expect(requestFrameworks(p, many)).toEqual(many)
    expect(p.rejectedTokens).toEqual(['sgmod-canary'])
    expect(settleModules(p, [{ id: 'sgmod-canary.switch.on' }]).report()!.off).toEqual([{ id: 'canary', reason: 'TOKEN_REJECTED' }])
  })
})

describe('(c) sgmod-* rules appear in no rule-count line', () => {
  it('withoutModuleRules drops switch rules and list rules, keeps the rest in order', () => {
    const rules = [{ id: 'generic.a.b' }, { id: 'sgmod-canary.switch.on' }, { id: 'nextjs.c.d' }, { id: 'sgmod-k1fresh.list.3' }]
    expect(withoutModuleRules(rules)).toEqual([{ id: 'generic.a.b' }, { id: 'nextjs.c.d' }])
  })
})

describe('(d) the request stays within 20 frameworks and 64 characters per token', () => {
  it('never goes past 20 names; the tokens that do not fit are returned, not dropped silently', () => {
    const base = Array.from({ length: 18 }, (_, i) => `fw${i}`)
    const out = withTokens(base, ['sgmod-a', 'sgmod-b', 'sgmod-c'])
    expect(out.frameworks).toHaveLength(MAX_REQUEST_FRAMEWORKS)
    expect(out.sent).toEqual(['sgmod-a', 'sgmod-b'])
    expect(out.rejected).toEqual(['sgmod-c'])
  })

  it('refuses a token longer than 64 characters or not of the form sgmod-<name>', () => {
    expect(tokenProblem('sgmod-' + 'a'.repeat(58))).toBeNull() // exactly 64
    expect(tokenProblem('sgmod-' + 'a'.repeat(59))).not.toBeNull()
    for (const bad of ['canary', 'sgmod-', 'sgmod-Canary', 'sgmod-a.b', 'sgmod--a', 'sgmod-a b', '']) expect(tokenProblem(bad), bad).not.toBeNull()
    const out = withTokens(['nextjs'], ['sgmod-ok', 'bad token'])
    expect(out.frameworks).toEqual(['nextjs', 'sgmod-ok'])
    expect(out.rejected).toEqual(['bad token'])
  })

  it('a token already in the list is not added twice', () => {
    expect(withTokens(['sgmod-a'], ['sgmod-a']).frameworks).toEqual(['sgmod-a'])
  })
})

describe('what `modules` says (report)', () => {
  const core: ScanModule = { id: 'agent-file-keys', built: true }
  it('a built token-less module that is on, with nothing off: no `modules` key', () => {
    expect(settleModules(planModules({ env: {}, registry: [core] }), undefined).report()).toBeUndefined()
  })
  it('a token module without its switch rule: `modules.off` says so', () => {
    expect(settleModules(planModules({ env: {}, registry: [core, canary] }), undefined).report()).toEqual({
      on: ['agent-file-keys'],
      off: [{ id: 'canary', reason: 'NO_SWITCH_RULE' }],
    })
  })
})
