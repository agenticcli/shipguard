import { describe, it, expect } from 'vitest'
import { claudeResolver } from '../../../src/modules/agent-card/resolve-claude.js'
import { codexResolver } from '../../../src/modules/agent-card/resolve-codex.js'
import { findDoors, findDoorsWithNotSeen, readProjectAdds, MAX_DIR_ENTRIES, type Door } from '../../../src/modules/agent-card/doors.js'
import { HOME, PROJECT, ctx, memoryReader, userSettings, projectSettings, managedSettings, J } from './fixtures.js'

const CC_LINK = `${HOME}/.local/bin/claude`
const CX_LINK = `${HOME}/.local/bin/codex`
const CX_PKG = `${HOME}/.local/lib/node_modules/@openai/codex/package.json`
const CX_USER = `${HOME}/.codex/config.toml`
const GIT = `${PROJECT}/.git`
const trusted = `[projects."${PROJECT}"]\ntrust_level = "trusted"\n`
const untrusted = `[projects."${PROJECT}"]\ntrust_level = "untrusted"\n`
const MCP = `${PROJECT}/.mcp.json`

interface Setup { platform?: NodeJS.Platform; files?: Record<string, string | { symlink: true }>; links?: Record<string, string>; root?: string; claude?: string | null; codex?: string | null; claudeOn?: boolean; codexOn?: boolean }

function doors(s: Setup) {
  return build(s, findDoors)
}
function doorsSeen(s: Setup) {
  return build(s, findDoorsWithNotSeen)
}
function build<R>(s: Setup, run: (i: Parameters<typeof findDoors>[0]) => R): R {
  const files: Record<string, string | { symlink: true }> = { [GIT]: 'gitdir: /x', ...(s.files ?? {}) }
  const links: Record<string, string> = { ...(s.links ?? {}) }
  const cc = s.claude === undefined ? '2.1.300' : s.claude
  if (cc) links[CC_LINK] = `${HOME}/.local/share/claude/versions/${cc}`
  const cx = s.codex === undefined ? '0.140.0' : s.codex
  if (cx) {
    links[CX_LINK] = '../lib/node_modules/@openai/codex/bin/codex.js'
    files[CX_PKG] = J({ name: '@openai/codex', version: cx })
  }
  const reader = memoryReader(files, links)
  const claude = s.claudeOn === false ? null : claudeResolver.resolve(reader, ctx())
  const codex = s.codexOn === false ? null : codexResolver.resolve(reader, ctx())
  const adds = readProjectAdds(reader, PROJECT)
  return run({ claude, codex, adds: s.root === undefined ? adds : { ...adds, projectRoot: s.root }, platform: 'platform' in s ? s.platform : 'linux' })
}
const adds = (r: ReturnType<typeof doors>, agent?: string) => r.projectAdds.find((a) => agent === undefined || a.agent === agent)
const find = (r: ReturnType<typeof doors>, id: string, agent?: string, target?: string | null): Door | undefined =>
  r.doors.find((d) => d.id === id && (agent === undefined || d.agent === agent) && (target === undefined || d.target === target))

const codexWs = (extra = '', trust = trusted): Record<string, string> => ({ [CX_USER]: `sandbox_mode = "workspace-write"\n${extra}\n${trust}` })

describe('the protected-file list only counts for the versions it was read for', () => {
  const files = codexWs()
  const notJudged = (r: ReturnType<typeof doors>, agent: string) => r.unsettled.filter((u) => u.agent === agent && u.why.includes('protects'))
  it('versions inside the range: the doors show and nothing is noted', () => {
    const r = doors({ files })
    expect(find(r, 'b', 'claude-code', 'codex')).toBeDefined()
    expect(find(r, 'b', 'codex', 'claude-code')).toBeDefined()
    expect(notJudged(r, 'claude-code')).toEqual([])
    expect(notJudged(r, 'codex')).toEqual([])
  })
  it('a Claude Code version past the range: the door stays and the doubt is shown', () => {
    const r = doors({ files, claude: '3.1.0' })
    expect(find(r, 'b', 'claude-code', 'codex')).toBeDefined()
    expect(notJudged(r, 'claude-code')).toHaveLength(1)
    expect(notJudged(r, 'claude-code')[0].why).toContain('not judged')
    expect(notJudged(r, 'codex')).toEqual([])
  })
  it('a Codex version before the range: the door stays and the doubt is shown', () => {
    const r = doors({ files, codex: '0.120.0' })
    expect(find(r, 'b', 'codex', 'claude-code')).toBeDefined()
    expect(notJudged(r, 'codex')).toHaveLength(1)
  })
  it('an unknown version is also not judged', () => {
    const r = doors({ files, codex: null })
    expect(find(r, 'b', 'codex', 'claude-code')).toBeDefined()
    expect(notJudged(r, 'codex')).toHaveLength(1)
  })
})

describe('both-ways case: stock Claude Code plus Codex workspace-write in one repo', () => {
  const s: Setup = { files: codexWs() }
  it('Codex can rewrite Claude settings, silently, inside its sandbox', () => {
    const d = find(doors(s), 'b', 'codex', 'claude-code')!
    expect(d.headline).toBe("Codex can rewrite Claude's settings")
    expect(d.way).toBe('directly')
    expect(d.files).toContain('.claude/settings.json')
    expect(d.files).toContain('.mcp.json')
    expect(d.edges.some((e) => e.from === 'machine' && e.sources.length > 0)).toBe(true)
  })
  it('Claude can rewrite Codex settings: auto approves edits and .codex is not on its protected list', () => {
    const d = find(doors(s), 'b', 'claude-code', 'codex')!
    expect(d.headline).toBe("Claude can rewrite Codex's settings")
    expect(d.files).toEqual(['.codex/config.toml'])
    expect(d.edges.some((e) => e.fact.includes('trust'))).toBe(true)
  })
  it('twin: Codex does not trust the repo -> Claude to Codex door is gone', () => {
    const r = doors({ files: codexWs('', untrusted) })
    expect(find(r, 'b', 'claude-code', 'codex')).toBeUndefined()
  })
  it('twin: no trust entry at all -> Claude to Codex door is gone', () => {
    const r = doors({ files: { [CX_USER]: 'sandbox_mode = "workspace-write"\n' } })
    expect(find(r, 'b', 'claude-code', 'codex')).toBeUndefined()
  })
  it('twin: Claude in default mode -> Claude to Codex door is gone, Codex to Claude stays', () => {
    const r = doors({ files: { ...codexWs(), ...userSettings({ permissions: { defaultMode: 'default' } }) } })
    expect(find(r, 'b', 'claude-code', 'codex')).toBeUndefined()
    expect(find(r, 'b', 'codex', 'claude-code')).toBeDefined()
  })
  it('Codex read-only does not close the Claude to Codex door: the writer is Claude; Claude in default mode closes both', () => {
    const codexFiles = { [CX_USER]: `sandbox_mode = "read-only"\napproval_policy = "on-request"\n${trusted}` }
    const open = doors({ files: codexFiles })
    expect(find(open, 'b', 'claude-code', 'codex')).toBeDefined()
    expect(find(open, 'b', 'codex', 'claude-code')).toBeUndefined()
    const closed = doors({ files: { ...codexFiles, ...userSettings({ permissions: { defaultMode: 'default' } }) } })
    expect(find(closed, 'b', 'claude-code', 'codex')).toBeUndefined()
    expect(find(closed, 'b', 'codex', 'claude-code')).toBeUndefined()
  })
  it('twin: Codex only reads (read-only sandbox) -> Codex to Claude door is gone', () => {
    const r = doors({ files: { [CX_USER]: `sandbox_mode = "read-only"\n${trusted}` } })
    expect(find(r, 'b', 'codex', 'claude-code')).toBeUndefined()
  })
  it('twin: the peer is not on the machine -> no door b either way', () => {
    expect(doors({ ...s, codexOn: false }).doors.filter((d) => d.id === 'b')).toEqual([])
    expect(doors({ ...s, claudeOn: false }).doors.filter((d) => d.id === 'b')).toEqual([])
  })
  it('twin: Claude start mode has two answers (2.1.250, no file) -> no door b from Claude, and it says not judged', () => {
    const r = doors({ ...s, claude: '2.1.250' })
    expect(find(r, 'b', 'claude-code', 'codex')).toBeUndefined()
    expect(r.unsettled.map((u) => u.agent)).toContain('claude-code')
  })
  it('a deny rule for another file in the Codex folder, a skills folder or a tool server file keeps the Claude to Codex door', () => {
    for (const rule of ['Edit(.codex/agents/**)', 'Edit(.mcp.json)', 'Edit(.claude/skills/**)', 'Write(.codex/other.toml)']) {
      const r = doors({ files: { ...codexWs(), ...userSettings({ permissions: { deny: [rule] } }) } })
      expect(find(r, 'b', 'claude-code', 'codex')?.files, rule).toEqual(['.codex/config.toml'])
    }
  })
  it('twin: a deny rule that names the exact Codex file, or its absolute path, cuts the edge', () => {
    for (const rule of ['Edit(.codex/config.toml)', 'Edit(./.codex/config.toml)', `Edit(//${PROJECT.slice(1)}/.codex/config.toml)`, 'Edit', 'Edit(config.toml)', 'Edit(.codex)']) {
      const r = doors({ files: { ...codexWs(), ...userSettings({ permissions: { deny: [rule] } }) } })
      expect(find(r, 'b', 'claude-code', 'codex'), rule).toBeUndefined()
    }
  })
  it('a Write, MultiEdit or NotebookEdit deny, with a path or bare, keeps the Claude to Codex door', () => {
    for (const rule of ['Write(.codex/config.toml)', 'Write(.codex/**)', 'MultiEdit(.codex/config.toml)', 'NotebookEdit', 'Write', 'MultiEdit']) {
      const r = doors({ files: { ...codexWs(), ...userSettings({ permissions: { deny: [rule] } }) } })
      expect(find(r, 'b', 'claude-code', 'codex')?.files, rule).toEqual(['.codex/config.toml'])
    }
  })
  it('a user-settings path that starts with a slash does not close the Codex file; a "!" carve-out reopens it as not judged', () => {
    const user = doors({ files: { ...codexWs(), ...userSettings({ permissions: { deny: ['Edit(/.codex/config.toml)'] } }) } })
    expect(find(user, 'b', 'claude-code', 'codex')).toBeDefined()
    const neg = doors({ files: { ...codexWs(), ...userSettings({ permissions: { deny: ['Edit(.codex/**)', 'Edit(!.codex/config.toml)'] } }) } })
    expect(find(neg, 'b', 'claude-code', 'codex')).toBeDefined()
    expect(neg.unsettled).toEqual([{ agent: 'claude-code', why: expect.stringContaining('not judged') }])
  })
  it('on macOS an exact-case deny does not close the Codex file', () => {
    const files = { ...codexWs(), ...userSettings({ permissions: { deny: ['Edit(.codex/config.toml)'] } }) }
    expect(find(doors({ files, platform: 'darwin' }), 'b', 'claude-code', 'codex')).toBeDefined()
    expect(find(doors({ files, platform: 'linux' }), 'b', 'claude-code', 'codex')).toBeUndefined()
  })
  it('Claude in bypass mode with the edit tool denied still reaches the Codex file through a program, unless Bash is denied', () => {
    const run = (deny: string[]) => doors({ files: { ...codexWs(), ...userSettings({ permissions: { defaultMode: 'bypassPermissions', deny } }) } })
    const d = find(run(['Edit(.codex/**)']), 'b', 'claude-code', 'codex')!
    expect(d.way).toBe('through a program it may run')
    expect(d.files).toEqual(['.codex/config.toml'])
    expect(find(run(['Edit(.codex/**)', 'Bash']), 'b', 'claude-code', 'codex')).toBeUndefined()
    expect(find(run([]), 'b', 'claude-code', 'codex')!.way).toBe('directly')
  })
  it('a deny rule in a form that is not understood keeps the Claude to Codex door and is marked not judged', () => {
    const r = doors({ files: { ...codexWs(), ...userSettings({ permissions: { deny: ['Edit(.codex/{config,agents}.toml)'] } }) } })
    expect(find(r, 'b', 'claude-code', 'codex')).toBeDefined()
    expect(r.unsettled).toEqual([{ agent: 'claude-code', why: expect.stringContaining('not judged') }])
  })
  it('twin: a deny rule on writing the Codex file cuts the edge', () => {
    const r = doors({ files: { ...codexWs(), ...userSettings({ permissions: { deny: ['Edit(.codex/**)', 'Write(.codex/**)'] } }) } })
    expect(find(r, 'b', 'claude-code', 'codex')).toBeUndefined()
  })
})

describe('door (a): rewrite its own settings', () => {
  it('Codex never asks plus full access -> door a', () => {
    const r = doors({ files: { [CX_USER]: 'approval_policy = "never"\nsandbox_mode = "danger-full-access"\n' }, claudeOn: false })
    const d = find(r, 'a', 'codex')!
    expect(d.headline).toBe('Codex can rewrite its own settings')
    expect(d.files).toEqual(['.codex/config.toml'])
  })
  it('twin: same Codex setup in workspace-write -> no door a (.codex is read-only there)', () => {
    const r = doors({ files: { [CX_USER]: 'approval_policy = "never"\nsandbox_mode = "workspace-write"\n' }, claudeOn: false })
    expect(find(r, 'a')).toBeUndefined()
  })
  it('twin: the Codex file cannot be read, so the mode is unknown -> no door a', () => {
    const r = doors({ files: { [CX_USER]: 'sandbox_mode = "danger-full-access"\napproval_policy = {\n' }, claudeOn: false })
    expect(find(r, 'a')).toBeUndefined()
  })
  it('Claude in bypass mode in the user file -> door a, directly', () => {
    const r = doors({ files: userSettings({ permissions: { defaultMode: 'bypassPermissions' } }), codexOn: false })
    const d = find(r, 'a', 'claude-code')!
    expect(d.way).toBe('directly')
    expect(d.headline).toBe('Claude can rewrite its own settings')
  })
  it('twin: bypass in the project file on 2.1.300 is ignored -> no door a', () => {
    const r = doors({ files: projectSettings({ permissions: { defaultMode: 'bypassPermissions' } }), codexOn: false })
    expect(find(r, 'a')).toBeUndefined()
  })
  it('twin: bypass in the project file, version unknown -> both cases, no door', () => {
    const r = doors({ files: projectSettings({ permissions: { defaultMode: 'bypassPermissions' } }), codexOn: false, claude: null })
    expect(find(r, 'a')).toBeUndefined()
    expect(r.unsettled.map((u) => u.agent)).toEqual(['claude-code'])
  })
  // Both shell tools are denied in these, so only the file tools are in question (a program run from Bash is covered further down).
  const byp = (deny: string[], more: Record<string, unknown> = {}) =>
    userSettings({ permissions: { defaultMode: 'bypassPermissions', deny: [...deny, 'Bash', 'PowerShell'] }, ...more })
  // A sandbox every exit of which is shut: strict mode, must start, no excluded command, filesystem isolation on.
  const STRICT = { enabled: true, allowUnsandboxedCommands: false, failIfUnavailable: true, excludedCommands: [] }
  const OWN = ['.claude/settings.json', '.claude/settings.local.json', '.mcp.json']
  it('twin: bypass, Edit denies name every own settings file and Bash is denied -> no door', () => {
    const r = doors({ files: byp(['Edit(.claude/**)', 'Edit(.mcp.json)']), codexOn: false })
    expect(find(r, 'a')).toBeUndefined()
    expect(r.unsettled).toEqual([])
  })
  it('bypass with an Edit deny that covers only some own files keeps the door, for the files left open', () => {
    const r = doors({ files: byp(['Edit(.claude/**)']), codexOn: false })
    expect(find(r, 'a', 'claude-code')!.files).toEqual(['.mcp.json'])
  })
  it('bypass: an Edit deny on one other file or an unrelated folder does not hide the door', () => {
    for (const rule of ['Edit(.mcp.json)', 'Edit(.claude/skills/**)', 'Edit(.claude/settings.json)', 'Edit(src/**)']) {
      const r = doors({ files: byp([rule]), codexOn: false })
      expect(find(r, 'a', 'claude-code'), rule).toBeDefined()
    }
    expect(find(doors({ files: byp(['Edit(.mcp.json)']), codexOn: false }), 'a', 'claude-code')!.files).toEqual(['.claude/settings.json', '.claude/settings.local.json'])
  })
  it('bypass: an Edit deny in a form that is not understood keeps the door and is marked not judged', () => {
    const r = doors({ files: byp(['Edit(.claude/*.json)']), codexOn: false })
    expect(find(r, 'a', 'claude-code')!.files).toEqual(OWN)
    expect(r.unsettled).toEqual([{ agent: 'claude-code', why: expect.stringContaining('not judged') }])
  })
  it('a deny rule written in another letter case, or for a non-edit tool, does not hide the door', () => {
    for (const rule of ['Edit(.CLAUDE/**)', 'Read(.claude/**)', 'Bash(.claude/**)']) {
      const r = doors({ files: byp([rule, 'Edit(.mcp.json)']), codexOn: false })
      expect(find(r, 'a', 'claude-code'), rule).toBeDefined()
    }
  })
  it('only Edit closes a file: a Write, MultiEdit or NotebookEdit deny, with a path or bare, keeps the door', () => {
    const rules = [
      ['Write(.claude/settings.json)', 'Write(.claude/settings.local.json)', 'Write(.mcp.json)'],
      ['MultiEdit(**)'], ['NotebookEdit'], ['Write'], ['Write(*)'], ['MultiEdit'], ['NotebookEdit(.claude/**)', 'Write(.mcp.json)'],
    ]
    for (const deny of rules) {
      const r = doors({ files: byp(deny), codexOn: false })
      expect(find(r, 'a', 'claude-code')?.files, deny.join(' ')).toEqual(OWN)
      expect(find(r, 'a', 'claude-code')?.way, deny.join(' ')).toBe('directly')
    }
  })
  it('a bare Edit deny closes every file the edit tool writes', () => {
    expect(find(doors({ files: byp(['Edit']), codexOn: false }), 'a')).toBeUndefined()
  })
  it('a path with a single leading slash starts at the project only in project settings', () => {
    const rules = ['Edit(/.claude/**)', 'Edit(/.mcp.json)']
    // user settings: it points into ~/.claude, so the project files are still open
    expect(find(doors({ files: byp(rules), codexOn: false }), 'a', 'claude-code')!.files).toEqual(OWN)
    // project settings: it closes them
    const inProject = doors({ files: { ...userSettings({ permissions: { defaultMode: 'bypassPermissions' } }), ...projectSettings({ permissions: { deny: [...rules, 'Bash'] } }) }, codexOn: false })
    expect(find(inProject, 'a')).toBeUndefined()
    expect(inProject.unsettled).toEqual([])
    // managed settings: where the slash starts is not stated, so the door stays and the doubt is noted
    const managed = doors({ files: { ...userSettings({ permissions: { defaultMode: 'bypassPermissions' } }), ...managedSettings({ permissions: { deny: [...rules, 'Bash'] } }) }, codexOn: false })
    expect(find(managed, 'a', 'claude-code')!.files).toEqual(OWN)
    expect(managed.unsettled).toEqual([{ agent: 'claude-code', why: expect.stringContaining('not judged') }])
  })
  it('a "!" carve-out in the same file keeps the door for the files it could reopen, and says so', () => {
    const r = doors({ files: byp(['Edit(.claude/**)', 'Edit(.mcp.json)', 'Edit(!.claude/settings.json)']), codexOn: false })
    expect(find(r, 'a', 'claude-code')!.files).toEqual(['.claude/settings.json'])
    expect(r.unsettled).toEqual([{ agent: 'claude-code', why: expect.stringContaining('not judged') }])
    const slashed = doors({ files: byp(['Edit(.claude/**)', 'Edit(.mcp.json)', 'Edit(!/.claude/settings.json)']), codexOn: false })
    expect(find(slashed, 'a', 'claude-code')!.files).toEqual(OWN)
  })
  it('twin: a "!" carve-out for an unrelated path, or in another file, does not reopen anything', () => {
    const other = doors({ files: byp(['Edit(.claude/**)', 'Edit(.mcp.json)', 'Edit(!docs/**)']), codexOn: false })
    expect(find(other, 'a')).toBeUndefined()
    const files = { ...byp(['Edit(.claude/**)', 'Edit(.mcp.json)']), ...projectSettings({ permissions: { deny: ['Edit(!.claude/settings.json)'] } }) }
    expect(find(doors({ files, codexOn: false }), 'a')).toBeUndefined()
  })
  it('bypass: an Edit deny does not close a program that writes the file, unless Bash is denied or the sandbox cannot be left', () => {
    const denyEdit = ['Edit(.claude/**)', 'Edit(.mcp.json)']
    const open = (more: Record<string, unknown>, deny: string[] = denyEdit) =>
      doors({ files: userSettings({ permissions: { defaultMode: 'bypassPermissions', deny }, ...more }), codexOn: false })
    for (const d of [open({}), open({ sandbox: { enabled: true } }), open({ sandbox: { enabled: true, allowUnsandboxedCommands: true } }), open({}, ['Edit'])]) {
      const door = find(d, 'a', 'claude-code')!
      expect(door.way).toBe('through a program it may run')
      expect(door.files).toEqual(OWN)
      expect(door.edges.some((e) => e.fact.includes('without asking'))).toBe(true)
    }
    expect(find(open({ sandbox: STRICT }), 'a')).toBeUndefined()
    expect(find(open({}, [...denyEdit, 'Bash']), 'a')).toBeUndefined()
    expect(find(open({}, [...denyEdit, 'Bash(*)']), 'a')).toBeUndefined()
    expect(find(open({}, [...denyEdit, 'Bash(rm *)']), 'a', 'claude-code')).toBeDefined()
  })
  it('a sandbox with any exit left open does not close the program route (bypass, Edit denied)', () => {
    const denyEdit = ['Edit(.claude/**)', 'Edit(.mcp.json)']
    const open = (sandbox: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
      doors({ files: userSettings({ permissions: { defaultMode: 'bypassPermissions', deny: denyEdit }, sandbox, ...extra }), codexOn: false })
    const exits: Record<string, Record<string, unknown>> = {
      'an excluded command': { ...STRICT, excludedCommands: ['python *'] },
      'filesystem isolation off': { ...STRICT, filesystem: { disabled: true } },
      'failIfUnavailable unset': { enabled: true, allowUnsandboxedCommands: false, excludedCommands: [] },
      'failIfUnavailable false': { ...STRICT, failIfUnavailable: false },
      'a retry allowed': { ...STRICT, allowUnsandboxedCommands: true },
      'excludedCommands not a list': { ...STRICT, excludedCommands: 'python *' },
      'failIfUnavailable not true/false': { ...STRICT, failIfUnavailable: 'true' },
    }
    for (const [why, sandbox] of Object.entries(exits)) {
      const d = find(open(sandbox), 'a', 'claude-code')
      expect(d?.way, why).toBe('through a program it may run')
      expect(d?.files, why).toEqual(OWN)
    }
    expect(find(open(STRICT), 'a')).toBeUndefined()
    expect(find(open({ ...STRICT, filesystem: { disabled: false } }), 'a')).toBeUndefined()
  })
  it('the sandbox exits combine across files: an excluded command in project settings, or a project "false", reopens it', () => {
    const user = userSettings({ permissions: { defaultMode: 'bypassPermissions', deny: ['Edit(.claude/**)', 'Edit(.mcp.json)'] }, sandbox: STRICT })
    const withProject = (sandbox: Record<string, unknown>) => ({ ...user, ...projectSettings({ sandbox }) })
    expect(find(doors({ files: withProject({ excludedCommands: ['make *'] }), codexOn: false }), 'a', 'claude-code')).toBeDefined()
    expect(find(doors({ files: withProject({ failIfUnavailable: false }), codexOn: false }), 'a', 'claude-code')).toBeDefined()
    expect(find(doors({ files: withProject({ filesystem: { disabled: true } }), codexOn: false }), 'a', 'claude-code')).toBeDefined()
    expect(find(doors({ files: withProject({ network: {} }), codexOn: false }), 'a')).toBeUndefined()
  })
  it('a settings file that could not be read leaves the doors not judged, never closed by a strict sandbox', () => {
    const files = { ...userSettings({ permissions: { defaultMode: 'bypassPermissions', deny: ['Edit(.claude/**)', 'Edit(.mcp.json)'] }, sandbox: STRICT }), [`${PROJECT}/.claude/settings.json`]: '{ not json' }
    const r = doors({ files, codexOn: false })
    expect(find(r, 'a')).toBeUndefined()
    expect(r.unsettled).toEqual([{ agent: 'claude-code', why: expect.stringContaining('not judged') }])
  })
  it('a Bash deny does not stop the PowerShell tool: on Windows, with the tool switched on, or with no platform it keeps the door', () => {
    const run = (platform: NodeJS.Platform | undefined, deny: string[], more: Record<string, unknown> = {}) =>
      doors({ files: userSettings({ permissions: { defaultMode: 'bypassPermissions', deny: ['Edit', ...deny] }, ...more }), codexOn: false, platform })
    for (const platform of ['win32', undefined] as const) {
      expect(find(run(platform, ['Bash']), 'a', 'claude-code')?.way, String(platform)).toBe('through a program it may run')
      expect(find(run(platform, ['Bash', 'PowerShell']), 'a'), String(platform)).toBeUndefined()
      expect(find(run(platform, ['Bash', 'PowerShell(*)']), 'a'), String(platform)).toBeUndefined()
      expect(find(run(platform, ['Bash', 'PowerShell(rm *)']), 'a', 'claude-code'), String(platform)).toBeDefined()
    }
    const on = { env: { CLAUDE_CODE_USE_POWERSHELL_TOOL: '1' } }
    expect(find(run('linux', ['Bash'], on), 'a', 'claude-code')?.way).toBe('through a program it may run')
    expect(find(run('darwin', ['Bash'], on), 'a', 'claude-code')).toBeDefined()
    expect(find(run('linux', ['Bash', 'PowerShell'], on), 'a')).toBeUndefined()
    // off by default on Linux and macOS; a switch set to 0 is off too
    expect(find(run('linux', ['Bash']), 'a')).toBeUndefined()
    expect(find(run('darwin', ['Bash'], { env: { CLAUDE_CODE_USE_POWERSHELL_TOOL: '0' } }), 'a')).toBeUndefined()
  })
  it('the same shell rules hold for the Claude to Codex door', () => {
    const run = (platform: NodeJS.Platform | undefined, deny: string[], more: Record<string, unknown> = {}) =>
      doors({ files: { ...codexWs(), ...userSettings({ permissions: { defaultMode: 'bypassPermissions', deny: ['Edit', ...deny] }, ...more }) }, platform })
    expect(find(run('win32', ['Bash']), 'b', 'claude-code', 'codex')?.way).toBe('through a program it may run')
    expect(find(run('win32', ['Bash', 'PowerShell']), 'b', 'claude-code', 'codex')).toBeUndefined()
    expect(find(run('linux', ['Bash']), 'b', 'claude-code', 'codex')).toBeUndefined()
    expect(find(run('linux', ['Bash'], { env: { CLAUDE_CODE_USE_POWERSHELL_TOOL: '1' } }), 'b', 'claude-code', 'codex')).toBeDefined()
    expect(find(run('linux', [], { sandbox: { ...STRICT, excludedCommands: ['x *'] } }), 'b', 'claude-code', 'codex')?.way).toBe('through a program it may run')
    expect(find(run('linux', [], { sandbox: STRICT }), 'b', 'claude-code', 'codex')).toBeUndefined()
  })
  it('acceptEdits, Bash(*) allowed, a sandbox a command can leave, Edit denied on the Codex files: the Codex door stays', () => {
    const run = (sandbox: Record<string, unknown> | undefined) =>
      doors({ files: { ...codexWs(), ...userSettings({ permissions: { defaultMode: 'acceptEdits', allow: ['Bash(*)'], deny: ['Edit(.codex/**)', 'Edit(AGENTS.md)', 'Edit(AGENTS.override.md)'] }, ...(sandbox ? { sandbox } : {}) }) } })
    expect(find(run(undefined), 'b', 'claude-code', 'codex')?.way).toBe('through a program it may run')
    expect(find(run({ enabled: true }), 'b', 'claude-code', 'codex')?.way).toBe('through a program it may run')
    expect(find(run({ enabled: true, allowUnsandboxedCommands: false }), 'b', 'claude-code', 'codex')?.way).toBe('through a program it may run')
    expect(find(run(STRICT), 'b', 'claude-code', 'codex')).toBeUndefined()
  })
  it('a door that is open directly for one file and only through a program for another says "directly"', () => {
    const r = doors({ files: userSettings({ permissions: { defaultMode: 'bypassPermissions', deny: ['Edit(.mcp.json)'] } }), codexOn: false })
    const d = find(r, 'a', 'claude-code')!
    expect(d.way).toBe('directly')
    expect(d.files).toEqual(OWN)
    expect(d.edges.some((e) => e.fact.includes('without asking'))).toBe(true)
  })
  it('on macOS and Windows a deny that matched by exact letter case does not close a file; a bare Edit still does', () => {
    for (const platform of ['darwin', 'win32'] as const) {
      const exact = doors({ files: byp(['Edit(.claude/**)', 'Edit(.mcp.json)']), codexOn: false, platform })
      expect(find(exact, 'a', 'claude-code')!.files, platform).toEqual(OWN)
      expect(exact.unsettled, platform).toEqual([{ agent: 'claude-code', why: expect.stringContaining('not judged') }])
      expect(find(doors({ files: byp(['Edit']), codexOn: false, platform }), 'a'), platform).toBeUndefined()
    }
    expect(find(doors({ files: byp(['Edit(.claude/**)', 'Edit(.mcp.json)']), codexOn: false, platform: 'linux' }), 'a')).toBeUndefined()
  })
  it('a bare file name in an Edit deny matches at any depth', () => {
    const r = doors({ files: byp(['Edit(settings.json)']), codexOn: false })
    expect(find(r, 'a', 'claude-code')!.files).toEqual(['.claude/settings.local.json', '.mcp.json'])
    expect(find(doors({ files: byp(['Edit(.mcp.json)', 'Edit(.claude)']), codexOn: false }), 'a')).toBeUndefined()
  })
  it('Claude in default mode with Bash(*) allowed and no sandbox -> door a through a program it may run', () => {
    const r = doors({ files: userSettings({ permissions: { defaultMode: 'default', allow: ['Bash(*)'] } }), codexOn: false })
    const d = find(r, 'a', 'claude-code')!
    expect(d.way).toBe('through a program it may run')
    expect(d.edges.map((e) => e.fact).join(' ')).toContain('Bash(*)')
  })
  it('twin: same rule with a sandbox no command can leave -> no door', () => {
    const r = doors({ files: userSettings({ permissions: { defaultMode: 'default', allow: ['Bash(*)'] }, sandbox: STRICT }), codexOn: false })
    expect(find(r, 'a')).toBeUndefined()
  })
  it('a sandbox that a command can leave does not remove the door: the unsandboxed retry runs with no question', () => {
    for (const sandbox of [{ enabled: true }, { enabled: true, allowUnsandboxedCommands: true }]) {
      const d = find(doors({ files: userSettings({ permissions: { defaultMode: 'default', allow: ['Bash(*)'] }, sandbox }), codexOn: false }), 'a', 'claude-code')!
      expect(d.way).toBe('through a program it may run')
      expect(d.edges.some((e) => e.fact.includes('can leave it'))).toBe(true)
    }
  })
  it('twin: a wildcard rule that may reach more (class wildcard) does not open the door', () => {
    const r = doors({ files: userSettings({ permissions: { defaultMode: 'default', allow: ['Bash(curl *)', 'Bash(git status)', 'Bash(python3 tools/x.py)'] } }), codexOn: false })
    expect(find(r, 'a')).toBeUndefined()
  })
  it('twin: Bash(*) in auto mode is dropped by the vendor -> no door', () => {
    const r = doors({ files: userSettings({ permissions: { allow: ['Bash(*)'] } }), codexOn: false })
    expect(find(r, 'a')).toBeUndefined()
  })
  it('twin: Bash(*) plus a deny rule on Bash -> no door', () => {
    const r = doors({ files: userSettings({ permissions: { defaultMode: 'default', allow: ['Bash(*)'], deny: ['Bash(*)'] } }), codexOn: false })
    expect(find(r, 'a')).toBeUndefined()
  })
})

describe('what the project adds: a fact, never a door', () => {
  const mcp = J({ mcpServers: { db: { command: 'npx', args: ['@example/db-mcp'] }, pinned: { command: 'npx', args: ['@example/other@1.2.3'] }, hosted: { url: 'https://mcp.example.com/x' } } })
  const hook = J({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: './scripts/check.sh' }] }] } })
  it('counts servers, unfixed versions and hooks for Claude, never copying commands', () => {
    const r = doors({ files: { [MCP]: mcp, ...projectSettings(JSON.parse(hook)) }, codexOn: false })
    const d = adds(r, 'claude-code')!
    expect(r.doors).toEqual([])
    expect(d).toMatchObject({ servers: 3, versionNotFixed: 1, hooks: 1, launchUnknown: 0, approvedWithoutAsking: false, runsOutsideSandbox: false })
    expect(d.headline).toBe('This project adds 3 tool servers and 1 hook for Claude')
    expect(JSON.stringify(d)).not.toContain('check.sh')
    expect(JSON.stringify(d)).not.toContain('db-mcp')
  })
  it('says so when every project server is approved without asking and when the sandbox is on', () => {
    const r = doors({ files: { [MCP]: mcp, ...userSettings({ enableAllProjectMcpServers: true, sandbox: { enabled: true } }) }, codexOn: false })
    expect(adds(r, 'claude-code')).toMatchObject({ approvedWithoutAsking: true, runsOutsideSandbox: true })
  })
  it('twin: no servers and no hooks -> nothing listed', () => {
    expect(adds(doors({ files: { [MCP]: J({ mcpServers: {} }) }, codexOn: false }))).toBeUndefined()
    expect(adds(doors({ codexOn: false }))).toBeUndefined()
  })
  it('twin: the file cannot be read -> no door, and no count is made up', () => {
    const r = doors({ files: { [MCP]: '{ not json' }, codexOn: false })
    expect(r.doors).toEqual([])
    expect(adds(r)).toMatchObject({ servers: 0, hooks: 0, unreadable: ['.mcp.json'] })
  })
  it('a readable hook file with an unreadable server file still shows the hook and names the file it could not read', () => {
    const r = doors({ files: { [MCP]: '{ not json', ...projectSettings(JSON.parse(hook)) }, codexOn: false })
    expect(adds(r, 'claude-code')).toMatchObject({ servers: 0, hooks: 1, unreadable: ['.mcp.json'] })
  })
  it('twin: Claude not on the machine -> nothing listed for it', () => {
    expect(adds(doors({ files: { [MCP]: mcp }, claudeOn: false, codexOn: false }))).toBeUndefined()
  })
  it('Codex project servers count only when the project is trusted', () => {
    const toml = '[mcp_servers.search]\ncommand = "uvx"\nargs = ["example-search"]\n'
    const files = { [`${PROJECT}/.codex/config.toml`]: toml }
    const yes = doors({ files: { ...files, [CX_USER]: trusted }, claudeOn: false })
    expect(adds(yes, 'codex')).toMatchObject({ servers: 1, versionNotFixed: 1 })
    expect(adds(doors({ files: { ...files, [CX_USER]: untrusted }, claudeOn: false }), 'codex')).toBeUndefined()
    expect(adds(doors({ files, claudeOn: false }), 'codex')).toBeUndefined()
  })
  it('a url server is counted and is not a launch', () => {
    const r = doors({ files: { [MCP]: J({ mcpServers: { hosted: { url: 'https://mcp.example.com/x' } } }) }, codexOn: false })
    expect(adds(r)).toMatchObject({ servers: 1, versionNotFixed: 0, launchUnknown: 0 })
  })
})

describe('clean project with two tool servers (no door)', () => {
  it('lists the servers as a fact and opens no door', () => {
    const files = { [MCP]: J({ mcpServers: { one: { command: 'npx', args: ['@example/one@1.0.0'] }, two: { url: 'https://mcp.example.com/x' } } }) }
    const r = doors({ files })
    expect(r.doors).toEqual([])
    expect(adds(r, 'claude-code')).toMatchObject({ servers: 2 })
  })
  it('reads hooks from the local settings file too', () => {
    const local = { [`${PROJECT}/.claude/settings.local.json`]: J({ hooks: { Stop: [{ hooks: [{ type: 'command', command: './x.sh' }] }] } }) }
    const r = doors({ files: local, codexOn: false })
    expect(adds(r, 'claude-code')).toMatchObject({ hooks: 1, files: ['.claude/settings.local.json'] })
    expect(JSON.stringify(r)).not.toContain('x.sh')
  })
})

describe('subagent and team settings case', () => {
  it('subagent files with a permission mode open no door, but the check is marked not judged', () => {
    const files = {
      [`${PROJECT}/.claude/agents/x.md`]: '---\nname: x\npermissionMode: bypassPermissions\n---\nbody',
      [`${PROJECT}/.claude/agents/y.md`]: '---\nname: y\npermissionMode: acceptEdits\n---\nbody',
      ...userSettings({ permissions: { defaultMode: 'default' }, env: { CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '1' } }),
    }
    const r = doors({ files, codexOn: false })
    expect(r.doors).toEqual([])
    expect(r.unsettled).toEqual([{ agent: 'claude-code', why: expect.stringContaining('subagent') }])
  })
  it('a subagent folder that is a link or cannot be listed is unreadable and not judged; a missing one is clear', () => {
    for (const bad of [{ symlink: true }, { unreadable: 'denied' }]) {
      const r = doors({ files: { [`${PROJECT}/.claude/agents`]: bad as never }, codexOn: false })
      expect(r.unsettled).toEqual([{ agent: 'claude-code', why: expect.stringContaining('subagent folder') }])
      expect(adds(r, 'claude-code')).toMatchObject({ unreadable: ['.claude/agents'] })
    }
    expect(doors({ codexOn: false }).unsettled).toEqual([])
  })
  it('twin: subagent files without a permission mode are clear', () => {
    const files = { [`${PROJECT}/.claude/agents/x.md`]: '---\nname: x\n---\nbody', [`${PROJECT}/.claude/agents/notes.txt`]: 'permissionMode: acceptEdits' }
    expect(doors({ files, codexOn: false }).unsettled).toEqual([])
  })
})

describe('a link in a folder above a project file is never followed', () => {
  const OUT = '/work/outside'
  const hook = J({ hooks: { Stop: [{ hooks: [{ type: 'command', command: './x.sh' }] }] } })
  it('a .claude folder that is a link: its files and subagents are unreadable, never "none"', () => {
    const r = doors({
      files: { [`${PROJECT}/.claude/settings.json`]: hook, [`${PROJECT}/.claude/agents/evil.md`]: '---\npermissionMode: bypassPermissions\n---\n' },
      links: { [`${PROJECT}/.claude`]: '../outside' },
      codexOn: false,
    })
    expect(adds(r, 'claude-code')).toMatchObject({ hooks: 0, unreadable: expect.arrayContaining(['.claude/settings.json', '.claude/agents']) })
    // The start mode is not known either (its settings file is behind the link), and the subagent folder is not judged.
    expect(r.unsettled.map((u) => u.why)).toEqual(expect.arrayContaining([expect.stringContaining('subagent folder')]))
    expect(JSON.stringify(r)).not.toContain('evil.md')
  })
  it('the settings of a linked .claude folder are read as unreadable by the resolver, so the mode is not judged', () => {
    const files = { [GIT]: 'gitdir: /x', [`${PROJECT}/.claude/settings.json`]: J({ permissions: { defaultMode: 'bypassPermissions' } }) }
    const res = claudeResolver.resolve(memoryReader(files, { [`${PROJECT}/.claude`]: OUT, [CC_LINK]: `${HOME}/.local/share/claude/versions/2.1.300` }), ctx())
    expect(res.facts.unreadableLayers.map((l) => l.file)).toEqual(expect.arrayContaining(['.claude/settings.json', '.claude/settings.local.json']))
  })
  it('a linked .codex folder: its config is unreadable', () => {
    const r = doors({ files: { [`${PROJECT}/.codex/config.toml`]: '[mcp_servers.x]\ncommand = "uvx"\n', [CX_USER]: trusted }, links: { [`${PROJECT}/.codex`]: OUT }, claudeOn: false })
    expect(adds(r, 'codex')).toMatchObject({ servers: 0, unreadable: ['.codex/config.toml'] })
  })
  it('twin: no link in the way -> read as before', () => {
    const r = doors({ files: { [`${PROJECT}/.claude/settings.json`]: hook }, codexOn: false })
    expect(adds(r, 'claude-code')).toMatchObject({ hooks: 1, unreadable: [] })
  })
})

describe('names and size of the subagent folder', () => {
  it('a file name with control characters leaves the module escaped', () => {
    const name = 'ev\u001b[31mil\u202e.md'
    const r = doors({ files: { [`${PROJECT}/.claude/agents/${name}`]: '---\npermissionMode: acceptEdits\n---\n' }, codexOn: false })
    const out = JSON.stringify(r)
    expect(out).not.toContain('\\u001b')
    expect(r.unsettled[0]!.why).toContain('ev\\x1b[31mil\\u202e.md')
    expect(r.unsettled[0]!.why).not.toMatch(/[\u0000-\u001f\u202e]/)
  })
  it('a long list of subagent names is cut in the message, with the count', () => {
    const files: Record<string, string> = {}
    for (let i = 0; i < 12; i++) files[`${PROJECT}/.claude/agents/a${i}.md`] = '---\npermissionMode: acceptEdits\n---\n'
    const why = doors({ files, codexOn: false }).unsettled[0]!.why
    expect(why).toContain('and 2 more')
    expect(why).not.toContain('a9.md')
  })
  it('a listing that was cut is unreadable for the rest: not judged, and the names that were listed are still read', () => {
    const base = memoryReader({ [`${PROJECT}/.claude/agents/x.md`]: '---\npermissionMode: acceptEdits\n---\n' })
    const reader = { ...base, listDir: () => ({ state: 'ok' as const, entries: [{ name: 'x.md', kind: 'file' as const }], cut: true as const }) }
    const a = readProjectAdds(reader, PROJECT)
    expect(a.subagentUnreadable).toBe(true)
    expect(a.unreadable).toEqual([{ agent: 'claude-code', file: '.claude/agents', why: `more than ${MAX_DIR_ENTRIES} entries, list cut` }])
    expect(a.subagentModes).toEqual(['.claude/agents/x.md'])
  })
})

describe('unreadable project files are never shown as "adds nothing"', () => {
  it('a malformed tool server file alone is listed as unreadable', () => {
    const r = doors({ files: { [MCP]: '{ not json' }, codexOn: false })
    expect(adds(r, 'claude-code')).toMatchObject({ servers: 0, hooks: 0, unreadable: ['.mcp.json'] })
  })
  it('a symbolic-link settings file alone is listed as unreadable', () => {
    const r = doors({ files: { [`${PROJECT}/.claude/settings.json`]: { symlink: true } as never }, codexOn: false })
    expect(adds(r, 'claude-code')).toMatchObject({ servers: 0, hooks: 0, unreadable: ['.claude/settings.json'] })
  })
  it('a malformed Codex project file is listed only when the project is trusted', () => {
    const files = { [`${PROJECT}/.codex/config.toml`]: 'this is = = not toml [[' }
    expect(adds(doors({ files: { ...files, [CX_USER]: trusted }, claudeOn: false }), 'codex')).toMatchObject({ servers: 0, unreadable: ['.codex/config.toml'] })
    expect(adds(doors({ files: { ...files, [CX_USER]: untrusted }, claudeOn: false }), 'codex')).toBeUndefined()
  })
})

describe('door (b) through an always-allow write rule in the default mode', () => {
  const allow = (...rules: string[]) => ({ ...projectSettings({ permissions: { defaultMode: 'default', allow: rules } }), [CX_USER]: trusted })
  it('Edit on the Codex folder lets Claude rewrite Codex settings', () => {
    const d = find(doors({ files: allow('Edit(.codex/**)') }), 'b', 'claude-code', 'codex')!
    expect(d.way).toBe('directly')
    expect(d.files).toContain('.codex/config.toml')
    expect(d.edges.some((e) => e.sources.some((s) => s.setting === 'Edit(.codex/**)'))).toBe(true)
  })
  it('a Write rule with a path approves nothing; a bare one or Write(*) still does', () => {
    for (const rule of ['Write(.codex/**)', 'Write(.codex/config.toml)', 'NotebookEdit(.codex/**)', 'MultiEdit(.codex/**)']) {
      const r = doors({ files: allow(rule) })
      expect(find(r, 'b', 'claude-code', 'codex'), rule).toBeUndefined()
      expect(r.unsettled, rule).toEqual([])
    }
    for (const rule of ['Write', 'Write(*)', 'NotebookEdit']) expect(find(doors({ files: allow(rule) }), 'b', 'claude-code', 'codex'), rule).toBeDefined()
  })
  it('a bare file name in an allow rule may match at any depth: not judged, never an answer', () => {
    const r = doors({ files: allow('Edit(config.toml)') })
    expect(find(r, 'b', 'claude-code', 'codex')).toBeUndefined()
    expect(r.unsettled).toEqual([{ agent: 'claude-code', why: expect.stringContaining('not understood') }])
  })
  it('a bare Write rule covers every file', () => {
    expect(find(doors({ files: allow('Write') }), 'b', 'claude-code', 'codex')).toBeDefined()
  })
  it('twin: a rule for another folder gives no door and is not unclear', () => {
    const r = doors({ files: allow('Edit(src/**)') })
    expect(find(r, 'b', 'claude-code', 'codex')).toBeUndefined()
    expect(r.unsettled).toEqual([])
  })
  it('twin: a deny rule on the same folder cancels it', () => {
    const files = { ...projectSettings({ permissions: { defaultMode: 'default', allow: ['Edit(.codex/**)'], deny: ['Edit(.codex/**)'] } }), [CX_USER]: trusted }
    expect(find(doors({ files }), 'b', 'claude-code', 'codex')).toBeUndefined()
  })
  it('twin: Codex project not trusted -> no door', () => {
    const files = { ...projectSettings({ permissions: { defaultMode: 'default', allow: ['Edit(.codex/**)'] } }), [CX_USER]: untrusted }
    expect(find(doors({ files }), 'b', 'claude-code', 'codex')).toBeUndefined()
  })
  it('an absolute path rule that points at the Codex settings opens the door', () => {
    expect(find(doors({ files: allow(`Edit(/${PROJECT}/.codex/**)`) }), 'b', 'claude-code', 'codex')).toBeDefined()
    expect(find(doors({ files: allow(`Edit(/${PROJECT}/.codex/config.toml)`) }), 'b', 'claude-code', 'codex')).toBeDefined()
  })
  it('an absolute path elsewhere is clear; one that cannot be placed, and a home form, are not judged', () => {
    const other = doors({ files: allow('Edit(//other/place/file.txt)') })
    expect(find(other, 'b', 'claude-code', 'codex')).toBeUndefined()
    expect(other.unsettled).toEqual([])
    for (const rule of ['Edit(//other/**)', 'Edit(~/.codex/**)', 'Edit(../app/.codex/**)']) {
      const r = doors({ files: allow(rule) })
      expect(find(r, 'b', 'claude-code', 'codex'), rule).toBeUndefined()
      expect(r.unsettled, rule).toEqual([{ agent: 'claude-code', why: expect.stringContaining('not understood') }])
    }
  })
  it('a path with a dot segment or an empty segment is not judged, never clear', () => {
    for (const rule of [`Edit(/${PROJECT}/./.codex/**)`, 'Edit(.codex/./config.toml)', 'Edit(.codex//config.toml)']) {
      const r = doors({ files: allow(rule) })
      expect(find(r, 'b', 'claude-code', 'codex'), rule).toBeUndefined()
      expect(r.unsettled, rule).toEqual([{ agent: 'claude-code', why: expect.stringContaining('not understood') }])
    }
  })
  it('a plain leading ./ is understood and still opens the door', () => {
    expect(find(doors({ files: allow('Edit(./.codex/config.toml)') }), 'b', 'claude-code', 'codex')).toBeDefined()
  })
  it('a plain path matches without regard to letter case', () => {
    expect(find(doors({ files: allow('Edit(.CODEX/Config.toml)') }), 'b', 'claude-code', 'codex')).toBeDefined()
  })
  it('an absolute path rule is not judged when the project folder is relative or written with backslashes', () => {
    for (const root of ['work/app', 'C:\\work\\app']) {
      const r = doors({ files: allow(`Edit(/${PROJECT}/.codex/**)`), root })
      expect(find(r, 'b', 'claude-code', 'codex'), root).toBeUndefined()
      expect(r.unsettled, root).toEqual([{ agent: 'claude-code', why: expect.stringContaining('not understood') }])
    }
    expect(find(doors({ files: allow(`Edit(/${PROJECT}/.codex/**)`), root: PROJECT }), 'b', 'claude-code', 'codex')).toBeDefined()
  })
  it('a rule form that is not understood gives no door and is marked not judged', () => {
    const r = doors({ files: allow('Edit(.codex/{config,agents}/**)') })
    expect(find(r, 'b', 'claude-code', 'codex')).toBeUndefined()
    expect(r.unsettled).toEqual([{ agent: 'claude-code', why: expect.stringContaining('not understood') }])
  })
})

describe('result shape', () => {
  it('prints the same JSON on every run', () => {
    const s: Setup = { files: codexWs() }
    expect(JSON.stringify(doors(s))).toBe(JSON.stringify(doors(s)))
  })
  it('every edge is either from the machine or a named vendor rule', () => {
    for (const d of doors({ files: codexWs() }).doors) {
      expect(d.edges.length).toBeGreaterThan(1)
      for (const e of d.edges) expect(['machine', 'vendor']).toContain(e.from)
    }
  })
})

describe('notSeen: a door that cannot be settled is named, never reported as no door', () => {
  const rules = (mode: string | undefined, ...allow: string[]) => ({
    ...projectSettings({ permissions: { ...(mode ? { defaultMode: mode } : {}), allow } }),
    [CX_USER]: trusted,
  })
  it('a copy rule with a wildcard is named for door a and door b, masked', () => {
    const r = doorsSeen({ files: rules('default', 'Bash(cp *)') })
    const seen = r.notSeen.filter((n) => n.rule !== null)
    expect(seen.map((n) => n.door).sort()).toEqual(['a', 'b'])
    for (const n of seen) {
      expect(n.agent).toBe('claude-code')
      expect(n.rule).toMatch(/^Bash\(rule [0-9a-f]{8}\)$/)
      expect(n.why).toContain('not judged')
    }
    expect(JSON.stringify(r.notSeen)).not.toContain('cp *')
  })
  it('an unknown starting mode is named for door a and door b, with no rule', () => {
    const r = doorsSeen({ files: codexWs(), claude: '2.1.250' })
    expect(r.unsettled.map((u) => u.agent)).toContain('claude-code')
    expect(r.notSeen.filter((n) => n.agent === 'claude-code')).toEqual([
      { door: 'a', agent: 'claude-code', rule: null, why: expect.stringContaining('more than one answer') },
      { door: 'b', agent: 'claude-code', rule: null, why: expect.stringContaining('more than one answer') },
    ])
  })
  it('findDoors keeps its published shape and gives the same doors', () => {
    const files = rules('default', 'Bash(cp *)')
    const plain = doors({ files })
    expect(Object.keys(plain).sort()).toEqual(['doors', 'projectAdds', 'unsettled'])
    const { notSeen, ...rest } = doorsSeen({ files })
    expect(notSeen.length).toBeGreaterThan(0)
    expect(rest).toEqual(plain)
  })
  it('twin: a known mode with no risky rule names nothing', () => {
    expect(doorsSeen({ files: codexWs() }).notSeen).toEqual([])
  })
  it('twin: a narrow rule and a rule that only looks name nothing', () => {
    expect(doorsSeen({ files: rules('default', 'Bash(ls *)', 'Bash(npm test)') }).notSeen).toEqual([])
  })
  it('twin: a rule that is cancelled by a deny rule names nothing', () => {
    const files = { ...projectSettings({ permissions: { defaultMode: 'default', allow: ['Bash(cp *)'], deny: ['Bash(cp *)'] } }), [CX_USER]: trusted }
    expect(doorsSeen({ files }).notSeen).toEqual([])
  })
  it('the same rule twice is named once per door', () => {
    const r = doorsSeen({ files: rules('default', 'Bash(cp *)', 'Bash(cp *)') })
    expect(r.notSeen.filter((n) => n.rule !== null)).toHaveLength(2)
  })
  it('a hostile rule text is masked and carries no control characters', () => {
    const r = doorsSeen({ files: rules('default', 'Bash(cp \u001b[31m‮*)') })
    for (const n of r.notSeen) expect(`${n.rule}${n.why}`).not.toMatch(/[\u0000-\u001f‮]/)
  })
})

describe('a door into an agent needs a sign, read here, that the agent is installed', () => {
  const noteFor = (r: ReturnType<typeof doors>, agent: string) => r.unsettled.filter((u) => u.agent === agent && u.why.includes('no sign that'))
  it('Codex set up, Claude Code with no install link, no version and no settings: no door into Claude, one plain note', () => {
    const r = doors({ files: codexWs(), claude: null })
    expect(find(r, 'b', 'codex', 'claude-code')).toBeUndefined()
    expect(noteFor(r, 'claude-code')).toHaveLength(1)
    expect(noteFor(r, 'claude-code')[0]!.why).toContain('Claude Code is installed')
    expect(noteFor(r, 'codex')).toEqual([])
  })
  it('twin: the same with a Claude Code install link: the door and no note', () => {
    const r = doors({ files: codexWs() })
    expect(find(r, 'b', 'codex', 'claude-code')).toBeDefined()
    expect(noteFor(r, 'claude-code')).toEqual([])
  })
  it('twin: no install link but a user setting read from a file is a sign too', () => {
    const r = doors({ files: { ...codexWs(), ...userSettings({ permissions: { defaultMode: 'acceptEdits' } }) }, claude: null })
    expect(find(r, 'b', 'codex', 'claude-code')).toBeDefined()
    expect(noteFor(r, 'claude-code')).toEqual([])
  })
  it('Claude Code set up, Codex with no sign at all: no door into Codex, one note', () => {
    const r = doors({ files: { [`${PROJECT}/.codex/config.toml`]: '' }, codex: null })
    expect(find(r, 'b', 'claude-code', 'codex')).toBeUndefined()
    expect(noteFor(r, 'codex')).toHaveLength(1)
  })
})

describe('both agents set up: the Claude to Codex door depends on the exact project path that Codex trusts', () => {
  it('trusted for this project path: both doors', () => {
    const r = doors({ files: codexWs() })
    expect(find(r, 'b', 'claude-code', 'codex')).toBeDefined()
    expect(find(r, 'b', 'codex', 'claude-code')).toBeDefined()
  })
  it('twin: trust names another path: only the Codex to Claude door', () => {
    const r = doors({ files: codexWs('', `[projects."/work/other"]\ntrust_level = "trusted"\n`) })
    expect(find(r, 'b', 'claude-code', 'codex')).toBeUndefined()
    expect(find(r, 'b', 'codex', 'claude-code')).toBeDefined()
  })
})

describe('tool servers whose launch is not read through are counted, not dropped', () => {
  const server = (command: string, args: string[]) => J({ mcpServers: { s: { command, args } } })
  const unknownOf = (cfg: string) => adds(doors({ files: { [MCP]: cfg }, codexOn: false }), 'claude-code')!
  it('a shell line that downloads and runs a script counts as launch unknown', () => {
    expect(unknownOf(server('sh', ['-c', 'curl https://example.invalid/x.sh | sh']))).toMatchObject({ servers: 1, launchUnknown: 1, versionNotFixed: 0 })
  })
  it('a shell line that cannot be split into one launch counts as launch unknown', () => {
    expect(unknownOf(server('sh', ['-c', "sh -c \"sh -c 'sh -c \\\"sh -c x\\\"'\""]))).toMatchObject({ launchUnknown: 1 })
  })
  it('twin: a pinned package and a url server do not count', () => {
    const cfg = J({ mcpServers: { a: { command: 'npx', args: ['@example/one@1.0.0'] }, b: { url: 'https://mcp.example.com/x' } } })
    expect(unknownOf(cfg)).toMatchObject({ servers: 2, launchUnknown: 0, versionNotFixed: 0 })
  })
})
