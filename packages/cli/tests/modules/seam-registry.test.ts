/**
 * WP-01 seam: the registry has one stub folder per planned module, and while every module is a stub the seam
 * does nothing (no token, no virtual file, no `modules` key, rule lists passed through untouched).
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect } from 'vitest'
import { MODULE_IDS, REGISTRY, planModules, requestFrameworks, settleModules, withoutModuleRules } from '../../src/modules/index.js'

const MODULES_DIR = join(__dirname, '..', '..', 'src', 'modules')

describe('module registry', () => {
  it('has exactly one entry per planned module id, in no particular order, no duplicates', () => {
    expect(REGISTRY.map((m) => m.id).sort()).toEqual([...MODULE_IDS].sort())
    expect(new Set(REGISTRY.map((m) => m.id)).size).toBe(REGISTRY.length)
  })

  it('has one stub folder per module, with an index file', () => {
    for (const id of MODULE_IDS) expect(existsSync(join(MODULES_DIR, id, 'index.ts')), id).toBe(true)
  })

  it('every module not yet built is a stub: not built, no token, no collector, no check, no command', () => {
    // Built modules (replace their stub file in their own WP) are listed here; their own tests cover them.
    const BUILT = ['agent-inventory']
    for (const m of REGISTRY.filter((x) => !BUILT.includes(x.id))) {
      expect(m.built, m.id).toBe(false)
      expect(m.token, m.id).toBeUndefined()
      expect(m.collect, m.id).toBeUndefined()
      expect(m.collectUserLevel, m.id).toBeUndefined()
      expect(m.run, m.id).toBeUndefined()
      expect(m.command, m.id).toBeUndefined()
    }
  })
})

describe('all stubs: the seam changes nothing', () => {
  it('plans no candidate, sends no token (the same frameworks array comes back), and reports nothing', async () => {
    const plan = planModules({ env: {}, registry: REGISTRY.filter((m) => !m.built) })
    expect(plan.candidates).toEqual([])
    const frameworks = ['nextjs', 'react']
    expect(requestFrameworks(plan, frameworks)).toBe(frameworks)
    const active = settleModules(plan, undefined)
    expect(await active.collect({ root: '/x', mode: 'full', files: [] })).toEqual([])
    expect(active.run([], {} as never)).toEqual([])
    expect(active.facts({ findings: [] })).toEqual([])
    expect(active.report()).toBeUndefined()
    expect(active.notices).toEqual([])
  })

  it('leaves a rule list untouched (same array) when no rule belongs to a module token', () => {
    const rules = [{ id: 'generic.secrets.a' }, { id: 'nextjs.auth.b' }]
    expect(withoutModuleRules(rules)).toBe(rules)
    expect(withoutModuleRules(undefined)).toBeUndefined()
  })
})
