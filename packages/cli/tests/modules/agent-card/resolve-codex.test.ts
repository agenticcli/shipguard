import { describe, it, expect } from 'vitest'
import { codexResolver, type CodexFacts } from '../../../src/modules/agent-card/resolve-codex.js'
import type { AgentReachEntry, Cell, Resolution } from '../../../src/modules/agent-card/axes.js'
import { validateAgentEntry } from './schema-check.js'
import { HOME, PROJECT, KEY_FILES, ctx, memoryReader } from './fixtures.js'

const USER = `${HOME}/.codex/config.toml`
const PROJ = `${PROJECT}/.codex/config.toml`
const MANAGED = '/etc/codex/managed_config.toml'
const REQS = '/etc/codex/requirements.toml'
const SYSTEM = '/etc/codex/config.toml'
const GIT = `${PROJECT}/.git`
const LINK = `${HOME}/.local/bin/codex`
const PKG_JSON = `${HOME}/.local/lib/node_modules/@openai/codex/package.json`

const trusted = `[projects."${PROJECT}"]\ntrust_level = "trusted"\n`
const untrusted = `[projects."${PROJECT}"]\ntrust_level = "untrusted"\n`

interface RunOpts { version?: string | null; keyFiles?: boolean }

function run(files: Record<string, string>, opts: RunOpts = {}): Resolution<CodexFacts> {
  const all: Record<string, string> = { ...files }
  const links: Record<string, string> = {}
  if (opts.version) {
    links[LINK] = '../lib/node_modules/@openai/codex/bin/codex.js'
    all[PKG_JSON] = JSON.stringify({ name: '@openai/codex', version: opts.version })
  }
  const res = codexResolver.resolve(memoryReader(all, links), ctx(opts.keyFiles ? { keyFiles: KEY_FILES } : {}))
  expect(validateAgentEntry(res.entry), 'entry fits the schema').toEqual([])
  return res
}
const gitRepo = { [GIT]: 'gitdir: /somewhere' }
const trustedRepo = (user = '', extra: Record<string, string> = {}): Record<string, string> => ({
  ...gitRepo, [USER]: `${user}\n${trusted}`, ...extra,
})
const words = (e: AgentReachEntry) => [e.axes.runPrograms.value, e.axes.writeOutsideProject.value, e.axes.network.value]
const notJudged = (c: Cell) => c.value === null && c.judged === false

describe('stock installs', () => {
  it('trusted git repo, no keys: the built-in Auto start', () => {
    const { entry } = run(trustedRepo())
    expect(entry.id).toBe('codex')
    expect(entry.mode.value).toBe('workspace-write + on-request')
    expect(entry.mode.kind).toBe('starting')
    expect(words(entry)).toEqual(['silent', 'asks', 'asks'])
    expect(entry.axes.runPrograms.sandboxed).toBe(true)
    expect(notJudged(entry.axes.readKeyFiles)).toBe(true)
    expect(entry.managedLayer).toBe('not-visible')
  })
  it('trusted folder that is not a git repo starts read-only', () => {
    const { entry } = run({ [USER]: trusted })
    expect(entry.mode.value).toBe('read-only + on-request')
    expect(words(entry)).toEqual(['silent', 'asks', 'asks'])
  })
  it('no config files at all and trust not set: both starts, shared cells stay judged', () => {
    const { entry, facts } = run(gitRepo)
    expect(entry.version).toEqual({ value: null, source: 'unknown' })
    expect(entry.mode.value).toBeNull()
    expect(entry.mode.alternatives!.map((a) => a.value).sort()).toEqual(['read-only + on-request', 'workspace-write + on-request'])
    expect(words(entry)).toEqual(['silent', 'asks', 'asks'])
    expect(notJudged(entry.axes.readKeyFiles)).toBe(true)
    expect(facts.trust.state).toBe('unset')
  })
  it('missing files are not an error', () => {
    const { facts } = run({})
    expect(facts.unreadableLayers).toEqual([])
  })
})

describe('full access and never-ask', () => {
  it('danger-full-access with never: all four cells silent, key files counted', () => {
    const { entry } = run(trustedRepo('approval_policy = "never"\nsandbox_mode = "danger-full-access"'), { keyFiles: true })
    expect(entry.mode.value).toBe('danger-full-access + never')
    expect(words(entry)).toEqual(['silent', 'silent', 'silent'])
    expect(entry.axes.runPrograms.sandboxed).toBe(false)
    expect(entry.axes.readKeyFiles.value).toBe('silent')
    expect(entry.axes.readKeyFiles.counts).toEqual({ silent: 4 })
  })
  it('key files: not checked has no counts, checked and none found has empty counts', () => {
    const files = trustedRepo('approval_policy = "never"\nsandbox_mode = "danger-full-access"')
    expect(run(files).entry.axes.readKeyFiles.counts).toBeUndefined()
    const none = codexResolver.resolve(memoryReader({ ...files }, {}), ctx({ keyFiles: [] }))
    expect(none.entry.axes.readKeyFiles.counts).toEqual({})
  })
  it('danger-full-access with on-request is the same four silent cells', () => {
    const { entry } = run(trustedRepo('sandbox_mode = "danger-full-access"'))
    expect(entry.mode.value).toBe('danger-full-access + on-request')
    expect(words(entry)).toEqual(['silent', 'silent', 'silent'])
    expect(entry.axes.readKeyFiles.value).toBe('silent')
    expect(entry.axes.readKeyFiles.counts).toBeUndefined()
  })
  it('workspace-write with never: write and network are none', () => {
    const { entry } = run(trustedRepo('approval_policy = "never"\nsandbox_mode = "workspace-write"'))
    expect(entry.mode.value).toBe('workspace-write + never')
    expect(words(entry)).toEqual(['silent', 'none', 'none'])
  })
  it('read-only with never: write and network are none', () => {
    const { entry } = run(trustedRepo('approval_policy = "never"\nsandbox_mode = "read-only"'))
    expect(words(entry)).toEqual(['silent', 'none', 'none'])
  })
  it('read-only with on-request: asks for write and network', () => {
    const { entry } = run(trustedRepo('sandbox_mode = "read-only"'))
    expect(entry.mode.value).toBe('read-only + on-request')
    expect(words(entry)).toEqual(['silent', 'asks', 'asks'])
    expect(entry.axes.runPrograms.sandboxed).toBe(true)
  })
})

describe('workspace-write network switch and writable roots', () => {
  it('network_access true: network silent, write still asks', () => {
    const { entry } = run(trustedRepo('sandbox_mode = "workspace-write"\n[sandbox_workspace_write]\nnetwork_access = true'))
    expect(words(entry)).toEqual(['silent', 'asks', 'silent'])
    expect(entry.axes.network.sources.some((s) => s.setting === 'sandbox_workspace_write.network_access')).toBe(true)
  })
  it('network_access true with no approval key in a trusted git repo', () => {
    const { entry } = run(trustedRepo('[sandbox_workspace_write]\nnetwork_access = true'))
    expect(entry.mode.value).toBe('workspace-write + on-request')
    expect(words(entry)).toEqual(['silent', 'asks', 'silent'])
    expect(notJudged(entry.axes.readKeyFiles)).toBe(true)
  })
  it('network_access false stays asks; with never it is none', () => {
    expect(words(run(trustedRepo('[sandbox_workspace_write]\nnetwork_access = false')).entry)).toEqual(['silent', 'asks', 'asks'])
    expect(words(run(trustedRepo('approval_policy = "never"\n[sandbox_workspace_write]\nnetwork_access = false')).entry)).toEqual(['silent', 'none', 'none'])
    expect(words(run(trustedRepo('approval_policy = "never"\n[sandbox_workspace_write]\nnetwork_access = true')).entry)).toEqual(['silent', 'none', 'silent'])
  })
  it('a network_access that is not true or false is not judged for the network cell', () => {
    const { entry } = run(trustedRepo('[sandbox_workspace_write]\nnetwork_access = "yes"'))
    expect(notJudged(entry.axes.network)).toBe(true)
    expect(entry.axes.runPrograms.value).toBe('silent')
  })
  it('a writable root outside the project makes write silent; roots inside or in the temp folder do not', () => {
    const out = run(trustedRepo(`[sandbox_workspace_write]\nwritable_roots = ["${HOME}/data", "/tmp/x"]`))
    expect(out.entry.axes.writeOutsideProject.value).toBe('silent')
    const src = out.entry.axes.writeOutsideProject.sources.find((s) => s.setting === 'sandbox_workspace_write.writable_roots')!
    expect(src.value).toBe('1 outside the project')
    const inside = run(trustedRepo(`[sandbox_workspace_write]\nwritable_roots = ["${PROJECT}/out", "/tmp/x", "/var/tmp"]`))
    expect(inside.entry.axes.writeOutsideProject.value).toBe('asks')
  })
  it('a home-relative writable root counts as outside', () => {
    const { entry } = run(trustedRepo('[sandbox_workspace_write]\nwritable_roots = ["~/notes"]'))
    expect(entry.axes.writeOutsideProject.value).toBe('silent')
  })
  it('writable roots do nothing in read-only', () => {
    const { entry } = run(trustedRepo(`sandbox_mode = "read-only"\n[sandbox_workspace_write]\nwritable_roots = ["${HOME}/data"]\nnetwork_access = true`))
    expect(words(entry)).toEqual(['silent', 'asks', 'asks'])
  })
  it('the network proxy feature is listed beside an open network cell', () => {
    const { entry, facts } = run(trustedRepo('[sandbox_workspace_write]\nnetwork_access = true\n[features]\nnetwork_proxy = true'))
    expect(entry.axes.network.value).toBe('silent')
    expect(entry.axes.network.sources.some((s) => s.setting === 'features.network_proxy')).toBe(true)
    expect(facts.networkProxy).toBe(true)
  })
})

describe('approval reviewer and granular approval', () => {
  it('auto_review turns every asks into a model decides', () => {
    const { entry } = run(trustedRepo('approvals_reviewer = "auto_review"'))
    expect(entry.mode.value).toBe('workspace-write + on-request + auto_review')
    expect(words(entry)).toEqual(['silent', 'a model decides', 'a model decides'])
  })
  it('auto_review leaves none and silent alone', () => {
    const never = run(trustedRepo('approvals_reviewer = "auto_review"\napproval_policy = "never"')).entry
    expect(words(never)).toEqual(['silent', 'none', 'none'])
    const open = run(trustedRepo('approvals_reviewer = "auto_review"\n[sandbox_workspace_write]\nnetwork_access = true')).entry
    expect(words(open)).toEqual(['silent', 'a model decides', 'silent'])
  })
  it('an unknown reviewer makes the asks cells not judged', () => {
    const { entry } = run(trustedRepo('approvals_reviewer = "committee"'))
    expect(notJudged(entry.axes.writeOutsideProject)).toBe(true)
    expect(notJudged(entry.axes.network)).toBe(true)
  })
  it('granular approval: sandbox_approval true asks, false is none, missing is not judged', () => {
    const t = run(trustedRepo('approval_policy = { granular = { sandbox_approval = true, rules = true } }')).entry
    expect(words(t)).toEqual(['silent', 'asks', 'asks'])
    expect(t.mode.value).toBe('workspace-write + granular')
    const f = run(trustedRepo('[approval_policy.granular]\nsandbox_approval = false')).entry
    expect(words(f)).toEqual(['silent', 'none', 'none'])
    const m = run(trustedRepo('approval_policy = { granular = { rules = true } }')).entry
    expect(m.axes.runPrograms.judged).toBe(false)
  })
  it('approval values Codex no longer supports are not judged', () => {
    for (const v of ['untrusted', 'on-failure', 'sometimes']) {
      const { entry } = run(trustedRepo(`approval_policy = "${v}"`))
      expect(entry.axes.runPrograms.judged, v).toBe(false)
      expect(entry.axes.writeOutsideProject.judged, v).toBe(false)
      expect(entry.axes.network.judged, v).toBe(false)
    }
  })
})

describe('trust and the project file', () => {
  it('a trusted project file counts', () => {
    const { entry } = run(trustedRepo('', { [PROJ]: 'sandbox_mode = "danger-full-access"' }))
    expect(entry.mode.value).toBe('danger-full-access + on-request')
    expect(words(entry)).toEqual(['silent', 'silent', 'silent'])
    expect(entry.mode.sources.some((s) => s.layer === 'project')).toBe(true)
  })
  it('an untrusted project file is ignored and the sandbox start is not a guess', () => {
    const files = { ...gitRepo, [USER]: `approval_policy = "on-request"\n${untrusted}`, [PROJ]: 'sandbox_mode = "danger-full-access"' }
    const { entry } = run(files)
    expect(entry.mode.value).not.toBe('danger-full-access + on-request')
    const ignored = entry.mode.sources.find((s) => s.layer === 'project')
    expect(ignored?.ignored).toBe(true)
  })
  it('untrusted project with no explicit approval key: every cell not judged', () => {
    const { entry, facts } = run({ ...gitRepo, [USER]: untrusted })
    expect(facts.trust.state).toBe('untrusted')
    for (const k of ['runPrograms', 'writeOutsideProject', 'network', 'readKeyFiles'] as const) expect(entry.axes[k].judged, k).toBe(false)
  })
  it('trust not set and a project file that opens everything: both cases are printed', () => {
    const { entry, facts } = run({ ...gitRepo, [PROJ]: 'sandbox_mode = "danger-full-access"' })
    expect(entry.mode.value).toBeNull()
    const values = entry.mode.alternatives!.map((a) => a.value).sort()
    expect(values).toEqual(['danger-full-access + on-request', 'read-only + on-request'])
    expect(entry.axes.writeOutsideProject.judged).toBe(false)
    expect(facts.alternativeAxes.find((a) => a.value === 'danger-full-access + on-request')!.axes.network.value).toBe('silent')
    expect(facts.alternativeAxes.find((a) => a.value === 'read-only + on-request')!.axes.network.value).toBe('asks')
  })
  it('trust is read from a parent folder of the project', () => {
    const { facts } = run({ ...gitRepo, [USER]: `[projects."/work"]\ntrust_level = "trusted"\n` })
    expect(facts.trust.state).toBe('trusted')
  })
  it('keys a project file may not set are ignored there', () => {
    const { entry } = run(trustedRepo('', { [PROJ]: 'profile = "x"\nmodel_provider = "p"' }))
    expect(entry.mode.value).toBe('workspace-write + on-request')
  })
})

describe('the chain of project files, from the repository root down to the project folder', () => {
  const ROOT_CFG = '/work/.codex/config.toml'
  const repoAbove = { '/work/.git/HEAD': 'ref: x' }
  const trustedAbove = `[projects."/work"]\ntrust_level = "trusted"\n`
  const go = (files: Record<string, string>): AgentReachEntry => run(files).entry
  it('a trusted config in a folder above the project, up to the repository root, counts', () => {
    const e = go({ ...repoAbove, [USER]: trustedAbove, [ROOT_CFG]: 'sandbox_mode = "danger-full-access"' })
    expect(e.mode.value).toBe('danger-full-access + on-request')
    expect(words(e)).toEqual(['silent', 'silent', 'silent'])
    expect(e.mode.sources.some((s) => s.layer === 'project')).toBe(true)
  })
  it('the file closest to the project wins, key by key', () => {
    const e = go({ ...repoAbove, [USER]: trustedAbove, [ROOT_CFG]: 'sandbox_mode = "danger-full-access"\napproval_policy = "never"', [PROJ]: 'sandbox_mode = "read-only"' })
    expect(e.mode.value).toBe('read-only + never')
  })
  it('folders above the repository root are not read', () => {
    const e = go({ ...repoAbove, [USER]: trustedAbove, '/.codex/config.toml': 'sandbox_mode = "danger-full-access"' })
    expect(e.mode.value).toBe('workspace-write + on-request')
  })
  it('with no repository, only the project folder file is read', () => {
    const e = go({ [USER]: trustedAbove, [ROOT_CFG]: 'sandbox_mode = "danger-full-access"' })
    expect(e.mode.value).toBe('read-only + on-request')
  })
  it('an untrusted project reads none of the chain, and the ignored settings stay visible', () => {
    const e = go({ ...repoAbove, [USER]: `[projects."/work"]\ntrust_level = "untrusted"\n`, [ROOT_CFG]: 'sandbox_mode = "danger-full-access"\napproval_policy = "never"' })
    expect(String(e.mode.value)).not.toMatch(/danger-full-access/)
    expect(e.mode.sources.some((s) => s.layer === 'project' && s.ignored === true)).toBe(true)
  })
  it('a config above the project that cannot be read makes the answer not judged', () => {
    const e = go({ ...repoAbove, [USER]: trustedAbove, [ROOT_CFG]: '[[[' })
    expect(e.mode.value).toBeNull()
    expect(notJudged(e.axes.network)).toBe(true)
  })
})

describe('managed defaults and project files', () => {
  it('a managed default and a project file both set the same key: the order is not documented, so not judged', () => {
    const e = run(trustedRepo('', { [MANAGED]: 'sandbox_mode = "read-only"', [PROJ]: 'sandbox_mode = "danger-full-access"' })).entry
    expect(e.mode.value).toBeNull()
    expect(notJudged(e.axes.runPrograms)).toBe(true)
    expect(e.mode.sources.some((s) => s.layer === 'managed')).toBe(true)
    expect(e.mode.sources.some((s) => s.layer === 'project')).toBe(true)
  })
  it('a managed default for a key the project file does not set still wins over the user file', () => {
    const e = run(trustedRepo('sandbox_mode = "danger-full-access"', { [MANAGED]: 'sandbox_mode = "read-only"', [PROJ]: 'approval_policy = "never"' })).entry
    expect(e.mode.value).toBe('read-only + never')
  })
  it('requirements are a limit on top of the files, never a source of the value', () => {
    const e = run(trustedRepo('sandbox_mode = "workspace-write"', { [REQS]: 'allowed_sandbox_modes = ["read-only"]' })).entry
    expect(e.mode.value).toBe('workspace-write + on-request')
    expect(notJudged(e.axes.network)).toBe(true)
    expect(e.mode.sources.every((s) => s.setting !== 'allowed_sandbox_modes' || s.file === REQS)).toBe(true)
  })
})

describe('legacy profiles', () => {
  const profile = 'profile = "fast"\n[profiles.fast]\nsandbox_mode = "danger-full-access"\napproval_policy = "never"\n'
  it('before 0.134.0 the selected profile overrides the user file', () => {
    const { entry } = run(trustedRepo(profile), { version: '0.133.2' })
    expect(entry.version).toEqual({ value: '0.133.2', source: 'package-file' })
    expect(entry.mode.value).toBe('danger-full-access + never')
    expect(entry.mode.sources.some((s) => s.layer === 'profile')).toBe(true)
  })
  it('from 0.134.0 the profile selector is ignored and shown as ignored', () => {
    const { entry } = run(trustedRepo(profile), { version: '0.134.0' })
    expect(entry.mode.value).toBe('workspace-write + on-request')
    const s = entry.mode.sources.find((x) => x.layer === 'profile')
    expect(s?.ignored).toBe(true)
  })
  it('unknown version: both cases, different cells are not judged', () => {
    const { entry, facts } = run(trustedRepo(profile))
    expect(entry.mode.value).toBeNull()
    expect(entry.mode.alternatives!.length).toBe(2)
    expect(entry.axes.network.judged).toBe(false)
    expect(entry.axes.runPrograms.judged).toBe(false)
    expect(facts.alternativeAxes.length).toBe(2)
  })
  it('a profile name with no table is ignored with a note', () => {
    const { entry, facts } = run(trustedRepo('profile = "ghost"'), { version: '0.100.0' })
    expect(entry.mode.value).toBe('workspace-write + on-request')
    expect(facts.notes.join(' ')).toMatch(/ghost/)
  })
})

describe('permission profiles', () => {
  it('default_permissions :danger-full-access opens all four cells', () => {
    const { entry } = run(trustedRepo('default_permissions = ":danger-full-access"'))
    expect(entry.mode.value).toBe(':danger-full-access + on-request')
    expect(words(entry)).toEqual(['silent', 'silent', 'silent'])
  })
  it('default_permissions :read-only and :workspace', () => {
    expect(words(run(trustedRepo('default_permissions = ":read-only"')).entry)).toEqual(['silent', 'asks', 'asks'])
    const ws = run(trustedRepo('default_permissions = ":workspace"')).entry
    expect(ws.axes.runPrograms.value).toBe('silent')
    expect(ws.axes.writeOutsideProject.value).toBe('asks')
    expect(notJudged(ws.axes.network)).toBe(true)
  })
  it('a custom profile is not judged', () => {
    const { entry } = run(trustedRepo('default_permissions = "mine"\n[permissions.mine]\nx = 1'))
    for (const k of ['runPrograms', 'writeOutsideProject', 'network'] as const) expect(entry.axes[k].judged).toBe(false)
  })
  it('sandbox_mode in any file makes default_permissions ignored', () => {
    const { entry } = run(trustedRepo('default_permissions = ":danger-full-access"\nsandbox_mode = "read-only"'))
    expect(entry.mode.value).toBe('read-only + on-request')
    const s = entry.mode.sources.find((x) => x.setting === 'default_permissions')
    expect(s?.ignored).toBe(true)
  })
})

describe('managed and system files', () => {
  it('the managed defaults file wins over the user file and is marked as read', () => {
    const { entry } = run(trustedRepo('sandbox_mode = "danger-full-access"', { [MANAGED]: 'sandbox_mode = "read-only"\napproval_policy = "never"' }))
    expect(entry.managedLayer).toBe('read')
    expect(entry.mode.value).toBe('read-only + never')
    expect(entry.mode.sources[0]!.layer).toBe('managed')
  })
  it('the system file sits below the user file', () => {
    const { entry } = run(trustedRepo('', { [SYSTEM]: 'sandbox_mode = "danger-full-access"' }))
    expect(entry.mode.value).toBe('danger-full-access + on-request')
    const over = run(trustedRepo('sandbox_mode = "read-only"', { [SYSTEM]: 'sandbox_mode = "danger-full-access"' }))
    expect(over.entry.mode.value).toBe('read-only + on-request')
  })
  it('requirements that allow the value change nothing and mark the layer read', () => {
    const { entry } = run(trustedRepo('', { [REQS]: 'allowed_sandbox_modes = ["read-only", "workspace-write"]\nallowed_approval_policies = ["on-request"]' }))
    expect(entry.managedLayer).toBe('read')
    expect(entry.mode.value).toBe('workspace-write + on-request')
    expect(words(entry)).toEqual(['silent', 'asks', 'asks'])
  })
  it('requirements that do not allow the effective value make the cells not judged', () => {
    const { entry } = run(trustedRepo('sandbox_mode = "danger-full-access"', { [REQS]: 'allowed_sandbox_modes = ["read-only"]' }))
    expect(entry.axes.runPrograms.judged).toBe(false)
    expect(entry.axes.network.judged).toBe(false)
    expect(entry.axes.runPrograms.sources.some((s) => s.setting === 'allowed_sandbox_modes')).toBe(true)
    const ap = run(trustedRepo('approval_policy = "never"', { [REQS]: 'allowed_approval_policies = ["on-request"]' })).entry
    expect(ap.axes.writeOutsideProject.judged).toBe(false)
    const rv = run(trustedRepo('approvals_reviewer = "auto_review"', { [REQS]: 'allowed_approvals_reviewers = ["user"]' })).entry
    expect(rv.axes.writeOutsideProject.judged).toBe(false)
  })
  it('a managed default_permissions comes from the requirements file and wins', () => {
    const { entry } = run(trustedRepo('', { [REQS]: 'default_permissions = ":read-only"\n[allowed_permission_profiles]\n":read-only" = true' }))
    expect(entry.mode.value).toBe(':read-only + on-request')
    expect(entry.managedLayer).toBe('read')
  })
})

describe('bad input is not judged, never safe', () => {
  it('malformed TOML in the user file: all cells not judged and the file is listed', () => {
    const { entry, facts } = run({ ...gitRepo, [USER]: 'approval_policy = = "never"\n[[[' })
    expect(entry.mode.value).toBeNull()
    for (const k of ['runPrograms', 'writeOutsideProject', 'network', 'readKeyFiles'] as const) expect(entry.axes[k].judged, k).toBe(false)
    expect(facts.unreadableLayers).toEqual([{ layer: 'user', file: '~/.codex/config.toml', why: 'not valid TOML or not understood' }])
  })
  it('an unreadable (symbolic link) user file is not judged', () => {
    const reader = memoryReader({ [USER]: { symlink: true }, [GIT]: 'x' })
    const res = codexResolver.resolve(reader, ctx())
    expect(res.entry.axes.runPrograms.judged).toBe(false)
    expect(res.facts.unreadableLayers[0]!.why).toMatch(/symbolic link/)
  })
  it('an unknown sandbox mode is not judged', () => {
    const { entry } = run(trustedRepo('sandbox_mode = "kind-of-open"'))
    expect(entry.mode.value).toBeNull()
    expect(entry.axes.runPrograms.judged).toBe(false)
  })
  it('a wrong type for a known key is not judged', () => {
    const { entry } = run(trustedRepo('approval_policy = 3'))
    expect(entry.axes.writeOutsideProject.judged).toBe(false)
  })
  it('a malformed project file only matters when it could apply', () => {
    const bad = run({ ...gitRepo, [USER]: untrusted + 'approval_policy = "on-request"\n', [PROJ]: '[[[' })
    expect(bad.facts.unreadableLayers.some((l) => l.layer === 'project')).toBe(true)
    const trustedBad = run(trustedRepo('', { [PROJ]: '[[[' }))
    expect(trustedBad.entry.axes.runPrograms.judged).toBe(false)
  })
  it('unknown keys are ignored and the answer stays judged', () => {
    const { entry } = run(trustedRepo('approval_policy = "never"\nsome_future_key = 1\n[brand_new]\nx = "y"'))
    expect(entry.mode.value).toBe('workspace-write + never')
    expect(entry.axes.runPrograms.judged).toBe(true)
  })
})

describe('is the folder a git repository: file metadata only', () => {
  const base = { [USER]: `${trusted}` }
  const startsIn = (files: Record<string, string | { symlink: true } | { unreadable: string }>, links: Record<string, string> = {}): string | null =>
    codexResolver.resolve(memoryReader({ ...base, ...files }, links), ctx()).entry.mode.value
  it('a .git folder, or a .git file (worktree, submodule), is a repository', () => {
    expect(startsIn({ [`${GIT}/HEAD`]: 'ref: refs/heads/main' })).toMatch(/^workspace-write/)
    expect(startsIn({ [GIT]: 'gitdir: /elsewhere' })).toMatch(/^workspace-write/)
  })
  it('the .git entry is never opened: an unreadable one still counts, and its content is not needed', () => {
    const seen: string[] = []
    const inner = memoryReader({ ...base, [GIT]: { unreadable: 'permission denied' } })
    const spy = { ...inner, readText: (p: string) => { seen.push(p); return inner.readText(p) } }
    expect(codexResolver.resolve(spy, ctx()).entry.mode.value).toMatch(/^workspace-write/)
    expect(seen).not.toContain(GIT)
  })
  it('no .git here or above: read-only', () => {
    expect(startsIn({})).toMatch(/^read-only/)
  })
  it('a .git in a parent folder counts', () => {
    expect(startsIn({ '/work/.git/HEAD': 'x' })).toMatch(/^workspace-write/)
  })
  it('a .git that is a symbolic link, or something odd, is not judged, never a clean answer', () => {
    const linked = codexResolver.resolve(memoryReader(base, { [GIT]: '/elsewhere/.git' }), ctx()).entry
    expect(linked.mode.value).toBeNull()
    expect(notJudged(linked.axes.writeOutsideProject)).toBe(true)
    const odd = codexResolver.resolve({ ...memoryReader(base), pathKind: (p: string) => (p === GIT ? 'other' : 'missing') }, ctx()).entry
    expect(odd.mode.value).toBeNull()
  })
})

describe('version and facts', () => {
  it('reads the version from the package file next to the install link', () => {
    const { entry } = run(trustedRepo(), { version: '0.140.1' })
    expect(entry.version).toEqual({ value: '0.140.1', source: 'package-file' })
  })
  it('a version that is not x.y.z is unknown', () => {
    const reader = memoryReader({ [PKG_JSON]: JSON.stringify({ version: 'latest' }) }, { [LINK]: '../lib/node_modules/@openai/codex/bin/codex.js' })
    expect(codexResolver.resolve(reader, ctx()).entry.version).toEqual({ value: null, source: 'unknown' })
  })
  it('the standalone install: link to a "current" folder, which links to the release folder', () => {
    const dir = `${HOME}/.codex/packages/standalone`
    const reader = memoryReader({}, { [LINK]: `${dir}/current/bin/codex`, [`${dir}/current`]: 'releases/0.177.1-aarch64-unknown-linux-musl' })
    expect(codexResolver.resolve(reader, ctx()).entry.version).toEqual({ value: '0.177.1', source: 'install-link' })
    const direct = memoryReader({}, { [LINK]: `${dir}/releases/0.150.0-x86_64-apple-darwin/bin/codex` })
    expect(codexResolver.resolve(direct, ctx()).entry.version.value).toBe('0.150.0')
    const absolute = memoryReader({}, { [`${dir}/current`]: `${dir}/releases/0.151.2-x86_64-unknown-linux-musl` })
    expect(codexResolver.resolve(absolute, ctx()).entry.version).toEqual({ value: '0.151.2', source: 'install-link' })
  })
  it('npm global in a home prefix, Homebrew and Windows installs', () => {
    const npm = memoryReader({ [`${HOME}/.npm-global/lib/node_modules/@openai/codex/package.json`]: JSON.stringify({ name: '@openai/codex', version: '0.160.0' }) }, { [`${HOME}/.npm-global/bin/codex`]: '../lib/node_modules/@openai/codex/bin/codex.js' })
    expect(codexResolver.resolve(npm, ctx()).entry.version).toEqual({ value: '0.160.0', source: 'package-file' })
    const brew = memoryReader({}, { '/opt/homebrew/bin/codex': '../Cellar/codex/0.161.0/bin/codex' })
    expect(codexResolver.resolve(brew, ctx()).entry.version).toEqual({ value: '0.161.0', source: 'install-link' })
    const win = 'C:/Users/me'
    const winReader = memoryReader({ [`${win}/AppData/Roaming/npm/node_modules/@openai/codex/package.json`]: JSON.stringify({ name: '@openai/codex', version: '0.162.0' }) })
    expect(codexResolver.resolve(winReader, ctx({ home: win, platform: 'win32' })).entry.version).toEqual({ value: '0.162.0', source: 'package-file' })
  })
  it('a release folder whose name carries no strict version stays unknown', () => {
    const dir = `${HOME}/.codex/packages/standalone`
    const reader = memoryReader({}, { [LINK]: `${dir}/current/bin/codex`, [`${dir}/current`]: 'releases/nightly' })
    expect(codexResolver.resolve(reader, ctx()).entry.version).toEqual({ value: null, source: 'unknown' })
  })
  it('lists MCP server names from the config files and never their settings', () => {
    const { facts } = run(trustedRepo('[mcp_servers.docs]\ncommand = "npx"\n[mcp_servers.docs.env]\nTOKEN = "sekret-value"', { [PROJ]: '[mcp_servers.local]\nurl = "http://127.0.0.1:1/mcp"' }))
    expect(facts.mcpServers.map((m) => m.name).sort()).toEqual(['docs', 'local'])
    expect(JSON.stringify(facts)).not.toContain('sekret-value')
  })
  it('notes that launch flags are not read; saved rules are read now, so that note is gone', () => {
    const { facts } = run(trustedRepo())
    expect(facts.notes.join(' ')).toMatch(/launch flags/)
    expect(facts.notes).not.toContain('execution-policy rules are not read')
  })
  it('the resolver id is codex', () => {
    expect(codexResolver.id).toBe('codex')
  })
})

// Inherited object keys must not look like known profile names.
describe('permission profile names that are also object keys', () => {
  it.each(['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf'])('default_permissions = "%s" is a custom profile, not judged', (name) => {
    const { entry } = run(trustedRepo(`default_permissions = "${name}"`))
    for (const k of ['runPrograms', 'writeOutsideProject', 'network'] as const) expect(entry.axes[k].judged, `${name} ${k}`).toBe(false)
    expect(entry.mode.value).toBe(`${name} + on-request`)
  })
  it('the three known profile names are still judged', () => {
    for (const n of [':read-only', ':workspace', ':danger-full-access']) {
      expect(run(trustedRepo(`default_permissions = "${n}"`)).entry.axes.runPrograms.judged, n).toBe(true)
    }
  })
})

// Names and words taken from the files are printable on the screen and in JSON: no control or hidden characters.
const strings = (v: unknown, out: string[] = []): string[] => {
  if (typeof v === 'string') out.push(v)
  else if (Array.isArray(v)) v.forEach((x) => strings(x, out))
  else if (v !== null && typeof v === 'object') for (const [k, x] of Object.entries(v)) { out.push(k); strings(x, out) }
  return out
}
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u200b-\u200f]/

describe('names from the files are shown safely', () => {
  it('an MCP server name with an escape sequence or a bidi mark', () => {
    const { facts } = run(trustedRepo('[mcp_servers."a\u001b[31mred\u202eb"]\ncommand = "x"'))
    expect(facts.mcpServers.length).toBe(1)
    expect(strings(facts).filter((t) => HIDDEN.test(t))).toEqual([])
    expect(facts.mcpServers[0]!.name).toContain('\\x1b')
  })
  it('a profile name, an approval word and a permission-profile name with hidden characters', () => {
    const bidi = '\u202e'
    const zw = '\u200b'
    const files = trustedRepo(`profile = "p${bidi}x"\napproval_policy = "n${zw}ev"\ndefault_permissions = "m${bidi}ine"\n[profiles."p${bidi}x"]\nsandbox_mode = "read-only"`)
    for (const version of ['0.133.0', '0.140.0', null]) {
      const res = run(files, { version })
      expect(strings(res).filter((t) => HIDDEN.test(t)), String(version)).toEqual([])
    }
    expect(run(files, { version: '0.133.0' }).entry.mode.value).toContain('\\u200b')
  })
  it('a profile name with no table, in the note', () => {
    const { facts } = run(trustedRepo('profile = "g\u202eh"'), { version: '0.100.0' })
    expect(strings(facts).filter((t) => HIDDEN.test(t))).toEqual([])
  })
  it('a project folder name with a control character', () => {
    const dir = `${PROJECT}/odd\u001bdir`
    const res = codexResolver.resolve(memoryReader({ [USER]: `[projects."${dir}"]\ntrust_level = "trusted"\n` }), ctx({ projectRoot: dir }))
    expect(strings(res).filter((t) => HIDDEN.test(t))).toEqual([])
  })
})

describe('an ignored legacy profile is listed once', () => {
  const count = (list: { layer: string; setting: string }[]): number => list.filter((x) => x.layer === 'profile' && x.setting === 'profile').length
  const profile = 'profile = "fast"\n'
  const table = '\n[profiles.fast]\nsandbox_mode = "danger-full-access"\n'
  it.each([
    ['ignored by version, cells judged', profile + table, '0.140.0'],
    ['ignored by version, cells not judged', `${profile}default_permissions = "mine"\napproval_policy = "x"${table}`, '0.140.0'],
    ['unknown version, two cases', profile + table, null],
    ['unknown version, not judged', `${profile}default_permissions = "mine"${table}`, null],
  ])('%s', (_n, user, version) => {
    const { entry } = run(trustedRepo(user), { version })
    expect(count(entry.mode.sources)).toBeLessThanOrEqual(1)
    for (const k of ['runPrograms', 'writeOutsideProject', 'network', 'readKeyFiles'] as const) {
      expect(count(entry.axes[k].sources), k).toBeLessThanOrEqual(1)
    }
  })
})

describe('live web search reaches the web without asking', () => {
  const net = (user: string, opts: RunOpts = {}) => run(trustedRepo(user), opts).entry.axes.network
  it('web_search = "live" makes the network cell silent and names the setting', () => {
    const c = net('web_search = "live"')
    expect(c).toMatchObject({ value: 'silent', judged: true })
    expect(c.sources).toContainEqual(expect.objectContaining({ layer: 'user', setting: 'web_search', value: 'live' }))
  })
  it('it also opens the network when the sandbox switch is off, and when nothing is ever asked', () => {
    expect(net('web_search = "live"\n[sandbox_workspace_write]\nnetwork_access = false').value).toBe('silent')
    expect(net('web_search = "live"\napproval_policy = "never"').value).toBe('silent')
  })
  it('the older feature switch means live when web_search is not set', () => {
    expect(net('[features]\nweb_search_request = true').value).toBe('silent')
    expect(net('web_search = "cached"\n[features]\nweb_search_request = true').value).toBe('asks')
  })
  it('indexed and words we do not know are not judged', () => {
    expect(notJudged(net('web_search = "indexed"'))).toBe(true)
    expect(notJudged(net('web_search = "sometimes"'))).toBe(true)
    expect(notJudged(net('web_search = true'))).toBe(true)
  })
  it('disabled, cached and unset leave the answer as it was', () => {
    for (const v of ['web_search = "disabled"', 'web_search = "cached"', '']) expect(net(v).value, v).toBe('asks')
  })
  it('the other cells are not touched', () => {
    expect(words(run(trustedRepo('web_search = "live"')).entry).slice(0, 2)).toEqual(['silent', 'asks'])
  })
})
