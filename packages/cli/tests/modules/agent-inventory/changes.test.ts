/** The change line (modules/agent-inventory/changes.ts): a pure compare of two agent-setup fact sets. */
import { describe, expect, it } from 'vitest'
import { changeLine, type FactSet } from '../../../src/modules/agent-inventory/changes.js'

const counts = (over: Partial<FactSet['counts']> = {}): FactSet['counts'] => ({ settings: 1, skills: 2, plugins: 0, mcpFiles: 1, ...over })
const set = (facts: Array<[string, string]>, c = counts()): FactSet => ({ counts: c, facts: facts.map(([key, text]) => ({ key, text })) })

const TRUST = ['finding|generic.config.claude-settings-unsafe-trust|.claude/settings.json', 'Claude settings trust every tool (.claude/settings.json)'] as [string, string]
const SERVER = ['mcp|.mcp.json|files', 'MCP server "files" (project, .mcp.json)'] as [string, string]

describe('changeLine', () => {
  it('returns null when nothing changed', () => {
    expect(changeLine(set([TRUST, SERVER]), set([SERVER, TRUST]))).toBeNull()
  })

  it('names exactly the one new fact', () => {
    expect(changeLine(set([SERVER]), set([SERVER, TRUST]))).toBe(
      'Agent setup changed since the last scan: new: Claude settings trust every tool (.claude/settings.json).',
    )
  })

  it('names exactly the one gone fact', () => {
    expect(changeLine(set([SERVER, TRUST]), set([SERVER]))).toBe(
      'Agent setup changed since the last scan: gone: Claude settings trust every tool (.claude/settings.json).',
    )
  })

  it('lists new, then gone, then counts, in one line, in key order', () => {
    const before = set([TRUST], counts({ skills: 2 }))
    const after = set([SERVER], counts({ skills: 3, plugins: 1 }))
    expect(changeLine(before, after)).toBe(
      'Agent setup changed since the last scan: new: MCP server "files" (project, .mcp.json). Gone: Claude settings trust every tool (.claude/settings.json). Now 3 skills (was 2); 1 plugin (was 0).',
    )
  })

  it('reports a count change on its own', () => {
    expect(changeLine(set([SERVER], counts({ settings: 1 })), set([SERVER], counts({ settings: 2 })))).toBe(
      'Agent setup changed since the last scan: now 2 settings files (was 1).',
    )
  })

  it('caps a long list and says how many more', () => {
    const many = Array.from({ length: 8 }, (_, i): [string, string] => [`mcp|.mcp.json|s${i}`, `MCP server "s${i}" (project, .mcp.json)`])
    const line = changeLine(set([]), set(many))!
    expect(line).toContain('"s0"')
    expect(line).toContain('"s4"')
    expect(line).not.toContain('"s5"')
    expect(line).toContain('+3 more')
  })

  it('is the same line every time for the same two sets (no clock, no order from the caller)', () => {
    const a = set([SERVER])
    const b = set([TRUST, SERVER])
    expect(changeLine(a, b)).toBe(changeLine(a, { ...b, facts: [...b.facts].reverse() }))
  })
})
