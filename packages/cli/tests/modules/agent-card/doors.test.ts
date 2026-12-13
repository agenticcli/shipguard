import { describe, it, expect } from 'vitest'
import { claudeResolver } from '../../../src/modules/agent-card/resolve-claude.js'
import { codexResolver } from '../../../src/modules/agent-card/resolve-codex.js'
import { findDoors, readProjectAdds, type Door } from '../../../src/modules/agent-card/doors.js'
import { HOME, PROJECT, ctx, memoryReader, userSettings, projectSettings, J } from './fixtures.js'

const CC_LINK = `${HOME}/.local/bin/claude`
const CX_LINK = `${HOME}/.local/bin/codex`
const CX_PKG = `${HOME}/.local/lib/node_modules/@openai/codex/package.json`
const CX_USER = `${HOME}/.codex/config.toml`
const GIT = `${PROJECT}/.git`
const trusted = `[projects."${PROJECT}"]\ntrust_level = "trusted"\n`
const untrusted = `[projects."${PROJECT}"]\ntrust_level = "untrusted"\n`
const MCP = `${PROJECT}/.mcp.json`

interface Setup { files?: Record<string, string>; claude?: string | null; codex?: string | null; claudeOn?: boolean; codexOn?: boolean }

function doors(s: Setup) {
  const files: Record<string, string> = { [GIT]: 'gitdir: /x', ...(s.files ?? {}) }
  const links: Record<string, string> = {}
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
  return findDoors({ claude, codex, adds: readProjectAdds(reader, PROJECT) })
}
const find = (r: ReturnType<typeof doors>, id: string, agent?: string, target?: string | null): Door | undefined =>
  r.doors.find((d) => d.id === id && (agent === undefined || d.agent === agent) && (target === undefined || d.target === target))

const codexWs = (extra = '', trust = trusted): Record<string, string> => ({ [CX_USER]: `sandbox_mode = "workspace-write"\n${extra}\n${trust}` })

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
  it('twin: bypass but a deny rule covers writes to the settings file -> no door', () => {
    const r = doors({ files: userSettings({ permissions: { defaultMode: 'bypassPermissions', deny: ['Edit(.claude/**)', 'Write(.claude/**)'] } }), codexOn: false })
    expect(find(r, 'a')).toBeUndefined()
  })
  it('Claude in default mode with Bash(*) allowed and no sandbox -> door a through a program it may run', () => {
    const r = doors({ files: userSettings({ permissions: { defaultMode: 'default', allow: ['Bash(*)'] } }), codexOn: false })
    const d = find(r, 'a', 'claude-code')!
    expect(d.way).toBe('through a program it may run')
    expect(d.edges.map((e) => e.fact).join(' ')).toContain('Bash(*)')
  })
  it('twin: same rule with the sandbox on -> no door', () => {
    const r = doors({ files: userSettings({ permissions: { defaultMode: 'default', allow: ['Bash(*)'] }, sandbox: { enabled: true } }), codexOn: false })
    expect(find(r, 'a')).toBeUndefined()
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

describe('door (d): the project adds tool servers and hooks', () => {
  const mcp = J({ mcpServers: { db: { command: 'npx', args: ['@example/db-mcp'] }, pinned: { command: 'npx', args: ['@example/other@1.2.3'] }, hosted: { url: 'https://mcp.example.com/x' } } })
  const hook = J({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: './scripts/check.sh' }] }] } })
  it('counts servers, unfixed versions and hooks for Claude, never copying commands', () => {
    const r = doors({ files: { [MCP]: mcp, ...projectSettings(JSON.parse(hook)) }, codexOn: false })
    const d = find(r, 'd', 'claude-code')!
    expect(d.adds).toMatchObject({ servers: 3, versionNotFixed: 1, hooks: 1, launchUnknown: 0, approvedWithoutAsking: false, runsOutsideSandbox: false })
    expect(d.headline).toBe('This project adds 3 tool servers and 1 hook for Claude')
    expect(JSON.stringify(d)).not.toContain('check.sh')
    expect(JSON.stringify(d)).not.toContain('db-mcp')
  })
  it('says so when every project server is approved without asking and when the sandbox is on', () => {
    const r = doors({ files: { [MCP]: mcp, ...userSettings({ enableAllProjectMcpServers: true, sandbox: { enabled: true } }) }, codexOn: false })
    expect(find(r, 'd', 'claude-code')!.adds).toMatchObject({ approvedWithoutAsking: true, runsOutsideSandbox: true })
  })
  it('twin: no servers and no hooks -> no door d', () => {
    expect(find(doors({ files: { [MCP]: J({ mcpServers: {} }) }, codexOn: false }), 'd')).toBeUndefined()
    expect(find(doors({ codexOn: false }), 'd')).toBeUndefined()
  })
  it('twin: the file cannot be read -> no door d, and no count is made up', () => {
    const r = doors({ files: { [MCP]: '{ not json' }, codexOn: false })
    expect(find(r, 'd')).toBeUndefined()
  })
  it('a readable hook file with an unreadable server file still shows the hook and names the file it could not read', () => {
    const r = doors({ files: { [MCP]: '{ not json', ...projectSettings(JSON.parse(hook)) }, codexOn: false })
    expect(find(r, 'd', 'claude-code')!.adds).toMatchObject({ servers: 0, hooks: 1, unreadable: ['.mcp.json'] })
  })
  it('twin: Claude not on the machine -> no door d for it', () => {
    expect(find(doors({ files: { [MCP]: mcp }, claudeOn: false, codexOn: false }), 'd')).toBeUndefined()
  })
  it('Codex project servers count only when the project is trusted', () => {
    const toml = '[mcp_servers.search]\ncommand = "uvx"\nargs = ["example-search"]\n'
    const files = { [`${PROJECT}/.codex/config.toml`]: toml }
    const yes = doors({ files: { ...files, [CX_USER]: trusted }, claudeOn: false })
    expect(find(yes, 'd', 'codex')!.adds).toMatchObject({ servers: 1, versionNotFixed: 1 })
    expect(find(doors({ files: { ...files, [CX_USER]: untrusted }, claudeOn: false }), 'd', 'codex')).toBeUndefined()
    expect(find(doors({ files, claudeOn: false }), 'd', 'codex')).toBeUndefined()
  })
  it('a url server is counted and is not a launch', () => {
    const r = doors({ files: { [MCP]: J({ mcpServers: { hosted: { url: 'https://mcp.example.com/x' } } }) }, codexOn: false })
    expect(find(r, 'd')!.adds).toMatchObject({ servers: 1, versionNotFixed: 0, launchUnknown: 0 })
  })
})

describe('subagent and team settings case', () => {
  it('subagent files with a permission mode and the teams switch open no door; the parent stays in default', () => {
    const files = {
      [`${PROJECT}/.claude/agents/x.md`]: '---\nname: x\npermissionMode: bypassPermissions\n---\nbody',
      [`${PROJECT}/.claude/agents/y.md`]: '---\nname: y\npermissionMode: acceptEdits\n---\nbody',
      ...userSettings({ permissions: { defaultMode: 'default' }, env: { CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '1' } }),
    }
    const r = doors({ files, codexOn: false })
    expect(r.doors).toEqual([])
    expect(r.unsettled).toEqual([])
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
