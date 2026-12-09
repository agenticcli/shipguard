/**
 * WP-01 seam: the registry has one stub folder per planned module, and while every module is a stub the seam
 * does nothing (no token, no virtual file, no `modules` key, rule lists passed through untouched).
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect } from 'vitest'
import { MODULE_IDS, REGISTRY, planModules, requestFrameworks, settleModules, withoutModuleRules } from '../../src/modules/index.js'

const MODULES_DIR = join(__dirname, '..', '..', 'src', 'modules')
/** Modules a WP has built since the seam (each switched on only by its token). The seam tests below look at the rest. */
const BUILT = ['agent-file-keys', 'free-agent-checks', 'agent-inventory', 'packages']
const STUBS = REGISTRY.filter((m) => !BUILT.includes(m.id))

describe('module registry', () => {
  it('has exactly one entry per planned module id, in no particular order, no duplicates', () => {
    expect(REGISTRY.map((m) => m.id).sort()).toEqual([...MODULE_IDS].sort())
    expect(new Set(REGISTRY.map((m) => m.id)).size).toBe(REGISTRY.length)
  })

  it('has one stub folder per module, with an index file', () => {
    for (const id of MODULE_IDS) expect(existsSync(join(MODULES_DIR, id, 'index.ts')), id).toBe(true)
  })

  it('every module is a stub today unless listed as built: not built, no token, no collector, no check, no command', () => {
    expect(REGISTRY.filter((m) => m.built).map((m) => m.id)).toEqual(BUILT)
    for (const m of STUBS) {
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
    const plan = planModules({ env: {}, registry: STUBS })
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
