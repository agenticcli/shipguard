import { describe, it, expect } from 'vitest'
import { claudeStartMode, type ClaudeLayer, type ClaudeLayers } from '../../../src/modules/agent-card/mode.js'

const FILES = {
  managed: '/etc/claude-code/managed-settings.json',
  'project-local': '.claude/settings.local.json',
  project: '.claude/settings.json',
  user: '~/.claude/settings.json',
} as const

function layer(name: ClaudeLayer['layer'], settings: Record<string, unknown> | null, state: ClaudeLayer['state'] = 'ok'): ClaudeLayer {
  return { layer: name, file: FILES[name], state: settings === null && state === 'ok' ? 'missing' : state, settings: settings ?? {} }
}
const withMode = (name: ClaudeLayer['layer'], mode: string, extra: Record<string, unknown> = {}): ClaudeLayer =>
  layer(name, { permissions: { defaultMode: mode, ...extra } })

/** All four layers in precedence order, missing unless given. */
function stack(given: ClaudeLayer[]): ClaudeLayers {
  const order: ClaudeLayer['layer'][] = ['managed', 'project-local', 'project', 'user']
  return order.map((n) => given.find((g) => g.layer === n) ?? layer(n, null))
}

const start = (given: ClaudeLayer[], version: string | null) => claudeStartMode(stack(given), version)

describe('built-in start (nothing on disk sets a mode)', () => {
  it('2.1.300 stock: auto, from the built-in layer', () => {
    const r = start([], '2.1.300')
    expect(r.mode.value).toBe('auto')
    expect(r.mode.kind).toBe('starting')
    expect(r.mode.sources).toEqual([expect.objectContaining({ layer: 'built-in', file: null })])
    expect(r.mode.alternatives).toBeUndefined()
  })
  it('2.1.200 stock: default (auto does not exist yet)', () => {
    const r = start([], '2.1.200')
    expect(r.mode.value).toBe('default')
    expect(r.mode.alternatives).toBeUndefined()
  })
  it('2.1.250 stock: not known; both cases are listed, auto and default', () => {
    const r = start([], '2.1.250')
    expect(r.mode.value).toBeNull()
    const alt = r.mode.alternatives!
    expect(alt.map((a) => a.value).sort()).toEqual(['auto', 'default'])
    expect(alt.find((a) => a.value === 'auto')!.when).toMatch(/Pro, Max, Ultra or Team/)
    expect(alt.find((a) => a.value === 'default')!.when).toMatch(/otherwise/)
  })
  it('cut points hold at the edges', () => {
    expect(start([], '2.1.227').mode.value).toBe('default')
    expect(start([], '2.1.228').mode.value).toBeNull()
    expect(start([], '2.1.282').mode.value).toBeNull()
    expect(start([], '2.1.283').mode.value).toBe('auto')
  })
  it('unknown version: all cases printed with their version scopes', () => {
    const r = start([], null)
    expect(r.mode.value).toBeNull()
    const alt = r.mode.alternatives!
    const def = alt.filter((a) => a.value === 'default')
    const auto = alt.filter((a) => a.value === 'auto')
    expect(def.length).toBeGreaterThan(0)
    expect(auto.length).toBeGreaterThan(0)
    expect(def.some((a) => a.versionScope?.before === '2.1.228')).toBe(true)
    expect(auto.some((a) => a.versionScope?.from === '2.1.283')).toBe(true)
  })
  it('disableAutoMode in any file makes the built-in start default', () => {
    for (const where of ['managed', 'project', 'user', 'project-local'] as const) {
      const r = start([layer(where, { permissions: { disableAutoMode: 'disable' } })], '2.1.300')
      expect(r.mode.value, where).toBe('default')
      expect(r.mode.sources.some((s) => s.setting === 'permissions.disableAutoMode')).toBe(true)
    }
  })
  it('disableAutoMode written at the top of the file (the documented form) works like the permissions form', () => {
    for (const where of ['managed', 'project', 'user', 'project-local'] as const) {
      const r = start([layer(where, { disableAutoMode: 'disable' })], '2.1.300')
      expect(r.mode.value, where).toBe('default')
      expect(r.mode.sources.some((s) => s.setting === 'disableAutoMode' && s.layer === where)).toBe(true)
    }
    const configured = start([withMode('user', 'auto'), layer('managed', { disableAutoMode: 'disable' })], '2.1.300')
    expect(configured.mode.value).toBe('default')
  })
  it('a configured auto on a version before auto exists is Manual, one answer', () => {
    const r = start([withMode('user', 'auto')], '2.1.200')
    expect(r.mode.value).toBe('default')
    expect(r.mode.alternatives).toBeUndefined()
    // The version is unknown: the cut point decides each range.
    const alt = start([withMode('user', 'auto')], null).mode.alternatives!
    expect(alt.find((a) => a.value === 'default')!.versionScope).toEqual({ from: null, before: '2.1.228' })
    expect(alt.find((a) => a.value === 'auto')!.versionScope).toEqual({ from: '2.1.228', before: null })
  })
  it('disableAutoMode also turns a configured auto into Manual', () => {
    const r = start([withMode('user', 'auto'), layer('project', { permissions: { disableAutoMode: 'disable' } })], '2.1.300')
    expect(r.mode.value).toBe('default')
  })
})

describe('start mode matrix: every value in every file', () => {
  const plain = ['default', 'acceptEdits', 'plan', 'dontAsk'] as const
  for (const where of ['user', 'managed', 'project', 'project-local'] as const) {
    for (const v of plain) {
      for (const version of ['2.1.250', '2.1.300']) {
        it(`${where} ${v} on ${version} = ${v}`, () => {
          const r = start([withMode(where, v)], version)
          expect(r.mode.value).toBe(v)
          expect(r.mode.sources[0]).toMatchObject({ layer: where, setting: 'permissions.defaultMode', value: v })
        })
      }
    }
  }
  it('manual is the same as default', () => {
    expect(start([withMode('user', 'manual')], '2.1.300').mode.value).toBe('default')
  })

  it('user or managed auto = auto', () => {
    expect(start([withMode('user', 'auto')], '2.1.300').mode.value).toBe('auto')
    expect(start([withMode('managed', 'auto')], '2.1.250').mode.value).toBe('auto')
  })
  it('project or local auto is not taken: built-in on 2.1.300 (auto), both cases on 2.1.250', () => {
    for (const where of ['project', 'project-local'] as const) {
      const a = start([withMode(where, 'auto')], '2.1.300')
      expect(a.mode.value).toBe('auto')
      expect(a.mode.sources).toContainEqual(expect.objectContaining({ layer: 'built-in' }))
      const b = start([withMode(where, 'auto')], '2.1.250')
      expect(b.mode.value).toBeNull()
      expect(b.mode.alternatives!.map((x) => x.value).sort()).toEqual(['auto', 'default'])
    }
  })
  it('user or managed bypassPermissions = bypassPermissions', () => {
    for (const version of ['2.1.250', '2.1.300']) {
      expect(start([withMode('user', 'bypassPermissions')], version).mode.value).toBe('bypassPermissions')
      expect(start([withMode('managed', 'bypassPermissions')], version).mode.value).toBe('bypassPermissions')
    }
  })
  it('project bypassPermissions: applies on 2.1.250, is ignored (Manual) on 2.1.300', () => {
    for (const where of ['project', 'project-local'] as const) {
      expect(start([withMode(where, 'bypassPermissions')], '2.1.250').mode.value).toBe('bypassPermissions')
      const r = start([withMode(where, 'bypassPermissions')], '2.1.300')
      expect(r.mode.value).toBe('default')
      expect(r.mode.sources).toContainEqual(expect.objectContaining({ layer: where, value: 'bypassPermissions', ignored: true }))
    }
  })
  it('a project bypass value: taken before 2.1.257, ignored from it, both cases when the version is unknown', () => {
    const p = [withMode('project', 'bypassPermissions')]
    expect(start(p, '2.1.200').mode.value).toBe('bypassPermissions')
    const b = start(p, '2.1.300')
    expect(b.mode.value).toBe('default')
    expect(b.mode.sources.find((s) => s.layer === 'project')!.ignored).toBe(true)
    const c = start(p, null)
    expect(c.mode.value).toBeNull()
    const alt = c.mode.alternatives!
    expect(alt.map((a) => a.value).sort()).toEqual(['bypassPermissions', 'default'])
    expect(alt.find((a) => a.value === 'bypassPermissions')!.versionScope).toEqual({ from: null, before: '2.1.257' })
    expect(alt.find((a) => a.value === 'default')!.versionScope).toEqual({ from: '2.1.257', before: null })
  })
  it('the 2.1.257 edge', () => {
    const p = [withMode('project', 'bypassPermissions')]
    expect(start(p, '2.1.256').mode.value).toBe('bypassPermissions')
    expect(start(p, '2.1.257').mode.value).toBe('default')
  })
  it('an ignored project bypass lets a lower file win', () => {
    const r = start([withMode('project', 'bypassPermissions'), withMode('user', 'plan')], '2.1.300')
    expect(r.mode.value).toBe('plan')
    expect(r.mode.sources.map((s) => s.layer)).toEqual(['project', 'user'])
    expect(r.mode.sources[0]!.ignored).toBe(true)
  })
  it('managed beats project beats user; local beats project', () => {
    expect(start([withMode('managed', 'dontAsk'), withMode('project', 'plan'), withMode('user', 'acceptEdits')], '2.1.300').mode.value).toBe('dontAsk')
    expect(start([withMode('project', 'plan'), withMode('user', 'acceptEdits')], '2.1.300').mode.value).toBe('plan')
    expect(start([withMode('project-local', 'dontAsk'), withMode('project', 'plan')], '2.1.300').mode.value).toBe('dontAsk')
    expect(start([withMode('user', 'acceptEdits')], '2.1.300').mode.value).toBe('acceptEdits')
  })
  it('a project auto before 2.1.257 may or may not have applied: the lower file is only one of two cases', () => {
    const r = start([withMode('project', 'auto'), withMode('user', 'plan')], '2.1.250')
    expect(r.mode.value).toBeNull()
    expect(r.mode.alternatives!.map((a) => a.value).sort()).toEqual(['auto', 'plan'])
    expect(start([withMode('project', 'auto'), withMode('user', 'plan')], '2.1.300').mode.value).toBe('plan')
  })
  it('a bypass value with disableBypassPermissionsMode on disk is one answer: Manual, with both settings listed', () => {
    for (const where of ['managed', 'user'] as const) {
      const r = start([withMode(where, 'bypassPermissions', { disableBypassPermissionsMode: 'disable' })], '2.1.300')
      expect(r.mode.value, where).toBe('default')
      expect(r.mode.alternatives).toBeUndefined()
      expect(r.mode.sources.map((s) => s.setting)).toEqual(expect.arrayContaining(['permissions.defaultMode', 'permissions.disableBypassPermissionsMode']))
    }
    expect(start([withMode('user', 'bypassPermissions', { disableBypassPermissionsMode: 'disable' })], null).mode.value).toBe('default')
  })
})

describe('files that cannot be trusted', () => {
  it('an unreadable layer makes the mode unknown instead of guessing', () => {
    const r = start([layer('project', null, 'unreadable'), withMode('user', 'plan')], '2.1.300')
    expect(r.mode.value).toBeNull()
    expect(r.mode.alternatives!.map((a) => a.value)).toEqual(['plan'])
    expect(r.notes.join(' ')).toMatch(/could not be read/)
  })
  it('a missing layer is simply skipped', () => {
    expect(start([withMode('user', 'plan')], '2.1.300').mode.value).toBe('plan')
  })
  it('an unknown mode word leaves the mode unknown and is listed as the reason', () => {
    const r = start([withMode('user', 'whatever')], '2.1.300')
    expect(r.mode.value).toBeNull()
    expect(r.mode.sources).toContainEqual(expect.objectContaining({ layer: 'user', setting: 'permissions.defaultMode', value: 'whatever' }))
    expect(r.notes.join(' ')).toMatch(/not a mode we know/)
  })
  it('an unknown mode word above a known one still leaves the mode unknown', () => {
    expect(start([withMode('project', 'whatever'), withMode('user', 'plan')], '2.1.300').mode.value).toBeNull()
  })
  it('an unknown mode word below the file that decides changes nothing', () => {
    expect(start([withMode('project', 'plan'), withMode('user', 'whatever')], '2.1.300').mode.value).toBe('plan')
  })
  it('a mode that is not text counts as an unknown word', () => {
    expect(start([layer('user', { permissions: { defaultMode: 7 } })], '2.1.300').mode.value).toBeNull()
  })
  it('a non-object permissions block is ignored', () => {
    expect(start([layer('user', { permissions: 'oops' })], '2.1.300').mode.value).toBe('auto')
  })
})

describe('notes', () => {
  it('launch flags are not on disk', () => {
    expect(start([], '2.1.300').notes.join(' ')).toMatch(/launch flags/i)
  })
  it('claude -p starts in default from 2.1.302 (a note, not a mode)', () => {
    expect(start([], '2.1.302').notes.join(' ')).toMatch(/-p/)
    expect(start([], '2.1.301').notes.join(' ')).not.toMatch(/-p/)
  })
})
