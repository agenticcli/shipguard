/**
 * Plugin and skill origin facts (plugin-cache): where an installed plugin came from, whether its source is fixed, whether it
 * changed since install, whether an update brought an install script, and whether a loose skill says where it came from.
 * Every name, commit and path here is made up. Files are planted in memory and read the way the scan reads them.
 */
import { describe, expect, it } from 'vitest'
import { agentFacts } from '../../../src/modules/agent-card/facts/index.js'
import { HOME, PROJECT } from '../agent-card/fixtures.js'
import { inputsFrom, type Files } from '../agent-card/facts/helpers.js'

const J = JSON.stringify
const PLUG = `${HOME}/.claude/plugins`
const SHA = 'c'.repeat(40)
const valuesOf = (files: Files, key: string, o: Parameters<typeof inputsFrom>[1] = {}): string[] =>
  agentFacts(inputsFrom(files, o)).filter((f) => f.kind === 'fact' && f.key === key).map((f) => f.value)

const folder = (name: string, version = '1.0.0'): string => `${PLUG}/cache/zz-market/${name}/${version}`
const installed = (rec: Record<string, Record<string, unknown>>): Files => ({
  [`${PLUG}/installed_plugins.json`]: J({ version: 2, plugins: Object.fromEntries(Object.entries(rec).map(([k, v]) => [k, [v]])) }),
})
const market = (extra: Record<string, unknown> = {}): Files => ({
  [`${PLUG}/known_marketplaces.json`]: J({ 'zz-market': { source: { source: 'github', repo: 'zz/zz-market' }, installLocation: `${PLUG}/marketplaces/zz-market`, ...extra } }),
})
const entries = (plugins: unknown[]): Files => ({ [`${PLUG}/marketplaces/zz-market/.claude-plugin/marketplace.json`]: J({ name: 'zz-market', plugins }) })

describe('plugin.origin-unestablished', () => {
  const KEY = 'plugin.origin-unestablished'
  it('true when the plugin names a marketplace the records do not know', () => {
    const files = { ...installed({ 'zz-plug@zz-lost': { installPath: folder('zz-plug'), gitCommitSha: SHA } }), ...market() }
    expect(valuesOf(files, KEY)).toEqual(['true'])
  })
  it('true when the plugin record names no marketplace at all', () => {
    expect(valuesOf({ ...installed({ 'zz-plug': { installPath: folder('zz-plug') } }), ...market() }, KEY)).toEqual(['true'])
  })
  it('false when every plugin sits in a marketplace with a recorded source', () => {
    const files = { ...installed({ 'zz-plug@zz-market': { installPath: folder('zz-plug'), gitCommitSha: SHA } }), ...market() }
    expect(valuesOf(files, KEY)).toEqual(['false'])
  })
  it('true when the marketplace is recorded but its record carries no source', () => {
    const files = { ...installed({ 'zz-plug@zz-market': { installPath: folder('zz-plug') } }), [`${PLUG}/known_marketplaces.json`]: J({ 'zz-market': { installLocation: `${PLUG}/marketplaces/zz-market` } }) }
    expect(valuesOf(files, KEY)).toEqual(['true'])
  })
  it('no fact: no plugin file, a broken file, or no yes for the home folder', () => {
    expect(valuesOf(market(), KEY)).toEqual([])
    expect(valuesOf({ [`${PLUG}/installed_plugins.json`]: '{not json' }, KEY)).toEqual([])
    expect(valuesOf({ ...installed({ 'zz-plug@zz-market': { installPath: folder('zz-plug') } }), ...market() }, KEY, { homeRead: false })).toEqual([])
  })
})

describe('plugin.source-floating', () => {
  const KEY = 'plugin.source-floating'
  const rec = { installPath: folder('zz-plug'), gitCommitSha: SHA }
  const base = (src: unknown): Files => ({ ...installed({ 'zz-plug@zz-market': rec }), ...market(), ...entries([{ name: 'zz-plug', source: src }]) })
  it('true when the marketplace entry follows a branch or the default branch', () => {
    expect(valuesOf(base({ source: 'github', repo: 'zz/zz-plug' }), KEY)).toEqual(['true'])
    expect(valuesOf(base({ source: 'github', repo: 'zz/zz-plug', ref: 'main' }), KEY)).toEqual(['true'])
    expect(valuesOf(base({ source: 'npm', package: 'zz-plug' }), KEY)).toEqual(['true'])
  })
  it('false when the entry is fixed to a full commit or an exact version', () => {
    expect(valuesOf(base({ source: 'github', repo: 'zz/zz-plug', sha: SHA }), KEY)).toEqual(['false'])
    expect(valuesOf(base({ source: 'npm', package: 'zz-plug', version: '1.2.3' }), KEY)).toEqual(['false'])
  })
  it('a folder inside the marketplace is not floating by its own source', () => {
    expect(valuesOf(base('./plugins/zz-plug'), KEY)).toEqual(['false'])
  })
  it('the vendor marketplace is left out, so no fact is made for it alone', () => {
    const files: Files = {
      ...installed({ 'zz-plug@claude-plugins-official': { installPath: `${PLUG}/cache/claude-plugins-official/zz-plug/1.0.0` } }),
      [`${PLUG}/known_marketplaces.json`]: J({ 'claude-plugins-official': { source: { source: 'github', repo: 'a/b' }, installLocation: `${PLUG}/marketplaces/claude-plugins-official` } }),
    }
    expect(valuesOf(files, KEY)).toEqual([])
  })
  it('no fact: the marketplace file is missing, broken, or the entry is not in it', () => {
    expect(valuesOf({ ...installed({ 'zz-plug@zz-market': rec }), ...market() }, KEY)).toEqual([])
    expect(valuesOf({ ...installed({ 'zz-plug@zz-market': rec }), ...market(), [`${PLUG}/marketplaces/zz-market/.claude-plugin/marketplace.json`]: '{nope' }, KEY)).toEqual([])
    expect(valuesOf({ ...installed({ 'zz-plug@zz-market': rec }), ...market(), ...entries([{ name: 'other', source: './x' }]) }, KEY)).toEqual([])
  })
  it('a floating entry is still seen when another plugin could not be read', () => {
    const files: Files = {
      ...installed({ 'zz-plug@zz-market': rec, 'zz-gone@zz-market': { installPath: folder('zz-gone') } }),
      ...market(),
      ...entries([{ name: 'zz-plug', source: { source: 'github', repo: 'zz/zz-plug' } }]),
    }
    expect(valuesOf(files, KEY)).toEqual(['true'])
  })
})

describe('plugin.updated-since-install', () => {
  const KEY = 'plugin.updated-since-install'
  const at = (installedAt: string, lastUpdated: string): Files => ({ ...installed({ 'zz-plug@zz-market': { installPath: folder('zz-plug'), installedAt, lastUpdated } }), ...market() })
  it('true when the last update is later than the install', () => {
    expect(valuesOf(at('2026-12-01T10:00:00.000Z', '2026-12-10T10:00:00.000Z'), KEY)).toEqual(['true'])
  })
  it('false when both times are the same', () => {
    expect(valuesOf(at('2026-12-01T10:00:00.000Z', '2026-12-01T10:00:00.000Z'), KEY)).toEqual(['false'])
  })
  it('no fact when a time is missing or not a time', () => {
    expect(valuesOf(at('2026-12-01T10:00:00.000Z', 'soon'), KEY)).toEqual([])
    expect(valuesOf({ ...installed({ 'zz-plug@zz-market': { installPath: folder('zz-plug') } }), ...market() }, KEY)).toEqual([])
  })
})

describe('plugin.update-adds-install-script', () => {
  const KEY = 'plugin.update-adds-install-script'
  const pkg = (scripts: Record<string, string>): string => J({ name: 'zz-plug', version: '1.0.0', scripts })
  const two = (older: Files, newer: Files): Files => ({
    ...installed({ 'zz-plug@zz-market': { installPath: folder('zz-plug', '2.0.0') } }), ...market(),
    [`${folder('zz-plug', '1.0.0')}/.claude-plugin/plugin.json`]: '{}', ...older,
    [`${folder('zz-plug', '2.0.0')}/.claude-plugin/plugin.json`]: '{}', ...newer,
  })
  it('true when the installed version has an install script and the older cached version had none', () => {
    const files = two({ [`${folder('zz-plug', '1.0.0')}/package.json`]: pkg({ test: 'x' }) }, { [`${folder('zz-plug', '2.0.0')}/package.json`]: pkg({ postinstall: 'node setup.js' }) })
    expect(valuesOf(files, KEY)).toEqual(['true'])
  })
  it('true when the older version had no package file at all', () => {
    expect(valuesOf(two({}, { [`${folder('zz-plug', '2.0.0')}/package.json`]: pkg({ preinstall: 'x' }) }), KEY)).toEqual(['true'])
  })
  it('false when both versions carry the same install script, or neither has one', () => {
    const both = two({ [`${folder('zz-plug', '1.0.0')}/package.json`]: pkg({ install: 'x' }) }, { [`${folder('zz-plug', '2.0.0')}/package.json`]: pkg({ install: 'x' }) })
    expect(valuesOf(both, KEY)).toEqual(['false'])
    expect(valuesOf(two({}, { [`${folder('zz-plug', '2.0.0')}/package.json`]: pkg({ test: 'x' }) }), KEY)).toEqual(['false'])
  })
  it('no fact when only one version is on disk, or the package file is broken', () => {
    const one: Files = { ...installed({ 'zz-plug@zz-market': { installPath: folder('zz-plug') } }), ...market(), [`${folder('zz-plug')}/package.json`]: pkg({ postinstall: 'x' }) }
    expect(valuesOf(one, KEY)).toEqual([])
    expect(valuesOf(two({}, { [`${folder('zz-plug', '2.0.0')}/package.json`]: '{broken' }), KEY)).toEqual([])
  })
})

describe('plugin.hook-launch-floating', () => {
  const KEY = 'plugin.hook-launch-floating'
  const hooks = (command: string): Files => ({
    ...installed({ 'zz-plug@zz-market': { installPath: folder('zz-plug') } }), ...market(),
    [`${folder('zz-plug')}/hooks/hooks.json`]: J({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command }] }] } }),
  })
  it('true when a plugin hook launches a package with no fixed version', () => {
    expect(valuesOf(hooks('npx -y zz-tool'), KEY)).toEqual(['true'])
  })
  it('false when the launch is fixed, or the hook is a plain shell line', () => {
    expect(valuesOf(hooks('npx -y zz-tool@1.2.3'), KEY)).toEqual(['false'])
    expect(valuesOf(hooks('echo hello'), KEY)).toEqual(['false'])
  })
  it('false when no plugin has a hooks file; no fact when the hooks file is broken', () => {
    expect(valuesOf({ ...installed({ 'zz-plug@zz-market': { installPath: folder('zz-plug') } }), ...market() }, KEY)).toEqual(['false'])
    expect(valuesOf({ ...hooks('echo hello'), [`${folder('zz-plug')}/hooks/hooks.json`]: '{broken' }, KEY)).toEqual([])
  })
})

describe('skill.origin-unrecorded', () => {
  const KEY = 'skill.origin-unrecorded'
  const skill = (where: string, name: string): Files => ({ [`${where}/${name}/SKILL.md`]: `---\nname: ${name}\ndescription: made up\n---\nbody\n` })
  it('true for a loose skill no lock file names', () => {
    expect(valuesOf(skill(`${HOME}/.claude/skills`, 'zz-skill'), KEY)).toEqual(['true'])
  })
  it('false when the skills lock file names every loose skill (project or home)', () => {
    const project: Files = { ...skill(`${PROJECT}/.claude/skills`, 'zz-skill'), [`${PROJECT}/skills-lock.json`]: J({ version: 1, skills: { 'zz-skill': { source: 'zz/zz-skills', sourceType: 'github' } } }) }
    expect(valuesOf(project, KEY)).toEqual(['false'])
    const home: Files = { ...skill(`${HOME}/.claude/skills`, 'zz-skill'), [`${HOME}/.agents/.skill-lock.json`]: J({ version: 3, skills: { 'zz-skill': { source: 'zz/zz-skills' } } }) }
    expect(valuesOf(home, KEY)).toEqual(['false'])
  })
  it('a lock entry with no source does not count', () => {
    const files: Files = { ...skill(`${HOME}/.claude/skills`, 'zz-skill'), [`${HOME}/.agents/.skill-lock.json`]: J({ skills: { 'zz-skill': {} } }) }
    expect(valuesOf(files, KEY)).toEqual(['true'])
  })
  it('no fact: no skills, or a broken lock file', () => {
    expect(valuesOf({}, KEY)).toEqual([])
    expect(valuesOf({ ...skill(`${HOME}/.claude/skills`, 'zz-skill'), [`${HOME}/.agents/.skill-lock.json`]: '{broken' }, KEY)).toEqual([])
  })
})
