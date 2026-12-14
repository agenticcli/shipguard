/**
 * The table runner and the test helpers on made-up lines (keys here are invented and are not in the contract): each
 * source and each shape gives the three answers (a value, a clear value, or nothing when not read).
 */
import { describe, expect, it } from 'vitest'
import { runTable } from '../../../../src/modules/agent-card/facts/table-run.js'
import type { TableLine } from '../../../../src/modules/agent-card/facts/table.js'
import { agentFacts } from '../../../../src/modules/agent-card/facts/index.js'
import { agentPackages } from '../../../../src/modules/agent-card/facts/packages.js'
import { HOME, J, PROJECT } from '../fixtures.js'
import { inputsFrom, sampleInputs } from './helpers.js'
import type { SamplePair } from './table-samples.js'

const vals = (key: string, line: TableLine, i: ReturnType<typeof inputsFrom>): string[] => runTable([line], i).filter((f) => f.key === key).map((f) => f.value)

const valueLine: TableLine = { fact: 'zz.value', source: 'claude', path: ['zz', 'flag'], op: 'value', unset: 'false' }
const serverLine: TableLine = {
  fact: 'zz.server-any', source: 'servers', path: ['command'], op: 'anyItem', test: (v) => (typeof v === 'string' ? v === 'zz-run' : null),
}
const codexLine: TableLine = { fact: 'zz.codex-keys', source: 'codex', path: ['zz_table'], op: 'keys', expect: 'alpha' }
const statLine: TableLine = { fact: 'zz.mode-open', source: 'path', path: '~/.zz/file', op: 'stat', test: 'mode-open' }
const mdLine: TableLine = {
  fact: 'zz.md-any', source: 'markdown', mdKind: 'skill', path: ['allowed-tools'], op: 'anyItem', test: (v) => v !== undefined,
}

/** The sample inputs of the made-up lines, by fact. */
const SAMPLES: Record<string, SamplePair> = {
  'zz.value': { bad: { settings: { zz: { flag: true } } }, good: { settings: { zz: { flag: false } } } },
  'zz.server-any': { bad: { servers: { a: { command: 'zz-run' } } }, good: { servers: { a: { command: 'node' } } } },
  'zz.codex-keys': { bad: { toml: { zz_table: { alpha: 1 } } }, good: { toml: { other: 1 } } },
  'zz.mode-open': { bad: { file: 0o644 }, good: { file: 0o600 } },
  'zz.md-any': { bad: { markdown: '---\nname: s\nallowed-tools: Bash\n---\nbody\n' }, good: { markdown: '---\nname: s\n---\nbody\n' } },
}

describe('table runner on made-up lines', () => {
  for (const line of [valueLine, serverLine, codexLine, statLine, mdLine]) {
    it(`${line.fact}: bad gives ${line.expect ?? 'true'}, good is read and differs`, () => {
      const s = SAMPLES[line.fact]!
      expect(vals(line.fact, line, sampleInputs(line, s.bad))).toContain(line.expect ?? 'true')
      const good = vals(line.fact, line, sampleInputs(line, s.good))
      expect(good.length).toBeGreaterThan(0)
      expect(good).not.toContain(line.expect ?? 'true')
    })
  }

  it('an unset value reads as the vendor default only when every file was read and the agent is there', () => {
    const settings = { [`${HOME}/.claude/settings.json`]: J({ other: 1 }) }
    expect(vals('zz.value', valueLine, inputsFrom(settings))).toEqual(['false'])
    expect(vals('zz.value', valueLine, inputsFrom(settings, { homeRead: false }))).toEqual([])
    expect(vals('zz.value', valueLine, inputsFrom({ [`${PROJECT}/.claude/settings.json`]: { unreadable: 'denied' } }))).toEqual([])
  })

  it('with no settings file of an agent at all, a default or an empty list gives no answer, except for project-only lines', () => {
    const anyAllow: TableLine = { fact: 'zz.allow-any', source: 'claude', path: ['permissions', 'allow'], op: 'anyItem', test: (v) => v === 'zz' }
    const projectOnly: TableLine = { ...anyAllow, fact: 'zz.project-any', layers: ['project', 'project-local'] }
    expect(vals('zz.value', valueLine, inputsFrom({}))).toEqual([])
    expect(vals('zz.allow-any', anyAllow, inputsFrom({}))).toEqual([])
    expect(vals('zz.codex-keys', codexLine, inputsFrom({}))).toEqual([])
    expect(vals('zz.project-any', projectOnly, inputsFrom({}))).toEqual(['false'])
  })

  it('a server list is not judged clear without a yes for the home folder', () => {
    const files = { [`${PROJECT}/.mcp.json`]: J({ mcpServers: { a: { command: 'node' } } }) }
    expect(vals('zz.server-any', serverLine, inputsFrom(files))).toEqual(['false'])
    expect(vals('zz.server-any', serverLine, inputsFrom(files, { homeRead: false }))).toEqual([])
  })

  it('a home file mode is not looked at without a yes', () => {
    expect(vals('zz.mode-open', statLine, inputsFrom({ [`${HOME}/.zz/file`]: 'x' }, { homeRead: false, modes: { [`${HOME}/.zz/file`]: 0o644 } }))).toEqual([])
  })

  it('only the needed parts of the home settings file are kept', () => {
    const i = inputsFrom({ [`${HOME}/.claude.json`]: J({ flag: true, history: [{ text: 'x' }], projects: { [PROJECT]: { hasTrustDialogAccepted: true, trusted: true, mcpServers: { a: { command: 'node' } }, deep: { x: 1 } }, '/other': { trusted: false } } }) })
    expect(i.claudeJson).toEqual({ project: { hasTrustDialogAccepted: true } })
    expect(i.servers.items.map((s) => `${s.scope}:${s.name}`)).toEqual(['local:a'])
  })

  it('agent facts never throw on broken files and the agent packages come from read versions only', () => {
    const broken = { [`${PROJECT}/.mcp.json`]: '{', [`${HOME}/.claude.json`]: 'not json', [`${PROJECT}/.codex/config.toml`]: '[[[' }
    expect(() => agentFacts(inputsFrom(broken))).not.toThrow()
    expect(agentPackages(inputsFrom({}, { versions: { 'claude-code': '2.0.1', codex: null } }))).toEqual([{ name: '@anthropic-ai/claude-code', version: '2.0.1' }])
  })
})
