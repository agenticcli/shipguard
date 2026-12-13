/**
 * Plugins and keys within reach: the facts the table cannot express, planted bad and good, and the served-row check that a
 * good setup reads as clear (not as unknown). Every name here is made up.
 */
import { describe, expect, it } from 'vitest'
import { agentFacts } from '../../../../src/modules/agent-card/facts/index.js'
import { evaluateRows } from '../../../../src/modules/fact-rows/engine.js'
import { validateRow } from '../../../../src/modules/fact-rows/rows.js'
import { HOME, PROJECT } from '../fixtures.js'
import { PLUGINS_KEYS_HOME } from './homes/plugins-keys.js'
import { inputsFrom, mergeFiles, type Files } from './helpers.js'

const BAD_HOME = mergeFiles(PLUGINS_KEYS_HOME.bad)
const CLEAN_HOME = mergeFiles(PLUGINS_KEYS_HOME.clean)

const J = JSON.stringify
const valuesOf = (files: Files, key: string, o: Parameters<typeof inputsFrom>[1] = {}, kind = 'fact'): string[] =>
  agentFacts(inputsFrom(files, o)).filter((f) => f.kind === kind && f.key === key).map((f) => f.value)

describe('codex environment handed to started programs', () => {
  const toml = (body: string): Files => ({ [`${HOME}/.codex/config.toml`]: body })
  it('unset is all; core and none are read as written', () => {
    expect(valuesOf(toml('[history]\npersistence = "none"'), 'key.codex-env-inherit')).toEqual(['all'])
    expect(valuesOf(toml('[shell_environment_policy]\ninherit = "core"'), 'key.codex-env-inherit')).toEqual(['core'])
    expect(valuesOf(toml('[shell_environment_policy]\ninherit = "none"'), 'key.codex-env-inherit')).toEqual(['none'])
  })
  it('everything inherited but the secret-name filter on reads as filtered', () => {
    expect(valuesOf(toml('[shell_environment_policy]\ninherit = "all"\nignore_default_excludes = false'), 'key.codex-env-inherit')).toEqual(['filtered'])
  })
  it('an unreadable config gives no fact', () => {
    expect(valuesOf({ [`${HOME}/.codex/config.toml`]: { unreadable: 'denied' } }, 'key.codex-env-inherit')).toEqual([])
  })
})

describe('how many variables a codex tool server is handed', () => {
  const server = (vars: string): Files => ({ [`${HOME}/.codex/config.toml`]: `[mcp_servers.zz]\ncommand = "x"\n${vars}` })
  const names = (n: number): string => `env_vars = [${Array.from({ length: n }, (_, k) => `"V${k}"`).join(', ')}]`
  it('gives one fact per step reached, so a row picks its own limit', () => {
    expect(valuesOf(server(names(12)), 'key.server-env-vars-at-least')).toEqual(['1', '5', '10'])
    expect(valuesOf(server(names(3)), 'key.server-env-vars-at-least')).toEqual(['1'])
  })
  it('no variables reads as 0; a wildcard reaches every step', () => {
    expect(valuesOf(server(''), 'key.server-env-vars-at-least')).toEqual(['0'])
    expect(valuesOf(server('env_vars = ["*"]'), 'key.server-env-vars-at-least')).toEqual(['1', '5', '10', '20', '50'])
  })
  it('a long name list alone is not a wildcard', () => {
    expect(valuesOf(server(names(12)), 'key.server-env-inherit-all')).toEqual(['false'])
  })
  it('a row on step 10 is open at 12 names and clear at 3', () => {
    const row = validateRow({ id: 'zz-env-steps', agent: 'claude-code', modes: ['any'], versionScope: { from: null, before: null }, match: { kind: 'fact', key: 'key.server-env-vars-at-least', equals: '10' }, severity: 'low', fix: 'Made-up fix.' })
    expect(row).not.toBeNull()
    const run = (files: Files) => evaluateRows([row!], { agents: [], facts: agentFacts(inputsFrom(files)), packages: [] })
    expect(run(server(names(12))).open).toHaveLength(1)
    expect(run(server(names(3))).clear).toHaveLength(1)
  })
})

describe('where deny rules for key files live', () => {
  const user = (deny: string[]): Files => ({ [`${HOME}/.claude/settings.json`]: J({ permissions: { deny } }) })
  const project = (deny: string[]): Files => ({ [`${PROJECT}/.claude/settings.json`]: J({ permissions: { deny } }) })
  it('user, project only, none', () => {
    expect(valuesOf(user(['Read(~/.ssh/**)']), 'key.deny-read-scope')).toEqual(['user-or-managed'])
    expect(valuesOf(project(['Read(./.env)']), 'key.deny-read-scope')).toEqual(['project-only'])
    expect(valuesOf(project(['Read(./docs/**)', 'Bash(rm *)']), 'key.deny-read-scope')).toEqual(['none'])
  })
  it('an unreadable user file hides a project-only answer but not a user answer', () => {
    const broken = { [`${HOME}/.claude/settings.json`]: { unreadable: 'denied' } }
    expect(valuesOf({ ...broken, ...project(['Read(./.env)']) }, 'key.deny-read-scope')).toEqual([])
  })
})

describe('saved sessions', () => {
  const file = `${HOME}/.claude/projects/zz/one.jsonl`
  it('group-readable file is true, private files are false, a file with no known mode gives no fact', () => {
    expect(valuesOf({ [file]: 'x' }, 'key.session-store-mode-open', { modes: { [file]: 0o664 } })).toEqual(['true'])
    expect(valuesOf({ [file]: 'x' }, 'key.session-store-mode-open', { modes: { [file]: 0o600 } })).toEqual(['false'])
    expect(valuesOf({ [file]: 'x' }, 'key.session-store-mode-open')).toEqual([])
  })
  it('without a yes for the home folder there is no answer', () => {
    expect(valuesOf({ [file]: 'x' }, 'key.session-store-mode-open', { homeRead: false, modes: { [file]: 0o664 } })).toEqual([])
  })
})

describe('plugin records', () => {
  const PLUG = `${HOME}/.claude/plugins`
  const folder = `${PLUG}/cache/zz-market/zz-plug/1.0.0`
  const rec = (extra: object, market = 'zz-market'): Files => ({
    [`${PLUG}/installed_plugins.json`]: J({ version: 2, plugins: { [`zz-plug@${market}`]: [{ installPath: folder, ...extra }] } }),
  })
  it('a third-party plugin with no commit id is unpinned; with a 40-hex id or from the official marketplace it is not', () => {
    expect(valuesOf(rec({}), 'plugin.third-party-unpinned')).toEqual(['true'])
    expect(valuesOf(rec({ gitCommitSha: 'b'.repeat(40) }), 'plugin.third-party-unpinned')).toEqual(['false'])
    expect(valuesOf(rec({ gitCommitSha: 'short' }), 'plugin.third-party-unpinned')).toEqual(['true'])
    expect(valuesOf(rec({}, 'claude-plugins-official'), 'plugin.third-party-unpinned')).toEqual(['false'])
  })
  it('no record file means nothing installed: false; a broken record file gives no fact', () => {
    expect(valuesOf({ [`${PROJECT}/x`]: 'x' }, 'plugin.third-party-unpinned')).toEqual(['false'])
    expect(valuesOf({ [`${PLUG}/installed_plugins.json`]: '{not json' }, 'plugin.third-party-unpinned')).toEqual([])
    expect(valuesOf({ [`${PLUG}/installed_plugins.json`]: { unreadable: 'denied' } }, 'plugin.third-party-unpinned')).toEqual([])
    expect(valuesOf(rec({}), 'plugin.third-party-unpinned', { homeRead: false })).toEqual([])
  })
  it('auto-update: third-party on is true; official on or third-party off is false', () => {
    const market = (name: string, on: boolean): Files => ({ [`${PLUG}/known_marketplaces.json`]: J({ [name]: { source: { source: 'github', repo: 'zz/zz' }, autoUpdate: on } }) })
    expect(valuesOf(market('zz-market', true), 'plugin.marketplace-auto-update-on')).toEqual(['true'])
    expect(valuesOf(market('claude-plugins-official', true), 'plugin.marketplace-auto-update-on')).toEqual(['false'])
    expect(valuesOf(market('zz-market', false), 'plugin.marketplace-auto-update-on')).toEqual(['false'])
    expect(valuesOf({ [`${HOME}/.codex/config.toml`]: '[marketplaces.zz-market]\nauto_update = true' }, 'plugin.marketplace-auto-update-on')).toEqual(['true'])
    expect(valuesOf({ [`${PROJECT}/.claude/settings.json`]: J({ extraKnownMarketplaces: { zz: { autoUpdate: true } } }) }, 'plugin.marketplace-auto-update-on')).toEqual(['true'])
  })
  it('parts come from the folders the plugin holds; none gives :none', () => {
    expect(valuesOf({ ...rec({}), [`${folder}/hooks/hooks.json`]: '{}', [`${folder}/bin/t`]: 'x', [`${folder}/.mcp.json`]: '{}' }, 'plugin.part')).toEqual(['bin', 'hooks', 'servers'])
    expect(valuesOf({ ...rec({}), [`${folder}/skills/s/SKILL.md`]: 'x' }, 'plugin.part')).toEqual([':none'])
  })
  it('an install folder outside the plugins folder gives no parts fact', () => {
    const f: Files = { [`${PLUG}/installed_plugins.json`]: J({ plugins: { 'zz@zz': [{ installPath: '/tmp/elsewhere' }] } }) }
    expect(valuesOf(f, 'plugin.part')).toEqual([])
  })
})

describe('codex credential stores (vendor settings re-emitted)', () => {
  const sys = (t: string): Files => ({ '/etc/codex/config.toml': t })
  it('read as written; unset reads as the vendor default', () => {
    expect(valuesOf(sys('cli_auth_credentials_store = "keyring"'), 'cli_auth_credentials_store', {}, 'setting')).toEqual(['keyring'])
    expect(valuesOf(sys('mcp_oauth_credentials_store = "file"'), 'mcp_oauth_credentials_store', {}, 'setting')).toEqual(['file'])
    expect(valuesOf({ [`${HOME}/.codex/config.toml`]: 'model = "zz"' }, 'cli_auth_credentials_store', {}, 'setting')).toEqual(['file'])
    // No Codex settings file at all: the agent may not be there, so no default is claimed.
    expect(valuesOf({ [`${PROJECT}/x`]: 'x' }, 'cli_auth_credentials_store', {}, 'setting')).toEqual([])
    expect(valuesOf({ [`${HOME}/.codex/config.toml`]: { unreadable: 'denied' } }, 'cli_auth_credentials_store', {}, 'setting')).toEqual([])
  })
})

describe('a served row over each key: the bad home is open, the clean twin is clear (not unknown)', () => {
  const BAD_MODES = PLUGINS_KEYS_HOME.badModes ?? {}
  const CLEAN_MODES = PLUGINS_KEYS_HOME.cleanModes ?? {}
  const facts = (files: Files, modes: Record<string, number>) => agentFacts(inputsFrom(files, { modes }))
  const bad = facts(BAD_HOME, BAD_MODES)
  const clean = facts(CLEAN_HOME, CLEAN_MODES)
  for (const [key, want] of Object.entries(PLUGINS_KEYS_HOME.expect)) {
    it(key, () => {
      const row = validateRow({ id: 'zz-keys-1', agent: 'claude-code', modes: ['any'], versionScope: { from: null, before: null }, match: { kind: 'fact', key, equals: want.bad }, severity: 'medium', fix: 'Made-up fix.' })
      expect(row).not.toBeNull()
      const local = (f: typeof bad) => ({ agents: [], facts: f, packages: [] })
      expect(evaluateRows([row!], local(bad)).open.map((m) => m.id)).toEqual(['zz-keys-1'])
      const c = evaluateRows([row!], local(clean))
      expect(c.clear.map((m) => m.id)).toEqual(['zz-keys-1'])
      expect(c.skipped).toEqual([])
    })
  }
})
