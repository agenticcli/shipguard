/** The agent-setup facts (modules/agent-inventory/setup.ts): what a scan says about the setup, and what is compared. */
import { describe, expect, it } from 'vitest'
import { fakeRealFormatKey } from '../../helpers/fake-keys.js'
import { changeLine } from '../../../src/modules/agent-inventory/changes.js'
import type { Fact } from '../../../src/modules/agent-inventory/facts.js'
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
    expect(s.set.counts).toEqual({ settings: 1, skills: 2, plugins: 0, mcpFiles: 1, instructions: 0 })
    expect(s.lines[0]).toBe('Agent setup in this project: 2 skills, 0 plugins, 2 MCP servers in 1 MCP file, 1 settings file, 0 instruction files.')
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
      counts: { settings: 1, skills: 2, plugins: 0, mcpFiles: 1, instructions: 0 },
      list: 'Agent setup in this project: 2 skills, 0 plugins, 2 MCP servers in 1 MCP file, 1 settings file, 0 instruction files.',
      facts: ['Claude settings trust every tool (.claude/settings.json)'],
      factRows: [],
      change: null,
      changeBasis: 'none',
    })
    expect(setupJson(s, 'Agent setup changed since the last scan: x', 'last-scan').change).toBe('Agent setup changed since the last scan: x')
  })
})

// A secret typed where a NAME or a package spec belongs must not reach any output; ordinary names stay as they are.
describe('a key in a name or spec slot', () => {
  const everything = (s: ReturnType<typeof buildSetup>): string => JSON.stringify({ rows: s.rows, set: s.set, lines: s.lines })
  const fact = (kind: Fact['kind'], key: string, value: string): Fact => ({ kind, file: '.mcp.json', key, value, tier: 'pro' })

  it('a server named after a key: the name, the fact line, the screen line and the row key hold no part of it', () => {
    const key = fakeRealFormatKey('google')
    const s = buildSetup(inv(), [{ name: key, file: '.mcp.json' }], [], IDS, [fact('mcp.binds-all-interfaces', `mcpServers.${key}.url`, 'all interfaces')])
    const all = everything(s)
    expect(all).not.toContain(key.slice(0, 12))
    expect(all).not.toContain(key.slice(-12))
    expect(s.lines.some((l) => l.startsWith('MCP servers: "***'))).toBe(true)
  })

  it('a token as the package version or name in the unpinned-package value', () => {
    for (const secret of [fakeRealFormatKey('github'), fakeRealFormatKey('stripe')]) {
      const s = buildSetup(inv(), [], [], IDS, [fact('mcp.unpinned-package', 'mcpServers.a', `npx pkg@${secret}`), fact('mcp.unpinned-package', 'mcpServers.b', `uvx ${secret}`)])
      expect(everything(s)).not.toContain(secret.slice(-12))
      expect(everything(s)).not.toContain(secret.slice(0, 12))
    }
  })

  it('a key inside an env or header name in the inline-credential key', () => {
    const key = fakeRealFormatKey('aws')
    const s = buildSetup(inv(), [], [], IDS, [fact('mcp.inline-credential', `mcpServers.a.env.${key}_TOKEN`, 'present'), fact('mcp.inline-credential', `mcpServers.a.headers.${key}`, 'present')])
    expect(everything(s)).not.toContain(key.slice(-12))
    expect(everything(s)).not.toContain(key.slice(0, 12))
    expect(s.rows).toHaveLength(2)
  })

  it('ordinary names, specs and keys are unchanged, byte for byte', () => {
    const rows = [fact('mcp.unpinned-package', 'mcpServers.filesystem', 'npx @scope/pkg@1.2.3'), fact('mcp.inline-credential', 'mcpServers.db.env.API_TOKEN', 'present')]
    const s = buildSetup(inv(), [{ name: 'filesystem', file: '.mcp.json' }, { name: 'my-server_2', file: '.mcp.json' }], [], IDS, rows)
    expect(s.rows.map((r) => [r.id, r.key, r.value])).toEqual([
      ['mcp.inline-credential|.mcp.json|mcpServers.db.env.API_TOKEN', 'mcpServers.db.env.API_TOKEN', 'present'],
      ['mcp.unpinned-package|.mcp.json|mcpServers.filesystem', 'mcpServers.filesystem', 'npx @scope/pkg@1.2.3'],
    ])
    expect(s.lines).toContain('MCP servers: "filesystem" (project, .mcp.json); "my-server_2" (project, .mcp.json)')
  })

  it('the fact id is stable across scans, differs for two different keys, and the change line compares', () => {
    const a = fakeRealFormatKey('google')
    const b = a.slice(0, -1) + (a.endsWith('0') ? '1' : '0')
    const scan = (key: string) => buildSetup(inv(), [{ name: key, file: '.mcp.json' }], [], IDS)
    expect(scan(a).set).toEqual(scan(a).set)
    expect(scan(a).set.facts[0].key).not.toEqual(scan(b).set.facts[0].key)
    expect(changeLine(scan(a).set, scan(a).set)).toBeNull()
    expect(changeLine(scan(a).set, scan(b).set)).not.toBeNull()
    const two = buildSetup(inv(), [{ name: a, file: '.mcp.json' }, { name: b, file: '.mcp.json' }], [], IDS)
    expect(two.set.facts).toHaveLength(2)
    expect(JSON.stringify(two.set)).not.toContain(a.slice(-12))
  })
})
