/** WP-30: the repo-level counting rules (hand count) and the MCP server counts. */
import { describe, expect, it } from 'vitest'
import { classifyRepoPaths, countServers, listServers } from '../../../src/modules/agent-inventory/classify.js'
import { countProject } from '../../../src/modules/agent-inventory/project.js'

const kinds = (rels: string[]) => Object.fromEntries(classifyRepoPaths(rels).map((i) => [i.rel, i.kind]))

describe('classifyRepoPaths', () => {
  it('finds settings, skills, plugins and MCP files at the places the vendors name', () => {
    expect(kinds([
      '.claude/settings.json', '.claude/settings.local.json', '.codex/config.toml', '.cursor/hooks.json',
      '.claude/skills/a/SKILL.md', '.codex/skills/b/SKILL.md', '.agents/skills/c/SKILL.md',
      '.claude-plugin/plugin.json', 'plugins/x/.cursor-plugin/plugin.json',
      '.mcp.json', '.cursor/mcp.json', '.vscode/mcp.json', 'README.md', 'src/index.ts',
    ])).toEqual({
      '.claude/settings.json': 'settings-json', '.claude/settings.local.json': 'settings-json', '.codex/config.toml': 'settings-toml', '.cursor/hooks.json': 'settings-json',
      '.claude/skills/a/SKILL.md': 'skill-md', '.codex/skills/b/SKILL.md': 'skill-md', '.agents/skills/c/SKILL.md': 'skill-md',
      '.claude-plugin/plugin.json': 'plugin-json', 'plugins/x/.cursor-plugin/plugin.json': 'plugin-json',
      '.mcp.json': 'mcp-json', '.cursor/mcp.json': 'mcp-json', '.vscode/mcp.json': 'mcp-json',
    })
  })

  it('counts skills and MCP files inside a plugin, and not the same names elsewhere', () => {
    const got = kinds(['plug/.claude-plugin/plugin.json', 'plug/skills/s1/SKILL.md', 'plug/.mcp.json', 'other/skills/s2/SKILL.md', 'other/.mcp.json', 'docs/skills/x/SKILL.md'])
    expect(Object.keys(got).sort()).toEqual(['plug/.claude-plugin/plugin.json', 'plug/.mcp.json', 'plug/skills/s1/SKILL.md'])
  })

  it('a root plugin counts its own skills and .mcp.json', () => {
    expect(Object.keys(kinds(['.claude-plugin/plugin.json', 'skills/a/SKILL.md', '.mcp.json']))).toHaveLength(3)
  })

  it('names chosen by the repo change nothing: a skill folder called docs or test counts like any other; nested or deeper paths do not', () => {
    const got = kinds(['.claude/skills/docs/SKILL.md', '.claude/skills/test/SKILL.md', '.claude/skills/a/b/SKILL.md', 'tests/fixtures/.claude/skills/x/SKILL.md', 'x/.claude/settings.json'])
    expect(Object.keys(got).sort()).toEqual(['.claude/skills/docs/SKILL.md', '.claude/skills/test/SKILL.md'])
  })

  it('is deterministic and counts each path once', () => {
    const rels = ['.mcp.json', '.claude/settings.json', '.mcp.json']
    expect(classifyRepoPaths(rels)).toEqual(classifyRepoPaths([...rels].reverse()))
    expect(classifyRepoPaths(rels)).toHaveLength(2)
  })
})

describe('countServers', () => {
  it('counts mcpServers keys (servers in .vscode/mcp.json)', () => {
    expect(countServers('mcp-json', '.mcp.json', '{"mcpServers":{"a":{},"b":{}}}')).toEqual({ servers: 2, unparsed: false })
    expect(countServers('mcp-json', '.vscode/mcp.json', '{"servers":{"a":{}}}')).toEqual({ servers: 1, unparsed: false })
    expect(countServers('mcp-json', '.mcp.json', '{}')).toEqual({ servers: 0, unparsed: false })
  })

  it('a bad file is "unparsed", never "zero servers": invalid JSON, an array, mcpServers that is not an object', () => {
    expect(countServers('mcp-json', '.mcp.json', '{not json').unparsed).toBe(true)
    expect(countServers('mcp-json', '.mcp.json', '[]').unparsed).toBe(true)
    expect(countServers('mcp-json', '.mcp.json', '{"mcpServers":[1,2]}').unparsed).toBe(true)
    expect(countServers('mcp-json', '.mcp.json', '{"mcpServers":"x"}').unparsed).toBe(true)
  })

  it('a hostile key name (__proto__) is just a key', () => {
    expect(countServers('mcp-json', '.mcp.json', '{"mcpServers":{"__proto__":{},"constructor":{}}}').servers).toBe(2)
  })

  it('counts [mcp_servers.<name>] tables of a Codex config once per name, not their sub-tables', () => {
    const toml = ['[mcp_servers.one]', 'command = "x"', '[mcp_servers.one.env]', 'A = "b"', '[mcp_servers."two words"]', '[mcp_servers.three] # c', '[other.four]'].join('\n')
    expect(countServers('settings-toml', '.codex/config.toml', toml)).toEqual({ servers: 3, unparsed: false })
  })

  it('other kinds declare no servers', () => {
    expect(countServers('skill-md', 'a/SKILL.md', '{"mcpServers":{"a":{}}}').servers).toBe(0)
  })
})

describe('countProject', () => {
  it('equals a hand count on a fixture', () => {
    const e = (rel: string, text: string | null, skip?: 'symlink' | 'too-large' | 'unreadable') => ({ rel, text, skip })
    const { counts, skipped } = countProject([
      e('.claude/settings.json', '{}'), e('.claude/skills/a/SKILL.md', '# a'), e('.claude/skills/b/SKILL.md', '# b'),
      e('.claude-plugin/plugin.json', '{}'), e('.mcp.json', '{"mcpServers":{"x":{},"y":{}}}'), e('.cursor/mcp.json', '{oops'),
      e('.vscode/mcp.json', null, 'too-large'), e('.codex/config.toml', '[mcp_servers.z]'), e('README.md', '# hi'),
    ])
    expect(counts).toEqual({ settings: 2, skills: 2, plugins: 1, mcpFiles: 3, mcpServers: 3 })
    expect(skipped).toMatchObject({ unparsed: 1, tooLarge: 1, symlinks: 0 })
  })
})

describe('listServers', () => {
  it('names the servers in file order; the count is the number of names', () => {
    expect(listServers('mcp-json', '.mcp.json', '{"mcpServers":{"b":{},"a":{}}}')).toEqual({ names: ['b', 'a'], unparsed: false })
    expect(listServers('mcp-json', '.vscode/mcp.json', '{"servers":{"x":{}}}').names).toEqual(['x'])
    expect(listServers('settings-toml', '.codex/config.toml', '[mcp_servers.one]\n[mcp_servers."two words"]\n[mcp_servers.one.env]').names).toEqual(['one', 'two words'])
  })

  it('a bad file has no names and is unparsed; other kinds have none', () => {
    expect(listServers('mcp-json', '.mcp.json', '{not json')).toEqual({ names: [], unparsed: true })
    expect(listServers('skill-md', 'a/SKILL.md', '{"mcpServers":{"a":{}}}')).toEqual({ names: [], unparsed: false })
  })
})
