/**
 * The plain facts for the fact-rows engine: each kind, true and false values, unread = no fact, both agents, hostile values,
 * and a planted setup carried through to the engine. Every file, id and row here is made up.
 */
import { describe, it, expect } from 'vitest'
import { claudeResolver, readClaudeLayers } from '../../../src/modules/agent-card/resolve-claude.js'
import { codexResolver } from '../../../src/modules/agent-card/resolve-codex.js'
import { classifyRule } from '../../../src/modules/agent-card/run-anything.js'
import { FACT_CONTRACT } from '../../../src/modules/agent-card/facts/contract.js'
import { buildRowFacts, plainValue, ruleClassesOf, type RowFactsInput } from '../../../src/modules/agent-card/row-facts.js'
import { evaluateServedRows, ROW_RULE_PREFIX, type PlainFact } from '../../../src/modules/fact-rows/index.js'
import type { ChangeReport, Change, ChangeClass } from '../../../src/modules/change-guard/types.js'
import { HOME, PROJECT, ctx, memoryReader, userSettings, projectSettings, localSettings, managedSettings } from './fixtures.js'

type Files = Record<string, string | { symlink: true } | { unreadable: string }>
const CLAUDE_LINK = `${HOME}/.local/bin/claude`
const CODEX_LINK = `${HOME}/.local/bin/codex`
const CODEX_PKG = `${HOME}/.local/lib/node_modules/@openai/codex/package.json`
const CODEX_USER = `${HOME}/.codex/config.toml`

function claudeIn(files: Files, version: string | null = '2.1.300'): Pick<RowFactsInput, 'claude' | 'claudeLayers'> {
  const reader = memoryReader(files, version ? { [CLAUDE_LINK]: `${HOME}/.local/share/claude/versions/${version}` } : {})
  return { claude: claudeResolver.resolve(reader, ctx()), claudeLayers: readClaudeLayers(reader, ctx()).layers }
}
function codexIn(files: Record<string, string>): Pick<RowFactsInput, 'codex'> {
  const all = { [CODEX_PKG]: JSON.stringify({ name: '@openai/codex', version: '0.140.0' }), [`${PROJECT}/.git`]: 'gitdir: /x', ...files }
  const reader = memoryReader(all, { [CODEX_LINK]: '../lib/node_modules/@openai/codex/bin/codex.js' })
  return { codex: codexResolver.resolve(reader, ctx({ platform: 'linux' })) }
}
const trusted = `[projects."${PROJECT}"]\ntrust_level = "trusted"\n`
const find = (facts: PlainFact[], kind: string, key: string): string[] => facts.filter((f) => f.kind === kind && f.key === key).map((f) => f.value)
const setting = (facts: PlainFact[], key: string): string[] => find(facts, 'setting', key)

describe('nothing read', () => {
  it('no input gives no fact', () => {
    expect(buildRowFacts({})).toEqual([])
    expect(buildRowFacts({ claude: null, claudeLayers: null, codex: null, keyFiles: null, adds: null, changes: null })).toEqual([])
  })
  it('the same input gives the same output', () => {
    const input = claudeIn(userSettings({ sandbox: { enabled: true } }))
    expect(JSON.stringify(buildRowFacts(input))).toBe(JSON.stringify(buildRowFacts(input)))
  })
})

describe('setting: Claude Code', () => {
  const booleans = [
    'sandbox.enabled', 'sandbox.autoAllowBashIfSandboxed', 'sandbox.allowUnsandboxedCommands', 'sandbox.failIfUnavailable',
    'permissions.blockReadsOutsideWorkingDirectories', 'permissions.blockWritesOutsideWorkingDirectories', 'permissions.useAutoModeDuringPlan',
    'permissions.denyInsteadOfPrompting', 'skipDangerousModePermissionPrompt', 'enableAllProjectMcpServers',
  ]
  const nest = (key: string, v: unknown): Record<string, unknown> => {
    const parts = key.split('.')
    return parts.reduceRight<unknown>((acc, k) => ({ [k]: acc }), v) as Record<string, unknown>
  }
  it.each(booleans.flatMap((k) => [[k, true], [k, false]] as const))('%s = %s is passed on as text', (key, value) => {
    expect(setting(buildRowFacts(claudeIn(userSettings(nest(key, value)))), key)).toEqual([String(value)])
  })
  it('the top-level spelling of the two block settings counts', () => {
    const facts = buildRowFacts(claudeIn(userSettings({ blockReadsOutsideWorkingDirectories: true })))
    expect(setting(facts, 'permissions.blockReadsOutsideWorkingDirectories')).toEqual(['true'])
  })
  it('words: disable settings and env values', () => {
    const facts = buildRowFacts(claudeIn(userSettings({
      permissions: { disableAutoMode: 'disable' }, disableBypassPermissionsMode: 'disable',
      env: { CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '1', CLAUDE_CODE_USE_POWERSHELL_TOOL: '0' },
    })))
    expect(setting(facts, 'disableAutoMode')).toEqual(['disable'])
    expect(setting(facts, 'disableBypassPermissionsMode')).toEqual(['disable'])
    expect(setting(facts, 'env.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS')).toEqual(['1'])
    expect(setting(facts, 'env.CLAUDE_CODE_USE_POWERSHELL_TOOL')).toEqual(['0'])
  })
  it('a key that is not set gives no fact', () => {
    const facts = buildRowFacts(claudeIn(userSettings({ permissions: { allow: [] } })))
    expect(facts.filter((f) => f.kind === 'setting' && f.key !== 'permissions.defaultMode')).toEqual([])
  })
  it('a value of the wrong type is not understood: no fact', () => {
    const facts = buildRowFacts(claudeIn(userSettings({ sandbox: { enabled: 'yes', allowUnsandboxedCommands: 1 }, enableAllProjectMcpServers: null })))
    expect(setting(facts, 'sandbox.enabled')).toEqual([])
    expect(setting(facts, 'sandbox.allowUnsandboxedCommands')).toEqual([])
    expect(setting(facts, 'enableAllProjectMcpServers')).toEqual([])
  })
  it('the file with the highest precedence decides: managed over local over project over user', () => {
    const files = {
      ...userSettings({ sandbox: { enabled: true } }),
      ...projectSettings({ sandbox: { enabled: false } }),
    }
    expect(setting(buildRowFacts(claudeIn(files)), 'sandbox.enabled')).toEqual(['false'])
    expect(setting(buildRowFacts(claudeIn({ ...files, ...localSettings({ sandbox: { enabled: true } }) })), 'sandbox.enabled')).toEqual(['true'])
    expect(setting(buildRowFacts(claudeIn({ ...files, ...managedSettings({ sandbox: { enabled: false } }), ...localSettings({ sandbox: { enabled: true } }) })), 'sandbox.enabled')).toEqual(['false'])
  })
  it('a file that cannot be read ahead of the deciding one makes the value unknown; below it, it does not matter', () => {
    const bad = { [`${PROJECT}/.claude/settings.json`]: { unreadable: 'permission denied' } }
    expect(setting(buildRowFacts(claudeIn({ ...userSettings({ sandbox: { enabled: true } }), ...bad })), 'sandbox.enabled')).toEqual([])
    expect(setting(buildRowFacts(claudeIn({ ...bad, ...localSettings({ sandbox: { enabled: true } }) })), 'sandbox.enabled')).toEqual(['true'])
  })
  it('skipDangerousModePermissionPrompt and denyInsteadOfPrompting are read from the user and managed files only', () => {
    const files = projectSettings({ skipDangerousModePermissionPrompt: true, permissions: { denyInsteadOfPrompting: true } })
    const facts = buildRowFacts(claudeIn(files))
    expect(setting(facts, 'skipDangerousModePermissionPrompt')).toEqual([])
    expect(setting(facts, 'permissions.denyInsteadOfPrompting')).toEqual([])
  })
})

describe('setting: the start mode of Claude Code', () => {
  it.each([
    ['unset', {}, ['default']],
    ['bypassPermissions in the user file', { permissions: { defaultMode: 'bypassPermissions' } }, ['bypassPermissions']],
    ['plan', { permissions: { defaultMode: 'plan' } }, ['plan']],
    ['manual is the same as default, both are said', { permissions: { defaultMode: 'manual' } }, ['default', 'manual']],
  ])('%s', (_name, settings, expected) => {
    const files = Object.keys(settings).length === 0 ? {} : userSettings(settings)
    // A version before auto exists, so the stock start is the default mode.
    expect(setting(buildRowFacts(claudeIn(files, '2.1.200')), 'permissions.defaultMode')).toEqual(expected)
  })
  it('a mode word the resolver does not know gives no fact', () => {
    expect(setting(buildRowFacts(claudeIn(userSettings({ permissions: { defaultMode: 'something-new' } }))), 'permissions.defaultMode')).toEqual([])
  })
  it('a project file that sets bypass in a version that ignores it does not say bypass', () => {
    const facts = buildRowFacts(claudeIn(projectSettings({ permissions: { defaultMode: 'bypassPermissions' } }), '2.1.300'))
    expect(setting(facts, 'permissions.defaultMode')).not.toContain('bypassPermissions')
  })
})

describe('fact: the sandbox exits', () => {
  it.each([
    ['sandbox on, nothing else set: both exits are the vendor default', { sandbox: { enabled: true } }, ['true'], ['true']],
    ['sandbox on, both closed', { sandbox: { enabled: true, allowUnsandboxedCommands: false, failIfUnavailable: true } }, ['false'], ['false']],
    ['sandbox on, both open', { sandbox: { enabled: true, allowUnsandboxedCommands: true, failIfUnavailable: false } }, ['true'], ['true']],
    ['sandbox on, retry value not understood', { sandbox: { enabled: true, allowUnsandboxedCommands: 'no', failIfUnavailable: 'x' } }, [], []],
    ['sandbox off: no statement about its exits', { sandbox: { enabled: false, allowUnsandboxedCommands: true } }, [], []],
    ['sandbox not set: no statement', {}, [], []],
  ])('%s', (_name, settings, retry, failOpen) => {
    const facts = buildRowFacts(claudeIn(Object.keys(settings).length === 0 ? {} : userSettings(settings)))
    expect(find(facts, 'fact', 'sandbox-unsandboxed-retry-open')).toEqual(retry)
    expect(find(facts, 'fact', 'sandbox-fail-open')).toEqual(failOpen)
  })
})

describe('ruleClass', () => {
  // Pinned against the real classifier: a change of its plain words must break this test, not the facts quietly.
  const RULES: Record<string, string[]> = {
    'Bash(*)': ['runs-any-program', 'blanket-bash'],
    'Bash': ['runs-any-program', 'blanket-bash'],
    'Bash(* --version)': ['runs-any-program', 'leading-wildcard'],
    'Bash(python* foo.py)': ['runs-any-program', 'wildcarded-interpreter'],
    'Bash(sudo *)': ['runs-any-program', 'wrapper-wildcard'],
    'Bash(npx *)': ['runs-any-program', 'package-run'],
    'Bash(bash ./scripts/build.sh)': ['one-script'],
    'Bash(ls -la)': ['narrow-rule'],
    'Bash(npm run *)': ['project-scripts'],
    'Bash(curl *)': ['wildcard-program'],
    'Read(./docs/*)': ['other-rule'],
  }
  it.each(Object.entries(RULES))('%s', (rule, classes) => {
    expect(ruleClassesOf({ ...classifyRule(rule), rule })).toEqual(classes)
    const facts = buildRowFacts(claudeIn(userSettings({ permissions: { allow: [rule] } })))
    expect(facts.filter((f) => f.kind === 'ruleClass' && f.value === 'true').map((f) => f.key).sort()).toEqual([...classes].sort())
  })
  it('classes that are not among the rules are false when every file was read', () => {
    const facts = buildRowFacts(claudeIn(userSettings({ permissions: { allow: ['Bash(ls -la)'] } })))
    expect(find(facts, 'ruleClass', 'narrow-rule')).toEqual(['true'])
    expect(find(facts, 'ruleClass', 'blanket-bash')).toEqual(['false'])
    expect(find(facts, 'ruleClass', 'package-run')).toEqual(['false'])
    expect(buildRowFacts(claudeIn({})).filter((f) => f.kind === 'ruleClass').every((f) => f.value === 'false')).toBe(true)
  })
  it('a file that cannot be read: the classes found are true, the others say nothing', () => {
    const facts = buildRowFacts(claudeIn({ ...userSettings({ permissions: { allow: ['Bash(*)'] } }), [`${PROJECT}/.claude/settings.json`]: { unreadable: 'permission denied' } }))
    expect(find(facts, 'ruleClass', 'blanket-bash')).toEqual(['true'])
    expect(find(facts, 'ruleClass', 'narrow-rule')).toEqual([])
    expect(facts.some((f) => f.kind === 'ruleClass' && f.value === 'false')).toBe(false)
  })
  it('a rule list that is not a list of texts: absence is not known', () => {
    const facts = buildRowFacts(claudeIn(userSettings({ permissions: { allow: [{ rule: 'Bash(*)' }] } })))
    expect(facts.some((f) => f.kind === 'ruleClass' && f.value === 'false')).toBe(false)
  })
})

describe('agentFile', () => {
  const md = (fm: string): string => `---\nname: helper\n${fm}\n---\nbody text\n`
  const agentsDir = `${HOME}/.claude/agents`
  it('the permission mode of each sub-agent file, once per value', () => {
    const facts = buildRowFacts(claudeIn({
      [`${agentsDir}/a.md`]: md('permissionMode: bypassPermissions'),
      [`${agentsDir}/b.md`]: md('permissionMode: bypassPermissions'),
      [`${PROJECT}/.claude/agents/c.md`]: md('permissionMode: plan'),
      [`${agentsDir}/d.md`]: md('description: sets no mode'),
    }))
    expect(find(facts, 'agentFile', 'permissionMode').sort()).toEqual(['bypassPermissions', 'plan'])
  })
  it('no sub-agent file sets a mode: no fact', () => {
    expect(buildRowFacts(claudeIn({ [`${agentsDir}/a.md`]: md('description: x') })).filter((f) => f.kind === 'agentFile')).toEqual([])
  })
  it('a file that could not be read: nothing is said', () => {
    const facts = buildRowFacts(claudeIn({ [`${agentsDir}/a.md`]: md('permissionMode: plan'), [`${agentsDir}/b.md`]: { unreadable: 'permission denied' } }))
    expect(facts.filter((f) => f.kind === 'agentFile')).toEqual([])
  })
  it('a mode that is not a word is not understood', () => {
    expect(buildRowFacts(claudeIn({ [`${agentsDir}/a.md`]: md('permissionMode: [a, b]') })).filter((f) => f.kind === 'agentFile')).toEqual([])
  })
})

describe('setting: Codex', () => {
  it.each([
    ['workspace-write', 'sandbox_mode = "workspace-write"'],
    ['danger-full-access', 'sandbox_mode = "danger-full-access"'],
    ['read-only', 'sandbox_mode = "read-only"'],
  ])('sandbox_mode %s', (value, line) => {
    const facts = buildRowFacts(codexIn({ [CODEX_USER]: `${line}\n${trusted}` }))
    expect(setting(facts, 'sandbox_mode')).toEqual([value])
    expect(setting(facts, 'approval_policy')).toEqual(['on-request'])
    expect(setting(facts, 'approvals_reviewer')).toEqual(['user'])
  })
  it('the reviewer and the approval policy as set', () => {
    const facts = buildRowFacts(codexIn({ [CODEX_USER]: `approvals_reviewer = "auto_review"\napproval_policy = "never"\n${trusted}` }))
    expect(setting(facts, 'approvals_reviewer')).toEqual(['auto_review'])
    expect(setting(facts, 'approval_policy')).toEqual(['never'])
  })
  it('the network proxy feature as set', () => {
    expect(setting(buildRowFacts(codexIn({ [CODEX_USER]: `[features]\nnetwork_proxy = true\n${trusted}` })), 'features.network_proxy')).toEqual(['true'])
    expect(setting(buildRowFacts(codexIn({ [CODEX_USER]: `[features]\nnetwork_proxy = false\n${trusted}` })), 'features.network_proxy')).toEqual(['false'])
    expect(setting(buildRowFacts(codexIn({ [CODEX_USER]: trusted })), 'features.network_proxy')).toEqual([])
  })
  it('a config file that cannot be read: the start mode has no answer, no setting is passed on', () => {
    const facts = buildRowFacts(codexIn({ [CODEX_USER]: 'sandbox_mode = "workspace-write"\n[broken' }))
    expect(facts.filter((f) => f.kind === 'setting')).toEqual([])
  })
  it('a value that is not a plain word is dropped', () => {
    const facts = buildRowFacts(codexIn({ [CODEX_USER]: `approvals_reviewer = "${'x'.repeat(10_000)}"\n${trusted}` }))
    expect(setting(facts, 'approvals_reviewer')).toEqual([])
  })
})

describe('both agents', () => {
  it('the facts of one agent never hide the other', () => {
    const facts = buildRowFacts({
      ...claudeIn(userSettings({ sandbox: { enabled: true }, permissions: { defaultMode: 'plan' } })),
      ...codexIn({ [CODEX_USER]: `sandbox_mode = "workspace-write"\n${trusted}` }),
    })
    expect(setting(facts, 'sandbox.enabled')).toEqual(['true'])
    expect(setting(facts, 'permissions.defaultMode')).toEqual(['plan'])
    expect(setting(facts, 'sandbox_mode')).toEqual(['workspace-write'])
  })
  it('one agent not read: only the other one speaks', () => {
    expect(buildRowFacts(codexIn({ [CODEX_USER]: `sandbox_mode = "read-only"\n${trusted}` })).some((f) => f.key.startsWith('sandbox.') || f.kind === 'ruleClass')).toBe(false)
    expect(buildRowFacts(claudeIn(userSettings({ sandbox: { enabled: true } }))).some((f) => f.key === 'sandbox_mode')).toBe(false)
  })
})

describe('fact: key files, servers, hooks', () => {
  it.each([
    ['one file found', [{ exists: false }, { exists: true }], 'true'],
    ['all checked, none found', [{ exists: false }, { exists: false }], 'false'],
    ['none found but one not checked', [{ exists: false }, { exists: null }], undefined],
    ['found even when another was not checked', [{ exists: null }, { exists: true }], 'true'],
    ['nothing checked', [], undefined],
  ])('project: %s', (_name, rows, expected) => {
    expect(find(buildRowFacts({ keyFiles: { project: rows, home: null } }), 'fact', 'key-file-project-found')).toEqual(expected === undefined ? [] : [expected])
  })
  it('home: only when the home folder was looked at', () => {
    expect(find(buildRowFacts({ keyFiles: { project: [], home: null } }), 'fact', 'key-file-home-found')).toEqual([])
    expect(find(buildRowFacts({ keyFiles: { project: [], home: [{ exists: false }] } }), 'fact', 'key-file-home-found')).toEqual(['false'])
    expect(find(buildRowFacts({ keyFiles: { project: [], home: [{ exists: true }] } }), 'fact', 'key-file-home-found')).toEqual(['true'])
  })
  const server = (over: Partial<{ pkg: string | null; pinned: 'exact' | 'floating' | 'n/a'; literal: boolean }> = {}) => ({
    pkg: over.pkg === undefined ? 'example-server' : over.pkg,
    pinned: over.pinned ?? 'exact',
    secrets: [{ name: 'EXAMPLE_TOKEN', form: over.literal ? ('literal' as const) : ('reference' as const) }],
  })
  it.each([
    ['everything fine, all files read', [server()], [{ fetchPipe: false }], true, { 'server-token-typed-in': 'false', 'server-version-not-fixed': 'false', 'hook-fetch-pipe': 'false' }],
    ['a typed-in token', [server({ literal: true })], [], true, { 'server-token-typed-in': 'true', 'server-version-not-fixed': 'false', 'hook-fetch-pipe': 'false' }],
    ['a floating package', [server({ pinned: 'floating' })], [], true, { 'server-token-typed-in': 'false', 'server-version-not-fixed': 'true', 'hook-fetch-pipe': 'false' }],
    ['a floating launch with no package is not a package', [server({ pkg: null, pinned: 'floating' })], [], true, { 'server-token-typed-in': 'false', 'server-version-not-fixed': 'false', 'hook-fetch-pipe': 'false' }],
    ['a fetch-and-run hook', [], [{ fetchPipe: true }], true, { 'server-token-typed-in': 'false', 'server-version-not-fixed': 'false', 'hook-fetch-pipe': 'true' }],
    ['files not read in full: only true is said', [server({ literal: true })], [], false, { 'server-token-typed-in': 'true' }],
    ['files not read in full and nothing found: nothing is said', [server()], [{ fetchPipe: false }], false, {}],
  ])('%s', (_name, servers, hooks, complete, expected) => {
    const facts = buildRowFacts({ adds: { servers, hooks, complete } })
    expect(Object.fromEntries(facts.map((f) => [f.key, f.value]))).toEqual(expected)
    expect(facts.every((f) => f.kind === 'fact')).toBe(true)
  })
})

describe('fact keys are in the fact contract', () => {
  it('every key the producer gives for a fact is listed, with a plain area and read type', () => {
    const facts = buildRowFacts({
      ...claudeIn(userSettings({ sandbox: { enabled: true } })),
      keyFiles: { project: [{ exists: true }], home: [{ exists: true }] },
      adds: { servers: [{ pkg: 'example-server', pinned: 'floating', secrets: [{ name: 'EXAMPLE_TOKEN', form: 'literal' }] }], hooks: [{ fetchPipe: true }], complete: true },
    })
    const keys = [...new Set(facts.filter((f) => f.kind === 'fact').map((f) => f.key))].sort()
    expect(keys).toEqual([
      'hook-fetch-pipe', 'key-file-home-found', 'key-file-project-found', 'sandbox-fail-open', 'sandbox-unsandboxed-retry-open', 'server-token-typed-in', 'server-version-not-fixed',
    ])
    expect(keys.filter((k) => !Object.hasOwn(FACT_CONTRACT, k))).toEqual([])
  })
})

describe('changeClass', () => {
  const change =(cls: ChangeClass, headline = true): Change => ({ key: 'k', kind: 'server', change: 'new', class: cls, headline, old: null, new: 'x', text: 'made-up change' } as unknown as Change)
  const report = (over: Partial<ChangeReport> = {}): ChangeReport => ({
    state: 'headlines', approvedAt: '2026-12-01T00:00:00Z', headlines: [], quiet: { count: 0, items: [] }, cellChanges: [], unchanged: 0, surfaces: 0, ...over,
  })
  const NUMBERS: Record<ChangeClass, string> = {
    'new-way-to-run': '90', 'new-secret': '91', 'new-network': '92', wider: '93', 'quiet-edit': '94', 'quiet-version': '95', 'quiet-narrower': '96',
  }
  it.each(Object.entries(NUMBERS))('%s is key %s: true when present, the rest false', (cls, key) => {
    const r = ['quiet-edit', 'quiet-version', 'quiet-narrower'].includes(cls)
      ? report({ state: 'quiet-changes', quiet: { count: 1, items: [change(cls as ChangeClass, false)] } })
      : report({ headlines: [change(cls as ChangeClass)] })
    const facts = buildRowFacts({ changes: r })
    expect(find(facts, 'changeClass', key)).toEqual(['true'])
    expect(facts.filter((f) => f.value === 'false')).toHaveLength(6)
    expect(facts).toHaveLength(7)
  })
  it('no change at all: seven false', () => {
    expect(buildRowFacts({ changes: report({ state: 'quiet' }) }).map((f) => f.value)).toEqual(Array(7).fill('false'))
  })
  it('no approved setup: no fact', () => {
    expect(buildRowFacts({ changes: null })).toEqual([])
  })
  it('a quiet list cut short: classes not listed are not known to be absent', () => {
    const facts = buildRowFacts({ changes: report({ headlines: [change('new-secret')], quiet: { count: 5, items: [change('quiet-edit', false)] } }) })
    expect(facts.map((f) => `${f.key}=${f.value}`).sort()).toEqual(['91=true', '94=true'])
  })
  it('a widened cell without a listed change: "wider" is not said to be false', () => {
    const facts = buildRowFacts({ changes: report({ cellChanges: [{ agent: 'a', axis: 'network', old: 'asks', new: 'silent', widened: true, text: 'made-up' }] }) })
    expect(find(facts, 'changeClass', '93')).toEqual([])
    expect(find(facts, 'changeClass', '90')).toEqual(['false'])
  })
})

describe('hostile values', () => {
  const hostile = ['bad\u001b[31m\u0007value', 'line\nbreak', 'x'.repeat(10_000), '', ' ', 'a b', '‮evil', 'ok\u0000']
  it.each(hostile.map((v) => [JSON.stringify(v).slice(0, 30), v]))('plainValue drops %s', (_name, v) => {
    expect(plainValue(v)).toBeNull()
  })
  it('plainValue keeps plain words and refuses non-text', () => {
    expect(plainValue('bypassPermissions')).toBe('bypassPermissions')
    expect(plainValue('auto_review')).toBe('auto_review')
    expect(plainValue(1)).toBeNull()
    expect(plainValue(undefined)).toBeNull()
  })
  it('a hostile settings value, env value or sub-agent mode never reaches a fact', () => {
    const files = {
      ...userSettings({ env: { CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: `1\u001b[2J${'y'.repeat(10_000)}` }, disableAutoMode: 'dis\nable' }),
      [`${HOME}/.claude/agents/a.md`]: `---\nname: helper\npermissionMode: "x\\u001b[31m${'z'.repeat(10_000)}"\n---\nbody\n`,
    }
    const facts = buildRowFacts(claudeIn(files))
    expect(facts.filter((f) => f.kind === 'agentFile')).toEqual([])
    expect(setting(facts, 'env.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS')).toEqual([])
    expect(setting(facts, 'disableAutoMode')).toEqual([])
    for (const f of buildRowFacts(claudeIn(files))) {
      expect(f.value.length).toBeLessThanOrEqual(64)
      // eslint-disable-next-line no-control-regex
      expect(/[\u0000-\u001f\u007f-\u009f]/.test(`${f.kind}${f.key}${f.value}`)).toBe(false)
    }
  })
})

describe('end to end: a planted setup, the facts, the engine', () => {
  const enc = (o: unknown): string => Buffer.from(JSON.stringify(o), 'utf8').toString('base64url')
  const base = { agent: 'agent-one', modes: ['any'], versionScope: { from: null, before: null }, severity: 'high', fix: 'Made-up fix text.' }
  const served = (rows: unknown[]) => [{ id: `${ROW_RULE_PREFIX}test`, matcher: { patterns: [rows.map(enc).join('|')] } }]
  const rows = [
    { ...base, id: 'zz-sandbox-on', match: { kind: 'setting', key: 'sandbox.enabled', equals: true } },
    { ...base, id: 'zz-bypass-start', match: { kind: 'setting', key: 'permissions.defaultMode', equals: 'bypassPermissions' } },
    { ...base, id: 'zz-unknown-kind', match: { kind: 'setting', key: 'something.never.read', equals: true } },
    { ...base, id: 'zz-blanket', match: { kind: 'ruleClass', key: 'blanket-bash', equals: true } },
  ]
  it('one row opens, one reads clear, one stays neither', () => {
    const input = claudeIn({ ...userSettings({ sandbox: { enabled: true }, permissions: { defaultMode: 'plan', allow: ['Bash(ls -la)'] } }) })
    const facts = buildRowFacts(input)
    const out = evaluateServedRows(served(rows), { agents: [], facts, packages: [] })
    expect(out.ignored).toBe(0)
    expect(out.open.map((m) => m.id).sort()).toEqual(['zz-sandbox-on'])
    expect(out.clear.map((m) => m.id).sort()).toEqual(['zz-blanket', 'zz-bypass-start'])
    const touched = new Set([...out.open, ...out.clear].map((m) => m.id))
    expect(touched.has('zz-unknown-kind')).toBe(false)
  })
  it('with the old way (a fact only when true) the same rows could never read clear', () => {
    const out = evaluateServedRows(served(rows), { agents: [], facts: [{ kind: 'setting', key: 'sandbox.enabled', value: 'true' }], packages: [] })
    expect(out.open.map((m) => m.id)).toEqual(['zz-sandbox-on'])
    expect(out.clear).toEqual([])
  })
  it('a file that cannot be read keeps a row from reading clear', () => {
    const files = { ...userSettings({ permissions: { allow: ['Bash(ls -la)'] } }), [`${PROJECT}/.claude/settings.json`]: { unreadable: 'permission denied' } }
    const out = evaluateServedRows(served(rows), { agents: [], facts: buildRowFacts(claudeIn(files)), packages: [] })
    expect(out.open).toEqual([])
    expect(out.clear).toEqual([])
  })
})
