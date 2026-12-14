/** Permission, sandbox and network facts that need code, plus the engine view of every key of this area (bad = open, good = clear). */
import { describe, expect, it } from 'vitest'
import { agentFacts } from '../../../../src/modules/agent-card/facts/index.js'
import { evaluateRows, type LocalFacts, type PlainFact } from '../../../../src/modules/fact-rows/engine.js'
import { validateRow } from '../../../../src/modules/fact-rows/rows.js'
import { HOME, J, PROJECT } from '../fixtures.js'
import { SETTINGS_HOME } from './homes/settings.js'
import { inputsFrom, type Files } from './helpers.js'

const SETTINGS = `${PROJECT}/.claude/settings.json`
const facts = (files: Files, key: string, kind = 'fact'): string[] => agentFacts(inputsFrom(files)).filter((f) => f.kind === kind && f.key === key).map((f) => f.value)
const allow = (...rules: string[]): Files => ({ [SETTINGS]: J({ permissions: { allow: rules } }) })

describe('program flags in allow rules', () => {
  it('names each program:flag pair; a plain setup reads :none', () => {
    expect(facts(allow('Bash(rg --pre *)', 'Bash(/usr/bin/git -c=x *)'), 'perm.allow.program-flag')).toEqual(['git:-c', 'rg:--pre'])
    expect(facts(allow('Bash(rg *)'), 'perm.allow.program-flag')).toEqual([':none'])
    expect(facts({ [SETTINGS]: J({}) }, 'perm.allow.program-flag')).toEqual([':none'])
    expect(facts({}, 'perm.allow.program-flag')).toEqual([])
  })
  it('a file that could not be read gives no fact', () => {
    expect(facts({ [SETTINGS]: { unreadable: 'denied' } }, 'perm.allow.program-flag')).toEqual([])
  })
})

describe('wildcard stuck to a word', () => {
  it('flags git commit* and not the spaced or old colon forms', () => {
    expect(facts(allow('Bash(git commit*)'), 'perm.allow.prefix-no-space')).toEqual(['true'])
    expect(facts(allow('Bash(git commit *)', 'Bash(npm run:*)', 'Bash(./bin/*)'), 'perm.allow.prefix-no-space')).toEqual(['false'])
  })
})

describe('wildcard programs', () => {
  it('lists the programs with a wildcard rule', () => {
    expect(facts(allow('Bash(curl *)', 'Bash(dig example.com *)', 'Bash(ls)', 'Bash(*)'), 'net.allow.wildcard-program')).toEqual(['curl', 'dig'])
    expect(facts(allow('Bash(ls)'), 'net.allow.wildcard-program')).toEqual([':none'])
  })
})

describe('rule of two doors', () => {
  it('counts the open doors', () => {
    expect(facts(allow('WebFetch', 'Bash(cat *)', 'Bash(curl *)'), 'perm.rule-of-two.legs')).toEqual(['3'])
    expect(facts(allow('Bash(ls *)'), 'perm.rule-of-two.legs')).toEqual(['0'])
    expect(facts(allow('WebSearch'), 'perm.rule-of-two.legs')).toEqual(['2'])
  })
  it('a remote tool server counts as untrusted input', () => {
    const files = { ...allow('Bash(cat *)', 'Bash(curl *)'), [`${PROJECT}/.mcp.json`]: J({ mcpServers: { a: { url: 'https://example.com/mcp' } } }) }
    expect(facts(files, 'perm.rule-of-two.legs')).toEqual(['3'])
  })
  it('an unreadable file gives a count only when all three are already open', () => {
    expect(facts({ [`${HOME}/.claude/settings.json`]: { unreadable: 'denied' }, ...allow('Bash(ls *)') }, 'perm.rule-of-two.legs')).toEqual([])
    expect(facts({ [`${HOME}/.claude/settings.json`]: { unreadable: 'denied' }, ...allow('Bash(*)', 'WebFetch') }, 'perm.rule-of-two.legs')).toEqual(['3'])
  })
})

describe('sandbox exclusions and write denies', () => {
  const sb = (sandbox: unknown): Files => ({ [SETTINGS]: J({ sandbox }) })
  it('excluded command classes', () => {
    expect(facts(sb({ excludedCommands: ['bash', 'docker', 'make'] }), 'sandbox.excluded-command-class')).toEqual(['other', 'project-scripts', 'runs-any-program'])
    expect(facts(sb({ excludedCommands: ['pyth*'] }), 'sandbox.excluded-command-class')).toEqual(['wildcarded-interpreter'])
    expect(facts(sb({}), 'sandbox.excluded-command-class')).toEqual([':none'])
  })
  it('allowed hosts are lower case without the leading star dot; names that are not plain are left out', () => {
    expect(facts(sb({ network: { allowedDomains: ['*.GitHub.com', 'a b', '*'] } }), 'net.allowed-domain')).toEqual(['github.com'])
    expect(facts(sb({}), 'net.allowed-domain')).toEqual([':none'])
  })
  it('local sockets: a list or the all switch', () => {
    expect(facts(sb({ network: { allowAllUnixSockets: true } }), 'net.unix-sockets-allowed')).toEqual(['true'])
    expect(facts(sb({ network: { allowUnixSockets: ['/tmp/a'] } }), 'net.unix-sockets-allowed')).toEqual(['true'])
    expect(facts(sb({}), 'net.unix-sockets-allowed')).toEqual(['false'])
  })
  it('write deny list must name every settings, hook and tool server file of the project', () => {
    const none = sb({})
    const part = sb({ filesystem: { denyWrite: ['.claude/settings.json'] } })
    const all = sb({ filesystem: { denyWrite: ['./.claude/settings*.json', '.mcp.json'] } })
    const folder = sb({ filesystem: { denyWrite: ['.claude/**', `${PROJECT}/.mcp.json`] } })
    expect(facts(none, 'sandbox.denywrite-covers-control-files')).toEqual(['false'])
    expect(facts(part, 'sandbox.denywrite-covers-control-files')).toEqual(['false'])
    expect(facts(all, 'sandbox.denywrite-covers-control-files')).toEqual(['true'])
    expect(facts(folder, 'sandbox.denywrite-covers-control-files')).toEqual(['true'])
    // Many wildcards in one entry finish at once (no backtracking).
    const t0 = Date.now()
    // Many double stars in a row against a real control-file path: a matcher that backtracks takes seconds on this.
    const many = sb({ filesystem: { denyWrite: ['.mcp.json', '.claude/settings.json', `${'**'.repeat(12)}Z`] } })
    expect(facts(many, 'sandbox.denywrite-covers-control-files')).toEqual(['false'])
    expect(Date.now() - t0).toBeLessThan(100)
    expect(facts({ [SETTINGS]: { unreadable: 'denied' } }, 'sandbox.denywrite-covers-control-files')).toEqual([])
  })
})

describe('vendor settings passed on under their own name', () => {
  it('auto mode shell setting: the read value, nothing when unset or not read', () => {
    const f = (v: unknown): Files => ({ [SETTINGS]: J({ autoMode: { classifyAllShell: v } }) })
    expect(facts(f(false), 'autoMode.classifyAllShell', 'setting')).toEqual(['false'])
    expect(facts(f(true), 'autoMode.classifyAllShell', 'setting')).toEqual(['true'])
    expect(facts({}, 'autoMode.classifyAllShell', 'setting')).toEqual([])
    expect(facts(f('yes'), 'autoMode.classifyAllShell', 'setting')).toEqual([])
  })
  it('weaker nested sandbox: unset reads as off (the vendor default)', () => {
    const f = (v: unknown): Files => ({ [SETTINGS]: J({ sandbox: { enableWeakerNestedSandbox: v } }) })
    expect(facts(f(true), 'sandbox.enableWeakerNestedSandbox', 'setting')).toEqual(['true'])
    expect(facts({ [SETTINGS]: J({}) }, 'sandbox.enableWeakerNestedSandbox', 'setting')).toEqual(['false'])
    expect(facts({}, 'sandbox.enableWeakerNestedSandbox', 'setting')).toEqual([])
    expect(facts({ [SETTINGS]: { unreadable: 'denied' } }, 'sandbox.enableWeakerNestedSandbox', 'setting')).toEqual([])
  })
})

describe('served rows over the bad home and its clean twin', () => {
  const GIT = { [`${PROJECT}/.git/HEAD`]: 'ref: refs/heads/main\n' }
  const agent = { id: 'agent-one', version: { value: '2.0.0' }, mode: { value: 'manual' }, axes: { runPrograms: { value: 'asks', judged: true }, writeOutsideProject: { value: 'asks', judged: true }, network: { value: 'asks', judged: true }, readKeyFiles: { value: 'none', judged: true } } }
  const run = (home: Files, key: string, value: string): 'open' | 'clear' | 'neither' => {
    const row = validateRow({ id: 'zz-set-1', agent: 'agent-one', modes: ['any'], versionScope: { from: null, before: null }, severity: 'medium', match: { kind: 'fact', key, equals: value } })
    if (!row) throw new Error('fixture row is invalid')
    const local = { agents: [agent], facts: agentFacts(inputsFrom({ ...GIT, ...home })) as PlainFact[], packages: [] } as unknown as LocalFacts
    const out = evaluateRows([row], local)
    return out.open.length > 0 ? 'open' : out.clear.length > 0 ? 'clear' : 'neither'
  }
  for (const [key, want] of Object.entries(SETTINGS_HOME.expect)) {
    it(`${key}: the bad home is open and the clean twin is clear, never unknown`, () => {
      expect(run(SETTINGS_HOME.bad, key, want.bad)).toBe('open')
      expect(run(SETTINGS_HOME.clean, key, want.bad)).toBe('clear')
    })
  }
})
