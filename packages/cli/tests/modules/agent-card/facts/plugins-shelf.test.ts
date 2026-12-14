/**
 * Two plugin facts: a plugin program with the name of a program on PATH, and an installed commit that is not the commit of
 * the marketplace clone any more. Every name and commit here is made up.
 */
import { describe, expect, it } from 'vitest'
import { agentFacts } from '../../../../src/modules/agent-card/facts/index.js'
import { HOME } from '../fixtures.js'
import { inputsFrom, type Files } from './helpers.js'

const J = JSON.stringify
const PLUG = `${HOME}/.claude/plugins`
const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)
const folderOf = (name: string): string => `${PLUG}/cache/zz-market/${name}/1.0.0`
const installed = (names: string[], extra: Record<string, unknown> = {}): Files => ({
  [`${PLUG}/installed_plugins.json`]: J({ version: 2, plugins: Object.fromEntries(names.map((n) => [`${n}@zz-market`, [{ installPath: folderOf(n), ...extra }]])) }),
})
const valuesOf = (files: Files, key: string, o: Parameters<typeof inputsFrom>[1] = {}): string[] =>
  agentFacts(inputsFrom(files, o)).filter((f) => f.kind === 'fact' && f.key === key).map((f) => f.value)

describe('plugin.bin-shadows-path', () => {
  const KEY = 'plugin.bin-shadows-path'
  const PATHDIR = '/zz/pathbin'
  const PROJECT_REL = '/zz/rel'
  const withBin = (extra: Files = {}): Files => ({ ...installed(['zz-plug']), [`${folderOf('zz-plug')}/bin/zz-tool`]: 'x', ...extra })

  it('true when a plugin program has the name of a file in a PATH folder', () => {
    expect(valuesOf(withBin({ [`${PATHDIR}/zz-tool`]: 'x' }), KEY, { pathEnv: `/zz/other:${PATHDIR}` })).toEqual(['true'])
  })
  it('a link on PATH counts as a program and is never followed', () => {
    expect(valuesOf(withBin({ [`${PATHDIR}/zz-tool`]: { symlink: true } }), KEY, { pathEnv: PATHDIR })).toEqual(['true'])
  })
  it('false when no plugin program name is found on PATH', () => {
    expect(valuesOf(withBin({ [`${PATHDIR}/zz-other`]: 'x' }), KEY, { pathEnv: PATHDIR })).toEqual(['false'])
  })
  it('false when no plugin has a bin folder, and when no plugin is installed', () => {
    expect(valuesOf({ ...installed(['zz-plug']), [`${folderOf('zz-plug')}/commands/a.md`]: 'x' }, KEY, { pathEnv: PATHDIR })).toEqual(['false'])
    expect(valuesOf({ [`${PLUG}/installed_plugins.json`]: J({ version: 2, plugins: {} }) }, KEY, { pathEnv: PATHDIR })).toEqual(['false'])
  })
  it('a folder with the same name is not a program', () => {
    expect(valuesOf(withBin({ [`${PATHDIR}/zz-tool/inner`]: 'x' }), KEY, { pathEnv: PATHDIR })).toEqual(['false'])
  })
  it('the plugin own bin folder on PATH is skipped', () => {
    expect(valuesOf(withBin(), KEY, { pathEnv: `${folderOf('zz-plug')}/bin` })).toEqual(['false'])
  })
  it('relative PATH entries are ignored and an empty PATH finds nothing', () => {
    expect(valuesOf(withBin({ [`${PROJECT_REL}/zz-tool`]: 'x' }), KEY, { pathEnv: `zz/rel::./${PROJECT_REL.slice(1)}` })).toEqual(['false'])
    expect(valuesOf(withBin(), KEY, { pathEnv: null })).toEqual(['false'])
  })
  it('no fact: no records file, incomplete records, or no yes for the home folder', () => {
    expect(valuesOf({ [`${PATHDIR}/zz-tool`]: 'x' }, KEY, { pathEnv: PATHDIR })).toEqual([])
    expect(valuesOf({ [`${PLUG}/installed_plugins.json`]: '{not json' }, KEY, { pathEnv: PATHDIR })).toEqual([])
    expect(valuesOf(withBin({ [`${PATHDIR}/zz-tool`]: 'x' }), KEY, { pathEnv: PATHDIR, homeRead: false })).toEqual([])
  })
  it('no fact: a plugin folder outside the plugins folder, an unreadable or linked bin folder', () => {
    const outside: Files = { [`${PLUG}/installed_plugins.json`]: J({ plugins: { 'zz@zz-market': [{ installPath: '/tmp/zz' }] } }) }
    expect(valuesOf(outside, KEY, { pathEnv: PATHDIR })).toEqual([])
    expect(valuesOf({ ...installed(['zz-plug']), [`${folderOf('zz-plug')}/bin`]: { symlink: true } }, KEY, { pathEnv: PATHDIR })).toEqual([])
  })
  it('no fact over the caps: 51 program names, 41 plugins', () => {
    const many: Files = { ...installed(['zz-plug']) }
    for (let n = 0; n < 51; n++) many[`${folderOf('zz-plug')}/bin/zz-${n}`] = 'x'
    expect(valuesOf(many, KEY, { pathEnv: PATHDIR })).toEqual([])
    const names = Array.from({ length: 41 }, (_, n) => `zz-p${n}`)
    expect(valuesOf(installed(names), KEY, { pathEnv: PATHDIR })).toEqual([])
  })
  it('no fact past 100 program names across all plugins (each plugin under its own cap)', () => {
    const plugs = ['zz-a', 'zz-b', 'zz-c']
    const many: Files = { ...installed(plugs) }
    for (const p of plugs) for (let n = 0; n < 40; n++) many[`${folderOf(p)}/bin/${p}-${n}`] = 'x'
    expect(valuesOf(many, KEY, { pathEnv: PATHDIR })).toEqual([])
  })
  it('false is not claimed when PATH has more than 40 folders and nothing was found in the first 40', () => {
    const dirs = Array.from({ length: 41 }, (_, n) => `/zz/d${n}`).join(':')
    expect(valuesOf(withBin(), KEY, { pathEnv: dirs })).toEqual([])
    expect(valuesOf(withBin({ '/zz/d0/zz-tool': 'x' }), KEY, { pathEnv: dirs })).toEqual(['true'])
  })
})

describe('plugin.installed-commit-stale', () => {
  const KEY = 'plugin.installed-commit-stale'
  const CLONE = `${PLUG}/marketplaces/zz-market`
  const market = (extra: Record<string, unknown> = {}): Files => ({
    [`${PLUG}/known_marketplaces.json`]: J({ 'zz-market': { source: { source: 'github', repo: 'zz/zz-market' }, installLocation: CLONE, ...extra } }),
  })
  const setup = (sha: string | null, clone: Files): Files => ({ ...installed(['zz-plug'], sha === null ? {} : { gitCommitSha: sha }), ...market(), ...clone })
  const onBranch: Files = { [`${CLONE}/.git/HEAD`]: 'ref: refs/heads/main\n' }

  it('true when the branch file holds another commit', () => {
    expect(valuesOf(setup(SHA_A, { ...onBranch, [`${CLONE}/.git/refs/heads/main`]: `${SHA_B}\n` }), KEY)).toEqual(['true'])
  })
  it('false when the commits are the same', () => {
    expect(valuesOf(setup(SHA_A, { ...onBranch, [`${CLONE}/.git/refs/heads/main`]: `${SHA_A}\n` }), KEY)).toEqual(['false'])
  })
  it('reads the packed list when the branch file is missing, and a detached head directly', () => {
    const packed = `# pack-refs\n${SHA_B} refs/heads/other\n${SHA_A} refs/heads/main\n`
    expect(valuesOf(setup(SHA_A, { ...onBranch, [`${CLONE}/.git/packed-refs`]: packed }), KEY)).toEqual(['false'])
    expect(valuesOf(setup(SHA_B, { ...onBranch, [`${CLONE}/.git/packed-refs`]: packed }), KEY)).toEqual(['true'])
    expect(valuesOf(setup(SHA_A, { [`${CLONE}/.git/HEAD`]: `${SHA_B}\n` }), KEY)).toEqual(['true'])
    expect(valuesOf(setup(SHA_A, { [`${CLONE}/.git/HEAD`]: `${SHA_A}\n` }), KEY)).toEqual(['false'])
  })
  it('one stale plugin among matching ones is true', () => {
    const files: Files = {
      ...installed(['zz-one', 'zz-two']),
      [`${PLUG}/installed_plugins.json`]: J({ plugins: { 'zz-one@zz-market': [{ installPath: folderOf('zz-one'), gitCommitSha: SHA_A }], 'zz-two@zz-market': [{ installPath: folderOf('zz-two'), gitCommitSha: SHA_B }] } }),
      ...market(), ...onBranch, [`${CLONE}/.git/refs/heads/main`]: SHA_A,
    }
    expect(valuesOf(files, KEY)).toEqual(['true'])
  })
  it('no fact: no recorded commit, a missing clone, a non-git folder, an unreadable or odd ref', () => {
    expect(valuesOf(setup(null, { ...onBranch, [`${CLONE}/.git/refs/heads/main`]: SHA_A }), KEY)).toEqual([])
    expect(valuesOf(setup(SHA_A, {}), KEY)).toEqual([])
    expect(valuesOf(setup(SHA_A, { [`${CLONE}/README.md`]: 'x' }), KEY)).toEqual([])
    expect(valuesOf(setup(SHA_A, onBranch), KEY)).toEqual([])
    expect(valuesOf(setup(SHA_A, { ...onBranch, [`${CLONE}/.git/refs/heads/main`]: 'not a commit' }), KEY)).toEqual([])
    expect(valuesOf(setup(SHA_A, { [`${CLONE}/.git/HEAD`]: 'ref: refs/heads/../../x\n', [`${CLONE}/.git/refs/heads/main`]: SHA_A }), KEY)).toEqual([])
  })
  it('no fact: an unknown marketplace, a clone folder not recorded, broken records, no yes for the home folder', () => {
    expect(valuesOf({ ...installed(['zz-plug'], { gitCommitSha: SHA_A }) }, KEY)).toEqual([])
    expect(valuesOf({ ...setup(SHA_A, { ...onBranch, [`${CLONE}/.git/refs/heads/main`]: SHA_A }), ...market({ installLocation: '/tmp/elsewhere' }) }, KEY)).toEqual([])
    expect(valuesOf({ [`${PLUG}/installed_plugins.json`]: '{not json' }, KEY)).toEqual([])
    expect(valuesOf(setup(SHA_A, { ...onBranch, [`${CLONE}/.git/refs/heads/main`]: SHA_A }), KEY, { homeRead: false })).toEqual([])
  })
  it('a linked head file is never followed: no fact', () => {
    expect(valuesOf(setup(SHA_A, { [`${CLONE}/.git/HEAD`]: { symlink: true } }), KEY)).toEqual([])
    expect(valuesOf(setup(SHA_A, { ...onBranch, [`${CLONE}/.git/refs/heads/main`]: { symlink: true } }), KEY)).toEqual([])
  })
  it('a plugin from a directory or file marketplace is skipped; with no other plugin the answer is false', () => {
    expect(valuesOf({ ...installed(['zz-plug']), ...market({ source: { source: 'directory', path: '/zz/local' } }) }, KEY)).toEqual(['false'])
    expect(valuesOf({ ...installed(['zz-plug']), ...market({ source: { source: 'file', path: '/zz/local.json' } }) }, KEY)).toEqual(['false'])
  })
  it('a skipped local plugin does not hide a stale one, and does not make a missing clone known', () => {
    const files: Files = {
      [`${PLUG}/installed_plugins.json`]: J({ plugins: { 'zz-local@zz-dir': [{ installPath: folderOf('zz-local') }], 'zz-plug@zz-market': [{ installPath: folderOf('zz-plug'), gitCommitSha: SHA_A }] } }),
      [`${PLUG}/known_marketplaces.json`]: J({ 'zz-dir': { source: { source: 'directory', path: '/zz/local' } }, 'zz-market': { source: { source: 'github', repo: 'zz/zz' }, installLocation: CLONE } }),
    }
    expect(valuesOf(files, KEY)).toEqual([])
    expect(valuesOf({ ...files, ...onBranch, [`${CLONE}/.git/refs/heads/main`]: SHA_B }, KEY)).toEqual(['true'])
  })
  it('no installed plugins is false', () => {
    expect(valuesOf({ [`${PLUG}/installed_plugins.json`]: J({ plugins: {} }) }, KEY)).toEqual(['false'])
  })
})
