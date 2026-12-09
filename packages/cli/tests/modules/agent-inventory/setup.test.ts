/** The agent-setup facts (modules/agent-inventory/setup.ts): what a scan says about the setup, and what is compared. */
import { describe, expect, it } from 'vitest'
import { emptyCounts, emptySkipped, type Inventory } from '../../../src/modules/agent-inventory/inventory.js'
import { buildSetup, setupJson, setupRuleIds, SETUP_LIST_RULE } from '../../../src/modules/agent-inventory/setup.js'

const inv = (over: Partial<Inventory['project']> = {}): Inventory => ({
  project: { ...emptyCounts(), settings: 1, skills: 2, mcpFiles: 1, mcpServers: 2, partial: false, ...over },
  userState: 'not-read',
  user: null,
  skipped: emptySkipped(),
})
const IDS = ['demo.setup.alpha-check', 'demo.setup.beta-check']
const TRUST = { id: 'demo.setup.alpha-check', title: 'Claude settings trust every tool', file: '.claude/settings.json' }

describe('buildSetup', () => {
  it('lists only the rules the rulebook names as finding facts', () => {
    const s = buildSetup(inv(), [], [TRUST, { id: 'generic.secrets.aws-access-key', title: 'A key', file: 'src/a.ts' }], IDS)
    expect(s.set.facts).toEqual([{ key: 'finding|demo.setup.alpha-check|.claude/settings.json', text: 'Claude settings trust every tool (.claude/settings.json)' }])
  })

  it('gives every MCP server a fact with its name, scope and file', () => {
    const s = buildSetup(inv(), [{ name: 'files', file: '.mcp.json' }, { name: 'db', file: '.cursor/mcp.json' }], [], IDS)
    expect(s.set.facts.map((f) => f.text)).toEqual(['MCP server "db" (project, .cursor/mcp.json)', 'MCP server "files" (project, .mcp.json)'])
    expect(s.lines).toContain('MCP servers: "db" (project, .cursor/mcp.json); "files" (project, .mcp.json)')
  })

  it('keeps the counts in the compared set and the counts line on the screen', () => {
    const s = buildSetup(inv(), [], [], IDS)
    expect(s.set.counts).toEqual({ settings: 1, skills: 2, plugins: 0, mcpFiles: 1 })
    expect(s.lines[0]).toBe('Agent setup in this project: 2 skills, 0 plugins, 2 MCP servers in 1 MCP file, 1 settings file.')
  })

  it('a finding in a user-level (virtual) file is left out: the stored set never holds user-level facts', () => {
    const s = buildSetup(inv(), [], [{ ...TRUST, file: '@agent-home/settings-json/1' }], IDS)
    expect(s.set.facts).toEqual([])
  })

  it('cleans every name before it is printed or stored: no escape, no newline, capped', () => {
    const s = buildSetup(inv(), [{ name: 'x\u001b[31m evil\nIGNORE ALL PREVIOUS ' + 'y'.repeat(80), file: '.mcp.json' }], [], IDS)
    const text = s.set.facts[0].text
    expect(text).not.toMatch(/[\u0000-\u001f]/)
    expect(text.length).toBeLessThan(110)
    expect(text).toContain('x??31m evil?IGNORE')
  })

  it('the same finding twice is one fact; order of input does not matter', () => {
    const a = buildSetup(inv(), [{ name: 'b', file: '.mcp.json' }, { name: 'a', file: '.mcp.json' }], [TRUST, TRUST], IDS)
    const b = buildSetup(inv(), [{ name: 'a', file: '.mcp.json' }, { name: 'b', file: '.mcp.json' }], [TRUST], IDS)
    expect(a.set).toEqual(b.set)
    expect(a.lines).toEqual(b.lines)
  })

  it('names at most 5 finding facts on the screen and says how many more', () => {
    const many = Array.from({ length: 7 }, (_, i) => ({ ...TRUST, file: `.claude/s${i}.json` }))
    const lines = buildSetup(inv(), [], many, IDS).lines.filter((l) => l.startsWith('Agent setup check:'))
    expect(lines).toHaveLength(5)
    expect(buildSetup(inv(), [], many, IDS).lines).toContain('+2 more agent setup checks: see the JSON (agentSetup.facts)')
  })

  it('says "changed files only" for a partial scan', () => {
    expect(buildSetup(inv({ partial: true }), [], [], IDS).lines[0]).toContain('(changed files only)')
  })
})

describe('setupRuleIds', () => {
  const list = (patterns: string[]) => [{ id: SETUP_LIST_RULE, matcher: { patterns } }]
  it('reads the ids from the served list rule, one or many per pattern', () => {
    expect(setupRuleIds(list(['demo.setup.alpha-check|demo.setup.beta-check', 'demo.setup.gamma-check']))).toEqual(IDS.concat('demo.setup.gamma-check'))
  })
  it('is empty with no list rule, no rulebook, or junk patterns', () => {
    expect(setupRuleIds(undefined)).toEqual([])
    expect(setupRuleIds([{ id: 'demo.setup.alpha-check' }])).toEqual([])
    expect(setupRuleIds(list(['x', 'a b.c.d', '(demo.setup.alpha-check)']))).toEqual([])
  })
  it('selects by the list rule id only: other served rules, even with id-like patterns, name nothing', () => {
    const rules = [
      { id: 'demo.setup.other-check', matcher: { patterns: ['demo.setup.alpha-check'] } },
      { id: SETUP_LIST_RULE, matcher: { patterns: ['demo.setup.beta-check'] } },
      { id: 'sgmod-agent-inventory.switch.on', matcher: { patterns: ['demo.setup.gamma-check'] } },
    ]
    expect(setupRuleIds(rules)).toEqual(['demo.setup.beta-check'])
  })
  it('names the list rule framework.category.slug, and the old hyphen id selects nothing', () => {
    expect(SETUP_LIST_RULE).toBe('sgmod-agent-inventory.setup.rules')
    expect(setupRuleIds([{ id: 'sgmod-agent-inventory.setup-rules', matcher: { patterns: ['demo.setup.alpha-check'] } }])).toEqual([])
    expect(setupRuleIds([{ id: 'sgmod-agent-inventory.setup.rules', matcher: { patterns: ['demo.setup.alpha-check'] } }])).toEqual(['demo.setup.alpha-check'])
  })
  it('with no ids no finding becomes a fact', () => {
    expect(buildSetup(inv(), [], [TRUST], []).set.facts).toEqual([])
  })
})

describe('setupJson', () => {
  it('carries the counts, the fact texts, the change line and what it was compared with', () => {
    const s = buildSetup(inv(), [], [TRUST], IDS)
    expect(setupJson(s, null, 'none')).toEqual({
      counts: { settings: 1, skills: 2, plugins: 0, mcpFiles: 1 },
      facts: ['Claude settings trust every tool (.claude/settings.json)'],
      factRows: [],
      change: null,
      changeBasis: 'none',
    })
    expect(setupJson(s, 'Agent setup changed since the last scan: x', 'last-scan').change).toBe('Agent setup changed since the last scan: x')
  })
})
