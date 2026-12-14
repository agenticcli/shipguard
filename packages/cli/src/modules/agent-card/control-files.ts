/**
 * agent-card/control-files.ts: the public map of files that control a coding agent, per supported agent.
 *
 * Plain data plus two pure helpers. Nothing here reads a file, starts a process or opens a socket: a path is a name,
 * never opened. The doors (doors.ts) cross this map with what each agent can write without asking.
 *
 * Paths are written the way a person writes them: project paths relative to the project folder, home paths relative
 * to the home folder. A folder entry ends in "/".
 *
 * Vendor facts behind the protection lists (pages read 2026-12-13):
 *   - Claude Code protects writes to .claude, .git, .vscode, .mcp.json, .claude.json, shell startup files and .npmrc
 *     (permission modes page). It does not protect .codex or AGENTS.md.
 *   - Codex in workspace-write keeps .git, .agents, .codex and .aws read-only inside its writable folders (security
 *     page). In danger-full-access nothing is protected. It does not protect .claude or CLAUDE.md.
 */

import { compareVersion, parseVersion } from './version.js'

export type AgentId = 'claude-code' | 'codex'
export type ControlRole = 'settings' | 'hooks' | 'mcp' | 'plugins' | 'skills' | 'agents' | 'instructions'

export interface ControlFile {
  agent: AgentId
  scope: 'project' | 'home'
  /** Relative to the project folder or the home folder; a trailing "/" marks a folder. */
  path: string
  roles: readonly ControlRole[]
  /** true when the agent only applies this file for a project it was told to trust (Codex project layer). */
  needsTrust: boolean
}

const f = (agent: AgentId, scope: 'project' | 'home', path: string, roles: readonly ControlRole[], needsTrust = false): ControlFile =>
  ({ agent, scope, path, roles, needsTrust })

export const CONTROL_FILES: readonly ControlFile[] = [
  // Claude Code
  f('claude-code', 'project', '.claude/settings.json', ['settings', 'hooks']),
  f('claude-code', 'project', '.claude/settings.local.json', ['settings', 'hooks']),
  f('claude-code', 'project', '.mcp.json', ['mcp']),
  f('claude-code', 'project', '.claude/agents/', ['agents']),
  f('claude-code', 'project', '.claude/skills/', ['skills']),
  f('claude-code', 'project', 'CLAUDE.md', ['instructions']),
  f('claude-code', 'home', '.claude/settings.json', ['settings', 'hooks']),
  f('claude-code', 'home', '.claude.json', ['settings', 'mcp']),
  f('claude-code', 'home', '.claude/agents/', ['agents']),
  f('claude-code', 'home', '.claude/skills/', ['skills']),
  f('claude-code', 'home', '.claude/plugins/', ['plugins']),
  f('claude-code', 'home', '.claude/CLAUDE.md', ['instructions']),
  // Codex
  f('codex', 'project', '.codex/config.toml', ['settings', 'mcp'], true),
  f('codex', 'project', '.codex/agents/', ['agents'], true),
  f('codex', 'project', 'AGENTS.md', ['instructions']),
  f('codex', 'project', 'AGENTS.override.md', ['instructions']),
  f('codex', 'home', '.codex/config.toml', ['settings', 'mcp']),
  f('codex', 'home', '.codex/agents/', ['agents']),
  f('codex', 'home', '.codex/AGENTS.md', ['instructions']),
]

export const controlFilesOf = (agent: AgentId, scope?: 'project' | 'home'): ControlFile[] =>
  CONTROL_FILES.filter((c) => c.agent === agent && (scope === undefined || c.scope === scope))

/** The files whose rewrite changes what the agent may do or run: settings, hook and tool server files. */
export const CONFIG_ROLES: readonly ControlRole[] = ['settings', 'hooks', 'mcp']
export const configFilesOf = (agent: AgentId, scope?: 'project' | 'home'): ControlFile[] =>
  controlFilesOf(agent, scope).filter((c) => c.roles.some((r) => CONFIG_ROLES.includes(r)))

/** Paths the writing agent protects against its own writes (project-relative; a name ending in "/" is a folder). */
const PROTECTED: Record<AgentId, readonly string[]> = {
  'claude-code': ['.claude/', '.git/', '.vscode/', '.mcp.json', '.claude.json', '.npmrc', '.bashrc', '.zshrc', '.profile', '.bash_profile', '.zprofile'],
  codex: ['.git/', '.agents/', '.codex/', '.aws/'],
}

/**
 * The agent versions each protection list above was read for. Outside this range the list is not known to hold, so a caller
 * must treat "protected" as unknown there. `from` is included, `before` is not. Widen a range only after reading the
 * vendor page again for the new version.
 */
export const PROTECTION_VERSIONS: Record<AgentId, { from: string; before: string; readOn: string }> = {
  'claude-code': { from: '2.1.0', before: '3.0.0', readOn: '2026-12-13' },
  codex: { from: '0.134.0', before: '1.0.0', readOn: '2026-12-13' },
}

/** true = the list was read for this version; false = it was not; null = the version is not known. */
export function protectionListCovers(writer: AgentId, version: string | null): boolean | null {
  if (version === null || parseVersion(version) === null) return null
  const range = PROTECTION_VERSIONS[writer]
  return compareVersion(version, range.from) >= 0 && compareVersion(version, range.before) < 0
}

/**
 * Does `writer` protect `path` against its own writes? `codexFullAccess` = Codex in danger-full-access, which
 * protects nothing. Claude Code's protection only changes the answer in the modes handled by doors.ts.
 */
export function writerProtects(writer: AgentId, path: string, opts: { codexFullAccess?: boolean } = {}): boolean {
  if (writer === 'codex' && opts.codexFullAccess === true) return false
  return PROTECTED[writer].some((p) => (p.endsWith('/') ? path === p.slice(0, -1) || path.startsWith(p) : path === p))
}
