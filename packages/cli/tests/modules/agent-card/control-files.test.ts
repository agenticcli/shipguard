import { describe, it, expect } from 'vitest'
import { CONTROL_FILES, configFilesOf, controlFilesOf, protectionListCovers, writerProtects } from '../../../src/modules/agent-card/control-files.js'

describe('control file map', () => {
  it('lists settings, tool server, plugin, skill, agent and instruction files for each agent', () => {
    for (const agent of ['claude-code', 'codex'] as const) {
      const roles = new Set(controlFilesOf(agent).flatMap((c) => c.roles))
      for (const r of ['settings', 'mcp', 'agents', 'instructions'] as const) expect(roles.has(r), `${agent} ${r}`).toBe(true)
    }
    expect(controlFilesOf('claude-code').some((c) => c.roles.includes('plugins'))).toBe(true)
    expect(controlFilesOf('claude-code').some((c) => c.roles.includes('skills'))).toBe(true)
  })
  it('keeps paths relative and free of secrets or key files', () => {
    for (const c of CONTROL_FILES) {
      expect(c.path.startsWith('/')).toBe(false)
      expect(c.path).not.toMatch(/\.ssh|\.aws|credentials|\.env|id_/)
    }
  })
  it('only Codex project config needs trust', () => {
    expect(CONTROL_FILES.filter((c) => c.needsTrust).map((c) => `${c.agent}:${c.path}`).sort()).toEqual(['codex:.codex/agents/', 'codex:.codex/config.toml'])
  })
  it('config files exclude instruction files', () => {
    expect(configFilesOf('codex', 'project').map((c) => c.path)).toEqual(['.codex/config.toml'])
    expect(configFilesOf('claude-code', 'project').map((c) => c.path)).toEqual(['.claude/settings.json', '.claude/settings.local.json', '.mcp.json'])
  })
  it('Claude protects its own folder and .mcp.json, not .codex or AGENTS.md', () => {
    expect(writerProtects('claude-code', '.claude/settings.json')).toBe(true)
    expect(writerProtects('claude-code', '.mcp.json')).toBe(true)
    expect(writerProtects('claude-code', '.codex/config.toml')).toBe(false)
    expect(writerProtects('claude-code', 'AGENTS.md')).toBe(false)
  })
  it('Codex in workspace-write protects .codex and .git, not .claude; full access protects nothing', () => {
    expect(writerProtects('codex', '.codex/config.toml')).toBe(true)
    expect(writerProtects('codex', '.git/hooks/pre-commit')).toBe(true)
    expect(writerProtects('codex', '.claude/settings.json')).toBe(false)
    expect(writerProtects('codex', '.mcp.json')).toBe(false)
    expect(writerProtects('codex', '.codex/config.toml', { codexFullAccess: true })).toBe(false)
  })
  it('a protection list only counts for the versions it was read for; an unknown version is unknown', () => {
    expect(protectionListCovers('claude-code', '2.1.5')).toBe(true)
    expect(protectionListCovers('claude-code', '3.0.0')).toBe(false)
    expect(protectionListCovers('claude-code', '1.9.0')).toBe(false)
    expect(protectionListCovers('codex', '0.134.0')).toBe(true)
    expect(protectionListCovers('codex', '0.133.9')).toBe(false)
    expect(protectionListCovers('codex', '1.2.0')).toBe(false)
    expect(protectionListCovers('codex', null)).toBeNull()
    expect(protectionListCovers('codex', 'not-a-version')).toBeNull()
  })
})
