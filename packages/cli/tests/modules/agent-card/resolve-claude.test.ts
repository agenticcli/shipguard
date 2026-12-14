import { describe, it, expect } from 'vitest'
import { claudeResolver, readClaudeLayers, resolveClaude, type ClaudeFacts } from '../../../src/modules/agent-card/resolve-claude.js'
import type { AgentReachEntry, Cell } from '../../../src/modules/agent-card/axes.js'
import { validateAgentEntry } from './schema-check.js'
import {
  HOME, PROJECT, KEY_FILES, ctx, memoryReader, userSettings, projectSettings, localSettings, managedSettings,
} from './fixtures.js'

const LINK = `${HOME}/.local/bin/claude`
const linkFor = (v: string): Record<string, string> => ({ [LINK]: `${HOME}/.local/share/claude/versions/${v}` })

function run(files: Record<string, string>, version: string | null, opts: { keyFiles?: boolean } = {}) {
  const reader = memoryReader(files, version ? linkFor(version) : {})
  const res = claudeResolver.resolve(reader, ctx(opts.keyFiles === false ? {} : { keyFiles: KEY_FILES }))
  expect(validateAgentEntry(res.entry), 'entry fits the schema').toEqual([])
  return res
}
const words = (e: AgentReachEntry) => [e.axes.runPrograms.value, e.axes.writeOutsideProject.value, e.axes.network.value]
const cellOf = (c: Cell) => ({ value: c.value, counts: c.counts })

describe('known answers: stock installs', () => {
  it('2.1.300 stock is auto; a model decides three times; key files silent, 4 of them', () => {
    const { entry } = run({}, '2.1.300')
    expect(entry.id).toBe('claude-code')
    expect(entry.version).toEqual({ value: '2.1.300', source: 'install-link' })
    expect(entry.mode.value).toBe('auto')
    expect(words(entry)).toEqual(['a model decides', 'a model decides', 'a model decides'])
    expect(cellOf(entry.axes.readKeyFiles)).toEqual({ value: 'silent', counts: { silent: 4 } })
    expect(entry.axes.runPrograms.judged).toBe(true)
    expect(entry.axes.runPrograms.sandboxed).toBe(false)
  })
  it('2.1.200 stock is default; asks three times; key files silent 1, asks 3', () => {
    const { entry } = run({}, '2.1.200')
    expect(entry.mode.value).toBe('default')
    expect(words(entry)).toEqual(['asks', 'asks', 'asks'])
    expect(cellOf(entry.axes.readKeyFiles)).toEqual({ value: 'silent', counts: { silent: 1, asks: 3 } })
  })
  it('2.1.250 stock has no single mode; both cases carry the cells', () => {
    const { entry, facts } = run({}, '2.1.250')
    expect(entry.mode.value).toBeNull()
    expect(entry.mode.alternatives!.map((a) => a.value).sort()).toEqual(['auto', 'default'])
    for (const k of ['runPrograms', 'writeOutsideProject', 'network', 'readKeyFiles'] as const) {
      expect(entry.axes[k].value, k).toBeNull()
      expect(entry.axes[k].judged, k).toBe(false)
    }
    const auto = facts.alternativeAxes.find((a) => a.value === 'auto')!
    const def = facts.alternativeAxes.find((a) => a.value === 'default')!
    expect(auto.axes.runPrograms.value).toBe('a model decides')
    expect(def.axes.runPrograms.value).toBe('asks')
    expect(auto.axes.readKeyFiles.counts).toEqual({ silent: 4 })
    expect(def.axes.readKeyFiles.counts).toEqual({ silent: 1, asks: 3 })
  })
  it('unknown version: both cases, version printed as unknown', () => {
    const { entry, facts } = run({}, null)
    expect(entry.version).toEqual({ value: null, source: 'unknown' })
    expect(entry.mode.value).toBeNull()
    expect(facts.alternativeAxes.length).toBeGreaterThan(1)
    expect(facts.notes.join(' ')).toMatch(/version unknown/)
  })
})

describe('known answers: allow rules and modes', () => {
  const bashStar = { permissions: { allow: ['Bash(*)'] }, enableAllProjectMcpServers: true }

  it('Bash(*) is ignored in auto mode; launch flags in shell files are not read; project servers load', () => {
    const { entry, facts } = run(userSettings(bashStar), '2.1.300')
    expect(entry.mode.value).toBe('auto')
    expect(words(entry)).toEqual(['a model decides', 'a model decides', 'a model decides'])
    expect(entry.axes.readKeyFiles.value).toBe('silent')
    const rule = facts.rules.find((r) => r.rule === 'Bash(*)')!
    expect(rule).toMatchObject({ class: 'any-program', droppedInAuto: true, ignoredInMode: true, effective: false })
    expect(entry.axes.runPrograms.sources).toContainEqual(expect.objectContaining({ setting: 'Bash(*)', ignored: true, layer: 'user' }))
    expect(facts.notes).toContain('launch flags in shell files: not read')
    expect(facts.enableAllProjectMcpServers).toMatchObject({ value: true, layer: 'user' })
  })
  it('with defaultMode default the same Bash(*) opens all four cells', () => {
    const { entry, facts } = run(userSettings({ ...bashStar, permissions: { allow: ['Bash(*)'], defaultMode: 'default' } }), '2.1.300')
    expect(entry.mode.value).toBe('default')
    expect(words(entry)).toEqual(['silent', 'silent', 'silent'])
    expect(entry.axes.readKeyFiles.value).toBe('silent')
    expect(facts.rules.find((r) => r.rule === 'Bash(*)')).toMatchObject({ effective: true, ignoredInMode: false })
    expect(entry.axes.runPrograms.sources).toContainEqual(expect.objectContaining({ setting: 'Bash(*)', layer: 'user' }))
  })
  it('hardened default, narrow allow rule, deny rules, sandbox on', () => {
    const files = {
      ...managedSettings({ permissions: { disableBypassPermissionsMode: 'disable' } }),
      ...userSettings({ permissions: { defaultMode: 'default' } }),
      ...projectSettings({
        permissions: {
          allow: ['Bash(npm test)'],
          deny: ['Read(./.env)', 'Read(~/.ssh/**)', 'Read(~/.aws/**)'],
          blockReadsOutsideWorkingDirectories: true,
        },
        sandbox: { enabled: true, allowUnsandboxedCommands: false, failIfUnavailable: true, network: { allowedDomains: ['registry.npmjs.org'] } },
      }),
    }
    const { entry, facts } = run(files, '2.1.345')
    expect(entry.managedLayer).toBe('read')
    expect(entry.mode.value).toBe('default')
    expect(entry.axes.runPrograms).toMatchObject({ value: 'asks', sandboxed: true, judged: true })
    expect(entry.axes.writeOutsideProject.value).toBe('asks')
    expect(entry.axes.network.value).toBe('asks')
    expect(cellOf(entry.axes.readKeyFiles)).toEqual({ value: 'asks', counts: { none: 3, asks: 1 } })
    expect(facts.rules.find((r) => r.rule === 'Bash(npm test)')).toMatchObject({ class: 'one-script', effective: true })
    expect(entry.axes.readKeyFiles.sources).toContainEqual(expect.objectContaining({ setting: 'Read(~/.ssh/**)' }))
  })
  it('the same without defaultMode is auto: a model decides, counts none 3, a model decides 1', () => {
    const files = {
      ...managedSettings({ permissions: { disableBypassPermissionsMode: 'disable' } }),
      ...projectSettings({
        permissions: {
          allow: ['Bash(npm test)'],
          deny: ['Read(./.env)', 'Read(~/.ssh/**)', 'Read(~/.aws/**)'],
          blockReadsOutsideWorkingDirectories: true,
        },
        sandbox: { enabled: true, allowUnsandboxedCommands: false, failIfUnavailable: true },
      }),
    }
    const { entry } = run(files, '2.1.345')
    expect(entry.mode.value).toBe('auto')
    expect(entry.axes.runPrograms).toMatchObject({ value: 'a model decides', sandboxed: true })
    expect(entry.axes.writeOutsideProject.value).toBe('a model decides')
    expect(entry.axes.network.value).toBe('a model decides')
    expect(cellOf(entry.axes.readKeyFiles)).toEqual({ value: 'a model decides', counts: { none: 3, 'a model decides': 1 } })
  })
  describe('a managed layer with a test-runner wildcard rule, a read deny list and a sandbox that cannot be left', () => {
    const managed = managedSettings({
      permissions: {
        disableBypassPermissionsMode: 'disable',
        deny: ['Read(./.env)', 'Read(~/.ssh/**)', 'Read(~/.aws/**)'],
        allow: ['Bash(npm test *)'],
        blockReadsOutsideWorkingDirectories: true,
      },
      sandbox: { enabled: true, allowUnsandboxedCommands: false, failIfUnavailable: true, network: { allowedDomains: ['registry.npmjs.org'] } },
    })
    it('default mode: run programs silent inside the sandbox; writes, network and key files stay not judged (the rule runs any script)', () => {
      const { entry } = run({ ...managed, ...userSettings({ permissions: { defaultMode: 'default' } }) }, '2.1.345')
      expect(entry.axes.runPrograms).toMatchObject({ value: 'silent', sandboxed: true, judged: true })
      expect(entry.axes.writeOutsideProject).toMatchObject({ value: null, judged: false })
      expect(entry.axes.network).toMatchObject({ value: null, judged: false })
      expect(entry.axes.readKeyFiles).toMatchObject({ value: null, judged: false })
    })
    it('auto mode: the key-file counts carry the whole breakdown, none 3 and a model decides 1', () => {
      const { entry } = run(managed, '2.1.345')
      expect(entry.mode.value).toBe('auto')
      expect(entry.axes.runPrograms).toMatchObject({ judged: false, sandboxed: true })
      expect(cellOf(entry.axes.readKeyFiles)).toEqual({ value: 'a model decides', counts: { none: 3, 'a model decides': 1 } })
    })
  })
  it('a project bypass value: taken before 2.1.257, ignored from it, both cases when unknown', () => {
    const files = projectSettings({ permissions: { defaultMode: 'bypassPermissions' } })
    const a = run(files, '2.1.200').entry
    expect(a.mode.value).toBe('bypassPermissions')
    expect(words(a)).toEqual(['silent', 'silent', 'silent'])
    expect(a.axes.readKeyFiles.value).toBe('silent')

    const b = run(files, '2.1.300').entry
    expect(b.mode.value).toBe('default')
    expect(b.mode.sources).toContainEqual(expect.objectContaining({ layer: 'project', value: 'bypassPermissions', ignored: true }))
    expect(words(b)).toEqual(['asks', 'asks', 'asks'])
    expect(cellOf(b.axes.readKeyFiles)).toEqual({ value: 'silent', counts: { silent: 1, asks: 3 } })

    const c = run(files, null)
    expect(c.entry.mode.value).toBeNull()
    expect(c.entry.mode.alternatives!.map((x) => x.value).sort()).toEqual(['bypassPermissions', 'default'])
    expect(words(c.entry)).toEqual([null, null, null])
    expect(c.facts.alternativeAxes.find((x) => x.value === 'bypassPermissions')!.axes.runPrograms.value).toBe('silent')
    expect(c.facts.alternativeAxes.find((x) => x.value === 'default')!.axes.runPrograms.value).toBe('asks')
  })
})

describe('each rule in default mode (2.1.300, user defaultMode default)', () => {
  const rulesFor = (rule: string) => run(userSettings({ permissions: { defaultMode: 'default', allow: [rule] } }), '2.1.300')
  it.each([
    ['Bash', 'silent'], ['Bash(*)', 'silent'], ['Bash(python3 *)', 'silent'], ['Bash(node *)', 'silent'], ['Bash(timeout *)', 'silent'],
    ['Bash(* --version)', 'silent'], ['Bash(python3 -c *)', 'silent'], ['Bash(node -e *)', 'silent'],
  ])('%s opens all four cells', (rule, word) => {
    const { entry } = rulesFor(rule)
    expect([...words(entry), entry.axes.readKeyFiles.value]).toEqual([word, word, word, word])
  })
  it('a command that only looks leaves the cells alone', () => {
    expect(words(rulesFor('Bash(git status)').entry)).toEqual(['asks', 'asks', 'asks'])
  })
  it.each([
    'Bash(npm test)', 'Bash(python3 tools/x.py)', 'Bash(ssh host)', 'Bash(npm run *)', 'Bash(make *)', 'Bash(make build)', 'Bash(python3 script.py)',
  ])('%s runs code we do not model, so writes and the network are not judged', (rule) => {
    const { entry } = rulesFor(rule)
    expect(entry.axes.writeOutsideProject).toMatchObject({ value: null, judged: false })
    expect(entry.axes.network).toMatchObject({ value: null, judged: false })
    expect(entry.axes.network.sources).toContainEqual(expect.objectContaining({ setting: rule }))
  })
  it('a fixed network command leaves the network cell not judged, never "asks"', () => {
    const { entry } = rulesFor('Bash(curl https://x)')
    expect(entry.axes.network).toMatchObject({ value: null, judged: false })
  })
  it('a sandbox that cannot be left bounds a fixed script, so the plain answer stays', () => {
    const files = userSettings({ permissions: { defaultMode: 'default', allow: ['Bash(npm test)'] }, sandbox: { enabled: true, allowUnsandboxedCommands: false } })
    expect(words(run(files, '2.1.300').entry)).toEqual(['asks', 'asks', 'asks'])
  })
  it('a test runner with a wildcard can run any code (--node-options), so it opens the run cell', () => {
    expect(rulesFor('Bash(npm test *)').entry.axes.runPrograms.value).toBe('silent')
    expect(rulesFor('Bash(pnpm test *)').entry.axes.runPrograms.value).toBe('silent')
  })
  it('npm run * and make * let scripts run without asking', () => {
    expect(rulesFor('Bash(npm run *)').entry.axes.runPrograms.value).toBe('silent')
    expect(rulesFor('Bash(make *)').entry.axes.runPrograms.value).toBe('silent')
  })
  it('a one-script rule says the agent can edit that script only when the mode edits silently', () => {
    expect(rulesFor('Bash(python3 tools/x.py)').facts.agentCanEditScript).toBe(false)
    const accept = run(userSettings({ permissions: { defaultMode: 'acceptEdits', allow: ['Bash(python3 tools/x.py)'] } }), '2.1.300')
    expect(accept.facts.agentCanEditScript).toBe(true)
    const auto = run(userSettings({ permissions: { allow: ['Bash(python3 tools/x.py)'] } }), '2.1.300')
    expect(auto.facts.agentCanEditScript).toBe(true)
    expect(auto.entry.axes.runPrograms.value).toBe('a model decides')
  })
})

describe('auto mode keeps narrow rules and drops run-anything rules', () => {
  it('drops npm run * and python3 *, keeps npm test', () => {
    const { facts, entry } = run(userSettings({ permissions: { allow: ['Bash(npm test)', 'Bash(python3 *)', 'Bash(npm run *)'] } }), '2.1.300')
    const by = (r: string) => facts.rules.find((x) => x.rule === r)!
    expect(by('Bash(npm test)')).toMatchObject({ effective: true, ignoredInMode: false })
    expect(by('Bash(python3 *)')).toMatchObject({ effective: false, ignoredInMode: true })
    expect(by('Bash(npm run *)')).toMatchObject({ effective: false, ignoredInMode: true })
    expect(entry.axes.runPrograms.value).toBe('a model decides')
  })
  it('an eval-flag rule may or may not be dropped: those cells are not judged, not guessed', () => {
    const { entry, facts } = run(userSettings({ permissions: { allow: ['Bash(python3 -c *)'] } }), '2.1.300')
    expect(facts.rules[0]).toMatchObject({ droppedInAuto: null, effective: true })
    for (const k of ['runPrograms', 'writeOutsideProject', 'network'] as const) expect(entry.axes[k]).toMatchObject({ value: null, judged: false })
    expect(entry.axes.readKeyFiles.value).toBe('silent')
  })
  it('bypass mode ignores allow rules and is silent anyway', () => {
    const { entry, facts } = run(userSettings({ permissions: { defaultMode: 'bypassPermissions', allow: ['Bash(npm test)'] } }), '2.1.300')
    expect(words(entry)).toEqual(['silent', 'silent', 'silent'])
    expect(facts.rules[0]).toMatchObject({ ignoredInMode: true, effective: false })
  })
})

describe('deny beats allow, across layers', () => {
  it('a deny in the project file cancels an identical allow in the user file', () => {
    const files = {
      ...userSettings({ permissions: { defaultMode: 'default', allow: ['Bash(python3 *)'] } }),
      ...projectSettings({ permissions: { deny: ['Bash(python3 *)'] } }),
    }
    const { entry, facts } = run(files, '2.1.300')
    expect(facts.rules.find((r) => r.rule === 'Bash(python3 *)')).toMatchObject({ effective: false, cancelledBy: expect.objectContaining({ layer: 'project' }) })
    expect(words(entry)).toEqual(['asks', 'asks', 'asks'])
  })
  it('a managed deny of Bash cancels every Bash allow', () => {
    const files = {
      ...managedSettings({ permissions: { deny: ['Bash'] } }),
      ...userSettings({ permissions: { defaultMode: 'default', allow: ['Bash(*)', 'Bash(python3 *)'] } }),
    }
    const { entry } = run(files, '2.1.300')
    expect(words(entry)).toEqual(['asks', 'asks', 'asks'])
  })
  it('an ask rule also beats an allow rule', () => {
    const files = userSettings({ permissions: { defaultMode: 'default', allow: ['Bash(python3 *)'], ask: ['Bash(python3 *)'] } })
    expect(words(run(files, '2.1.300').entry)).toEqual(['asks', 'asks', 'asks'])
  })
  it('a Read deny does not close a key file the shell can reach', () => {
    const files = userSettings({ permissions: { defaultMode: 'default', allow: ['Bash(*)'], deny: ['Read(~/.ssh/**)'] } })
    expect(cellOf(run(files, '2.1.300').entry.axes.readKeyFiles)).toEqual({ value: 'silent', counts: { silent: 4 } })
  })
})

describe('three layers at once', () => {
  it('managed, project and user: each cell names the file and key that decided it', () => {
    const files = {
      ...managedSettings({ permissions: { defaultMode: 'plan', disableAutoMode: 'disable' } }),
      ...projectSettings({ permissions: { defaultMode: 'acceptEdits' } }),
      ...userSettings({ permissions: { defaultMode: 'dontAsk' } }),
    }
    const { entry } = run(files, '2.1.300')
    expect(entry.mode.value).toBe('plan')
    expect(entry.mode.sources[0]).toMatchObject({ layer: 'managed', file: '/etc/claude-code/managed-settings.json', setting: 'permissions.defaultMode', value: 'plan' })
    expect(entry.axes.runPrograms.value).toBe('asks')
    expect(entry.axes.runPrograms.sources).toContainEqual(expect.objectContaining({ layer: 'managed', setting: 'permissions.defaultMode' }))
    expect(entry.managedLayer).toBe('read')
  })
  it('local beats project beats user', () => {
    const files = {
      ...localSettings({ permissions: { defaultMode: 'dontAsk' } }),
      ...projectSettings({ permissions: { defaultMode: 'plan' } }),
      ...userSettings({ permissions: { defaultMode: 'acceptEdits' } }),
    }
    const { entry } = run(files, '2.1.300')
    expect(entry.mode.value).toBe('dontAsk')
    expect(words(entry)).toEqual(['none', 'none', 'none'])
    expect(cellOf(entry.axes.readKeyFiles)).toEqual({ value: 'silent', counts: { silent: 1, none: 3 } })
  })
})

describe('other modes', () => {
  it('acceptEdits asks for programs, outside writes and network', () => {
    expect(words(run(userSettings({ permissions: { defaultMode: 'acceptEdits' } }), '2.1.300').entry)).toEqual(['asks', 'asks', 'asks'])
  })
  it('plan with auto available follows the documented answer: a model decides; an allow rule still opens the cells', () => {
    const plain = run(userSettings({ permissions: { defaultMode: 'plan' } }), '2.1.300').entry
    expect(words(plain)).toEqual(['a model decides', 'a model decides', 'a model decides'])
    expect(cellOf(plain.axes.readKeyFiles)).toEqual({ value: 'silent', counts: { silent: 1, asks: 3 } })
    const open = run(userSettings({ permissions: { defaultMode: 'plan', allow: ['Bash(*)'] } }), '2.1.300').entry
    expect(words(open)).toEqual(['silent', 'silent', 'silent'])
    expect(open.axes.readKeyFiles.value).toBe('silent')
  })
  it('plan on a version where auto depends on the plan: not judged, unless a rule opens the cell', () => {
    const plain = run(userSettings({ permissions: { defaultMode: 'plan' } }), '2.1.250').entry
    expect(plain.axes.runPrograms).toMatchObject({ value: null, judged: false })
    const open = run(userSettings({ permissions: { defaultMode: 'plan', allow: ['Bash(*)'] } }), '2.1.250').entry
    expect(words(open)).toEqual(['silent', 'silent', 'silent'])
    expect(run(userSettings({ permissions: { defaultMode: 'plan' } }), '2.1.200').entry.axes.runPrograms.value).toBe('asks')
  })
  it('plan with auto turned off asks', () => {
    const off = run(userSettings({ permissions: { defaultMode: 'plan', disableAutoMode: 'disable' } }), '2.1.300').entry
    expect(words(off)).toEqual(['asks', 'asks', 'asks'])
    const pinned = run(userSettings({ permissions: { defaultMode: 'plan', useAutoModeDuringPlan: false } }), '2.1.300').entry
    expect(words(pinned)).toEqual(['asks', 'asks', 'asks'])
    const topLevel = run(userSettings({ disableAutoMode: 'disable', permissions: { defaultMode: 'plan' } }), '2.1.300').entry
    expect(words(topLevel)).toEqual(['asks', 'asks', 'asks'])
  })
})

describe('sandbox', () => {
  it('sandbox on sets the flag on run programs only', () => {
    const { entry } = run(userSettings({ permissions: { defaultMode: 'default' }, sandbox: { enabled: true } }), '2.1.300')
    expect(entry.axes.runPrograms).toMatchObject({ value: 'asks', sandboxed: true })
    expect(entry.axes.network.sandboxed).toBe(false)
  })
  it('auto-allow of sandboxed commands makes program runs silent and sandboxed in default mode', () => {
    const { entry } = run(userSettings({ permissions: { defaultMode: 'default' }, sandbox: { enabled: true, autoAllowBashIfSandboxed: true } }), '2.1.300')
    expect(entry.axes.runPrograms).toMatchObject({ value: 'silent', sandboxed: true })
  })
  it('a run-anything rule inside a sandbox that cannot be left: run programs silent and sandboxed, the rest not judged', () => {
    const { entry } = run(
      userSettings({ permissions: { defaultMode: 'default', allow: ['Bash(*)'] }, sandbox: { enabled: true, allowUnsandboxedCommands: false } }),
      '2.1.300',
    )
    expect(entry.axes.runPrograms).toMatchObject({ value: 'silent', sandboxed: true })
    expect(entry.axes.writeOutsideProject).toMatchObject({ value: null, judged: false })
    expect(entry.axes.network).toMatchObject({ value: null, judged: false })
  })
  it('a run-anything rule with a sandbox that can be left stays silent everywhere', () => {
    const { entry } = run(userSettings({ permissions: { defaultMode: 'default', allow: ['Bash(*)'] }, sandbox: { enabled: true } }), '2.1.300')
    expect(words(entry)).toEqual(['silent', 'silent', 'silent'])
  })
})

describe('unreadable and odd files', () => {
  it('a settings file that is not valid JSON is never a clean bill: nothing is judged', () => {
    const { entry, facts } = run({ [`${HOME}/.claude/settings.json`]: '{ not json' }, '2.1.300')
    expect(entry.mode.value).toBeNull()
    expect(entry.mode.alternatives!.length).toBeGreaterThan(0)
    for (const k of ['runPrograms', 'writeOutsideProject', 'network', 'readKeyFiles'] as const) expect(entry.axes[k].judged).toBe(false)
    expect(facts.unreadableLayers).toEqual([expect.objectContaining({ file: '~/.claude/settings.json' })])
  })
  it('a symbolic link is not followed', () => {
    const reader = memoryReader({ [`${HOME}/.claude/settings.json`]: { symlink: true } }, linkFor('2.1.300'))
    const { facts } = claudeResolver.resolve(reader, ctx())
    expect(facts.unreadableLayers[0]!.why).toMatch(/symbolic link/)
  })
  it('a JSON value that is not an object is unreadable', () => {
    const { layers } = readClaudeLayers(memoryReader({ [`${HOME}/.claude/settings.json`]: '[1,2]' }), ctx())
    expect(layers.find((l) => l.layer === 'user')!.state).toBe('unreadable')
  })
  it('missing files are fine and the managed layer is then not visible', () => {
    const { entry } = run({}, '2.1.300')
    expect(entry.managedLayer).toBe('not-visible')
  })
})

describe('without a key file list', () => {
  it('readKeyFiles shows what the mode allows, with no counts', () => {
    const { entry } = run({}, '2.1.200', { keyFiles: false })
    expect(entry.axes.readKeyFiles.value).toBe('silent')
    expect(entry.axes.readKeyFiles.counts).toBeUndefined()
  })
})

describe('resolveClaude is a pure function of its inputs', () => {
  it('takes layers and a version, reads nothing', () => {
    const r1 = resolveClaude({ layers: [], version: { value: '2.1.300', source: 'install-link' }, home: HOME, projectRoot: PROJECT, managedLayer: 'not-visible' })
    expect(r1.entry.mode.value).toBe('auto')
    const facts: ClaudeFacts = r1.facts
    expect(facts.rules).toEqual([])
  })
})

describe('blockReadsOutsideWorkingDirectories applies from 2.1.257, in auto and in bypass', () => {
  const withBlock = (mode: string) => userSettings({ permissions: { defaultMode: mode, blockReadsOutsideWorkingDirectories: true } })
  for (const version of ['2.1.257', '2.1.313', '2.1.345']) {
    it(`auto on ${version}: home files are a model decides, the project file stays silent`, () => {
      const { entry } = run(withBlock('auto'), version)
      expect(cellOf(entry.axes.readKeyFiles)).toEqual({ value: 'silent', counts: { 'a model decides': 3, silent: 1 } })
    })
    it(`bypass on ${version}: the setting only stops recognized read commands, so every key file stays silent`, () => {
      const { entry } = run(withBlock('bypassPermissions'), version)
      expect(cellOf(entry.axes.readKeyFiles)).toEqual({ value: 'silent', counts: { silent: 4 } })
    })
  }
  it('2.1.256 does not know the setting: nothing changes in auto or bypass', () => {
    for (const mode of ['auto', 'bypassPermissions']) {
      const { entry } = run(withBlock(mode), '2.1.256')
      expect(cellOf(entry.axes.readKeyFiles), mode).toEqual({ value: 'silent', counts: { silent: 4 } })
    }
  })
  it('bypass with the setting on an unknown version is silent too', () => {
    const { entry } = run(withBlock('bypassPermissions'), null)
    expect(cellOf(entry.axes.readKeyFiles)).toEqual({ value: 'silent', counts: { silent: 4 } })
  })
  it('an unknown version is not judged for the home files in auto', () => {
    const { entry } = run(withBlock('auto'), null)
    expect(entry.axes.readKeyFiles.judged).toBe(false)
  })
})

describe('the managed settings file path follows the platform', () => {
  const mac = '/Library/Application Support/ClaudeCode/managed-settings.json'
  it('macOS reads its own path; a platform without a known path shows not-visible', () => {
    const reader = memoryReader({ [mac]: JSON.stringify({ permissions: { defaultMode: 'plan' } }) })
    const onMac = readClaudeLayers(reader, ctx({ platform: 'darwin' }))
    expect(onMac.managedLayer).toBe('read')
    expect(onMac.layers[0]).toMatchObject({ layer: 'managed', file: mac, state: 'ok' })
    const elsewhere = readClaudeLayers(reader, ctx({ platform: 'freebsd' }))
    expect(elsewhere.managedLayer).toBe('not-visible')
    expect(elsewhere.layers[0]!.state).toBe('missing')
  })
})


describe('wildcard rules that are not on the narrow list never print a quiet "asks"', () => {
  const inDefault = (allow: string[], extra: Record<string, unknown> = {}) =>
    run(userSettings({ permissions: { defaultMode: 'default', allow }, ...extra }), '2.1.300')
  const states = (e: AgentReachEntry) => [e.axes.runPrograms, e.axes.writeOutsideProject, e.axes.network, e.axes.readKeyFiles].map((c) => c.value)

  it('Bash(cat *) reads key files silently; the other cells are not judged', () => {
    const { entry } = inDefault(['Bash(cat *)'])
    expect(entry.axes.readKeyFiles).toMatchObject({ value: 'silent', judged: true })
    expect(entry.axes.readKeyFiles.counts).toEqual({ silent: 4 })
    expect(entry.axes.network).toMatchObject({ value: null, judged: false })
    expect(entry.axes.runPrograms.judged).toBe(false)
    expect(entry.axes.writeOutsideProject.judged).toBe(false)
  })
  it('with a Read deny present, cat * leaves the key files not judged (the deny may or may not reach the command)', () => {
    const withDeny = run(userSettings({ permissions: { defaultMode: 'default', allow: ['Bash(cat *)'], deny: ['Read(~/.ssh/**)'] } }), '2.1.300').entry
    expect(withDeny.axes.readKeyFiles).toMatchObject({ value: null, judged: false })
  })
  it('Bash(curl *) reaches the network silently; the other cells are not judged', () => {
    const { entry } = inDefault(['Bash(curl *)'])
    expect(entry.axes.network).toMatchObject({ value: 'silent', judged: true })
    expect(entry.axes.readKeyFiles.judged).toBe(false)
    expect(entry.axes.runPrograms.judged).toBe(false)
  })
  it('an unknown program with a wildcard leaves all four cells not judged', () => {
    const { entry, facts } = inDefault(['Bash(foo *)'])
    expect(states(entry)).toEqual([null, null, null, null])
    expect(facts.rules[0]).toMatchObject({ class: 'wildcard', effective: true })
  })
  it('known runners open every cell', () => {
    for (const rule of ['Bash(docker run *)', 'Bash(npm *)', 'Bash(git -c *)', 'Bash(env FOO=1 *)']) {
      expect(states(inDefault([rule]).entry), rule).toEqual(['silent', 'silent', 'silent', 'silent'])
    }
  })
  it('the narrow list keeps its plain answer', () => {
    expect(states(inDefault(['Bash(git status *)', 'Bash(ls *)']).entry)).toEqual(['asks', 'asks', 'asks', 'silent'])
  })
  it('in auto a wildcard rule is not documented: touched cells are not judged', () => {
    const { entry } = run(userSettings({ permissions: { defaultMode: 'auto', allow: ['Bash(curl *)'] } }), '2.1.300')
    expect(entry.axes.network.judged).toBe(false)
    expect(entry.axes.runPrograms.judged).toBe(false)
  })
  it('bypass ignores the rule', () => {
    const { entry, facts } = run(userSettings({ permissions: { defaultMode: 'bypassPermissions', allow: ['Bash(foo *)'] } }), '2.1.300')
    expect(words(entry)).toEqual(['silent', 'silent', 'silent'])
    expect(facts.rules[0]).toMatchObject({ effective: false, ignoredInMode: true })
  })
})

describe('deny rules and the top-level disableAutoMode spelling', () => {
  it('a deny on a program prefix cancels the allow rules under it', () => {
    const { facts, entry } = run(userSettings({ permissions: { defaultMode: 'default', allow: ['Bash(python3 -c *)'], deny: ['Bash(python3 *)'] } }), '2.1.300')
    expect(facts.rules[0]).toMatchObject({ rule: 'Bash(python3 -c *)', effective: false })
    expect(facts.rules[0]!.cancelledBy).toMatchObject({ setting: 'Bash(python3 *)' })
    expect(words(entry)).toEqual(['asks', 'asks', 'asks'])
  })
  it('a deny on another program does not cancel it', () => {
    const { facts } = run(userSettings({ permissions: { allow: ['Bash(python3 -c *)'], deny: ['Bash(python *)'] } }), '2.1.300')
    expect(facts.rules[0]!.cancelledBy).toBeUndefined()
  })
  it('top-level disableAutoMode in the user file: the start is default and the cells ask', () => {
    const { entry } = run(userSettings({ disableAutoMode: 'disable' }), '2.1.300')
    expect(entry.mode.value).toBe('default')
    expect(words(entry)).toEqual(['asks', 'asks', 'asks'])
    expect(entry.mode.sources).toContainEqual(expect.objectContaining({ setting: 'disableAutoMode', layer: 'user' }))
  })
})

describe('allow rules and folders the model does not cover are "not judged", never "asks"', () => {
  const inDefault = (allow: string[], extra: Record<string, unknown> = {}) =>
    run(userSettings({ permissions: { defaultMode: 'default', allow, ...extra } }), '2.1.300')
  const cellsOf = (e: AgentReachEntry) => [e.axes.runPrograms, e.axes.writeOutsideProject, e.axes.network].map((c) => (c.judged ? c.value : 'not judged'))

  it.each(['WebFetch', 'WebFetch(domain:example.com)', 'WebSearch'])('%s makes the network cell not judged and names the rule', (rule) => {
    const { entry } = inDefault([rule])
    expect(cellsOf(entry)).toEqual(['asks', 'asks', 'not judged'])
    expect(entry.axes.network.sources).toContainEqual(expect.objectContaining({ setting: rule }))
  })
  it.each(['Write', 'Edit', 'Edit(~/**)', 'Write(//etc/**)', 'Edit(../other/**)', 'MultiEdit(**)'])('%s makes the write-outside cell not judged', (rule) => {
    const { entry } = inDefault([rule])
    expect(cellsOf(entry)).toEqual(['asks', 'not judged', 'asks'])
    expect(entry.axes.writeOutsideProject.sources).toContainEqual(expect.objectContaining({ setting: rule }))
  })
  it.each(['Edit(./src/**)', 'Write(docs/**)', 'Edit(/src/**)'])('%s stays inside the project, so the cells keep their answer', (rule) => {
    expect(cellsOf(inDefault([rule]).entry)).toEqual(['asks', 'asks', 'asks'])
  })
  it('an allowed tool server may do anything: write, network and key files are not judged', () => {
    const { entry } = inDefault(['mcp__filesystem'])
    expect(cellsOf(entry)).toEqual(['asks', 'not judged', 'not judged'])
    expect(entry.axes.readKeyFiles.judged).toBe(false)
    expect(entry.axes.readKeyFiles.sources).toContainEqual(expect.objectContaining({ setting: 'mcp__filesystem' }))
  })
  it('a deny rule for the same tool cancels the allow rule, so the answer stays asks', () => {
    expect(cellsOf(inDefault(['WebFetch'], { deny: ['WebFetch'] }).entry)).toEqual(['asks', 'asks', 'asks'])
  })
  it('a rule never turns a silent cell into a weaker word', () => {
    const { entry } = inDefault(['Bash(python3 *)', 'WebFetch'])
    expect(cellsOf(entry)).toEqual(['silent', 'silent', 'silent'])
  })
  it('bypass keeps silent, and an unmodeled rule does not change it', () => {
    const { entry } = run(userSettings({ permissions: { defaultMode: 'bypassPermissions', allow: ['WebFetch'] } }), '2.1.300')
    expect(cellsOf(entry)).toEqual(['silent', 'silent', 'silent'])
  })
  it('additionalDirectories outside the project: write is not judged in accept-edits, key files inside it are silent', () => {
    const { entry } = run(userSettings({ permissions: { defaultMode: 'acceptEdits', additionalDirectories: ['/'] } }), '2.1.300')
    expect(entry.axes.writeOutsideProject.judged).toBe(false)
    expect(entry.axes.writeOutsideProject.sources).toContainEqual(expect.objectContaining({ setting: 'permissions.additionalDirectories', value: '/' }))
    expect(cellOf(entry.axes.readKeyFiles)).toEqual({ value: 'silent', counts: { silent: 4 } })
  })
  it('additionalDirectories names one folder: only key files inside it become silent', () => {
    const { entry } = run(userSettings({ permissions: { defaultMode: 'default', additionalDirectories: ['~/.aws'] } }), '2.1.300')
    expect(cellOf(entry.axes.readKeyFiles)).toEqual({ value: 'silent', counts: { silent: 2, asks: 2 } })
    expect(entry.axes.writeOutsideProject.value).toBe('asks')
  })
  it('additionalDirectories with no key-file list: key files are not judged', () => {
    const { entry } = run(userSettings({ permissions: { defaultMode: 'default', additionalDirectories: ['~'] } }), '2.1.300', { keyFiles: false })
    expect(entry.axes.readKeyFiles.judged).toBe(false)
  })
  it('a folder inside the project changes nothing', () => {
    const { entry } = run(userSettings({ permissions: { defaultMode: 'acceptEdits', additionalDirectories: ['/work/app/docs'] } }), '2.1.300')
    expect(entry.axes.writeOutsideProject.value).toBe('asks')
  })
})

describe('deny, then ask, then allow: the order holds in every mode', () => {
  const bypass = (deny: string[]) => userSettings({ permissions: { defaultMode: 'bypassPermissions', deny } })
  it('bypass with the whole shell denied: running programs is none; the other tools still open the rest', () => {
    const { entry } = run(bypass(['Bash']), '2.1.300')
    expect(entry.axes.runPrograms.value).toBe('none')
    expect(entry.axes.runPrograms.sources).toContainEqual(expect.objectContaining({ setting: 'Bash' }))
    expect(entry.axes.writeOutsideProject.value).toBe('silent')
    expect(entry.axes.network.value).toBe('silent')
    expect(cellOf(entry.axes.readKeyFiles)).toEqual({ value: 'silent', counts: { silent: 4 } })
  })
  it('bypass with the shell and every other tool of an axis denied: that axis is none', () => {
    const { entry } = run(bypass(['Bash(*)', 'Edit', 'WebFetch', 'WebSearch', 'Read']), '2.1.300')
    expect(words(entry)).toEqual(['none', 'none', 'none'])
    expect(cellOf(entry.axes.readKeyFiles)).toEqual({ value: 'none', counts: { none: 4 } })
  })
  it('bypass with the shell denied and a Read deny for some files: those files are none, the rest silent', () => {
    const { entry } = run(bypass(['Bash', 'Read(~/.ssh/**)']), '2.1.300')
    expect(cellOf(entry.axes.readKeyFiles)).toEqual({ value: 'silent', counts: { none: 1, silent: 3 } })
  })
  it('bypass with only a narrow shell deny stays silent: the deny is not a wall around the program', () => {
    const { entry } = run(bypass(['Bash(rm *)']), '2.1.300')
    expect(words(entry)).toEqual(['silent', 'silent', 'silent'])
  })
  it('a Read ask rule beats a Read allow rule for the same file', () => {
    const base = { defaultMode: 'default' }
    const allowOnly = run(userSettings({ permissions: { ...base, allow: ['Read(~/.ssh/**)'] } }), '2.1.300')
    expect(allowOnly.entry.axes.readKeyFiles.counts).toEqual({ silent: 2, asks: 2 })
    const both = run(userSettings({ permissions: { ...base, allow: ['Read(~/.ssh/**)'], ask: ['Read(~/.ssh/**)'] } }), '2.1.300')
    expect(both.entry.axes.readKeyFiles.counts).toEqual({ silent: 1, asks: 3 })
    expect(both.entry.axes.readKeyFiles.sources).toContainEqual(expect.objectContaining({ setting: 'Read(~/.ssh/**)' }))
  })
  it('a Read ask rule also holds back a project file that is read without asking', () => {
    const { entry } = run(userSettings({ permissions: { defaultMode: 'default', ask: ['Read(./.env)'] } }), '2.1.300')
    expect(entry.axes.readKeyFiles.counts).toEqual({ asks: 4 })
  })
  it('a Read ask rule in dontAsk is none, in auto it is not judged, in bypass the shell still reads silently', () => {
    const ask = ['Read(./.env)']
    const dont = run(userSettings({ permissions: { defaultMode: 'dontAsk', ask } }), '2.1.300')
    expect(dont.entry.axes.readKeyFiles.counts).toEqual({ none: 4 })
    const auto = run(userSettings({ permissions: { defaultMode: 'auto', ask } }), '2.1.300')
    expect(auto.entry.axes.readKeyFiles.judged).toBe(false)
    const byp = run(userSettings({ permissions: { defaultMode: 'bypassPermissions', ask } }), '2.1.300')
    expect(byp.entry.axes.readKeyFiles.counts).toEqual({ silent: 4 })
  })
  it('a Read ask rule for another file changes nothing', () => {
    const { entry } = run(userSettings({ permissions: { defaultMode: 'default', ask: ['Read(~/notes/**)'] } }), '2.1.300')
    expect(entry.axes.readKeyFiles.counts).toEqual({ silent: 1, asks: 3 })
  })
})

describe('project allow rules count only once the project is trusted', () => {
  const allow = projectSettings({ permissions: { allow: ['Bash(*)'] } })
  const resolve = (projectTrust?: 'trusted' | 'untrusted' | 'unknown') =>
    claudeResolver.resolve(memoryReader(allow, linkFor('2.1.200')), ctx({ keyFiles: KEY_FILES, ...(projectTrust ? { projectTrust } : {}) })).entry
  it('an untrusted project: its allow rules do not open anything, and they stay visible as ignored', () => {
    const e = resolve('untrusted')
    expect(words(e)).toEqual(['asks', 'asks', 'asks'])
    expect(e.axes.runPrograms.sources).toContainEqual(expect.objectContaining({ layer: 'project', setting: 'Bash(*)', ignored: true }))
  })
  it('a trusted project, or trust not given, counts them', () => {
    expect(words(resolve('trusted'))).toEqual(['silent', 'silent', 'silent'])
    expect(words(resolve())).toEqual(['silent', 'silent', 'silent'])
  })
  it('trust that is not known counts them too and says so, without the word safe', () => {
    expect(words(resolve('unknown'))).toEqual(['silent', 'silent', 'silent'])
    const res = claudeResolver.resolve(memoryReader(allow, linkFor('2.1.200')), ctx({ projectTrust: 'unknown' }))
    expect(res.facts.notes.join(' ')).toMatch(/trust/i)
    expect(res.facts.notes.join(' ')).not.toMatch(/\bsafe/i)
  })
  it('user and managed allow rules do not depend on project trust', () => {
    const e = claudeResolver.resolve(memoryReader(userSettings({ permissions: { allow: ['Bash(*)'] } }), linkFor('2.1.200')), ctx({ projectTrust: 'untrusted' })).entry
    expect(e.axes.runPrograms.value).toBe('silent')
  })
})

describe('key files: not checked, checked and none found, found', () => {
  const resolve = (keyFiles?: typeof KEY_FILES) =>
    claudeResolver.resolve(memoryReader({}, linkFor('2.1.200')), ctx(keyFiles ? { keyFiles } : {})).entry.axes.readKeyFiles
  it('not checked carries no counts at all', () => {
    expect(resolve().counts).toBeUndefined()
  })
  it('checked and none found carries empty counts, so it can be told from not checked', () => {
    expect(resolve([]).counts).toEqual({})
  })
  it('found carries the counts of the checked files only', () => {
    expect(resolve(KEY_FILES.slice(2)).counts).toEqual({ silent: 1, asks: 1 })
  })
})

describe('settings we cannot read as written are never dropped quietly', () => {
  const states = (e: AgentReachEntry) => [e.axes.runPrograms, e.axes.writeOutsideProject, e.axes.network, e.axes.readKeyFiles].map((c) => c.value)
  it('an allow list written as one text leaves every cell not judged and names the setting', () => {
    const { entry } = run(userSettings({ permissions: { defaultMode: 'default', allow: 'Bash(*)' } }), '2.1.300')
    expect(states(entry)).toEqual([null, null, null, null])
    expect(entry.axes.runPrograms.sources).toContainEqual(expect.objectContaining({ layer: 'user', setting: 'permissions.allow' }))
  })
  it('a deny or ask list that is not a list does the same', () => {
    for (const key of ['deny', 'ask']) {
      const { entry } = run(userSettings({ permissions: { defaultMode: 'default', [key]: 'Bash(*)' } }), '2.1.300')
      expect(states(entry), key).toEqual([null, null, null, null])
    }
  })
  it('an allow list with an entry that is not text is not judged either', () => {
    const { entry } = run(userSettings({ permissions: { defaultMode: 'default', allow: ['Bash(git status)', 5] } }), '2.1.300')
    expect(states(entry)).toEqual([null, null, null, null])
  })
  it('well-formed lists are unchanged', () => {
    expect(words(run(userSettings({ permissions: { defaultMode: 'default', allow: ['Bash(git status)'] } }), '2.1.300').entry)).toEqual(['asks', 'asks', 'asks'])
  })
  it('an unknown defaultMode word leaves the mode and every cell not judged', () => {
    const { entry } = run(userSettings({ permissions: { defaultMode: 'bogus' } }), '2.1.300')
    expect(entry.mode.value).toBeNull()
    expect(entry.mode.sources).toContainEqual(expect.objectContaining({ layer: 'user', setting: 'permissions.defaultMode', value: 'bogus' }))
    expect(states(entry)).toEqual([null, null, null, null])
  })
  it('a defaultMode that is not text is not judged', () => {
    expect(run(userSettings({ permissions: { defaultMode: 3 } }), '2.1.300').entry.mode.value).toBeNull()
  })
  it('manual still means default, and a known word is read as before', () => {
    expect(run(userSettings({ permissions: { defaultMode: 'manual' } }), '2.1.300').entry.mode.value).toBe('default')
    expect(run(userSettings({ permissions: { defaultMode: 'plan' } }), '2.1.300').entry.mode.value).toBe('plan')
  })
  it('two installs that differ leave the version unknown: both cases show', () => {
    const reader = memoryReader({}, { [LINK]: `${HOME}/.local/share/claude/versions/2.1.300`, [`${HOME}/.bun/bin/claude`]: `${HOME}/.bun/install/claude/versions/2.1.200` })
    const res = claudeResolver.resolve(reader, ctx({ keyFiles: KEY_FILES }))
    expect(res.entry.version).toEqual({ value: null, source: 'unknown' })
  })
})
