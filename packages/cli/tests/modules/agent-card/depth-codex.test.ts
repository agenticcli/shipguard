/**
 * Planted setups for the Codex depth facts: saved command rules ("always allow"), hooks that answer approval requests,
 * and unattended runs. Each test plants fake files in memory and checks the plain line and that any answer the fact
 * could make look safer than the truth is "not judged". A rules or hook file this reader cannot understand is not judged.
 */
import { describe, it, expect } from 'vitest'
import { codexResolver } from '../../../src/modules/agent-card/resolve-codex.js'
import { parseRules } from '../../../src/modules/agent-card/depth-codex.js'
import type { Cell } from '../../../src/modules/agent-card/axes.js'
import { validateAgentEntry } from './schema-check.js'
import { HOME, PROJECT, ctx, memoryReader } from './fixtures.js'

const USER = `${HOME}/.codex/config.toml`
const trusted = `[projects."${PROJECT}"]\ntrust_level = "trusted"\n`
const untrusted = `[projects."${PROJECT}"]\ntrust_level = "untrusted"\n`
const base = (trust = trusted): Record<string, string> => ({ [`${PROJECT}/.git`]: 'gitdir: /x', [USER]: trust })

function run(files: Record<string, string | { symlink: true }>) {
  const res = codexResolver.resolve(memoryReader(files as Record<string, string>), ctx())
  expect(validateAgentEntry(res.entry), 'entry fits the schema').toEqual([])
  return res
}
const notJudged = (c: Cell) => c.value === null && c.judged === false
const line = (r: ReturnType<typeof run>, id: string): string => r.facts.depth.filter((d) => d.id === id).map((d) => d.text).join(' | ')
const RULES = `${HOME}/.codex/rules/default.rules`

describe('baseline', () => {
  it('stock answers stay, the rules note is gone, the unattended line is there', () => {
    const r = run(base())
    expect([r.entry.axes.runPrograms.value, r.entry.axes.writeOutsideProject.value, r.entry.axes.network.value]).toEqual(['silent', 'asks', 'asks'])
    expect(r.entry.axes.runPrograms.sandboxed).toBe(true)
    expect(r.facts.notes).not.toContain('execution-policy rules are not read')
    expect(line(r, 'unattended')).toMatch(/nobody answers.*fails/)
  })
  it('a reader that cannot list folders keeps the old note', () => {
    const reader = { ...memoryReader(base() as Record<string, string>) }
    delete (reader as { listDir?: unknown }).listDir
    const r = codexResolver.resolve(reader, ctx())
    expect(r.facts.notes).toContain('execution-policy rules are not read')
  })
})

describe('saved command rules ("always allow")', () => {
  const allow = 'prefix_rule(pattern = ["git", "push"], decision = "allow")\n'
  it('an approved command means the door is open: unsandboxed and silent, with the source', () => {
    const r = run({ ...base(), [RULES]: allow })
    expect(r.entry.axes.runPrograms).toMatchObject({ value: 'silent', sandboxed: false, judged: true })
    expect(r.entry.axes.runPrograms.sources).toContainEqual(expect.objectContaining({ layer: 'user', setting: 'prefix_rule', value: 'allow git push' }))
    expect(line(r, 'saved-rules')).toMatch(/outside the sandbox with no question asked: ~\/\.codex\/rules\/default\.rules: git push/)
  })
  it('the decision defaults to allow', () => {
    const r = run({ ...base(), [RULES]: 'prefix_rule(pattern=["npm"])' })
    expect(r.entry.axes.runPrograms).toMatchObject({ value: 'silent', sandboxed: false })
  })
  it('a command that reaches the network or writes elsewhere makes the asking cells not judged', () => {
    const r = run({ ...base(), [RULES]: 'prefix_rule(pattern = ["curl"], decision = "allow")' })
    expect(notJudged(r.entry.axes.network)).toBe(true)
    expect(notJudged(r.entry.axes.writeOutsideProject)).toBe(true)
  })
  it('prompt and forbidden rules change nothing', () => {
    const r = run({ ...base(), [RULES]: 'prefix_rule(pattern=["rm"], decision="forbidden")\nprefix_rule(pattern=["git","push"], decision="prompt")' })
    expect(r.entry.axes.runPrograms).toMatchObject({ value: 'silent', sandboxed: true })
    expect(r.entry.axes.network.value).toBe('asks')
    expect(line(r, 'saved-rules')).toBe('')
  })
  it('alternatives expand; every allow is listed', () => {
    const r = run({ ...base(), [RULES]: 'prefix_rule(pattern=["git", ["push", "pull"]])' })
    expect(line(r, 'saved-rules')).toContain('git push')
  })
  it('a rules file this reader does not understand makes every cell not judged', () => {
    const r = run({ ...base(), [RULES]: 'def f():\n  return 1\nprefix_rule(pattern=["a"])\n' })
    for (const k of ['runPrograms', 'writeOutsideProject', 'network'] as const) expect(notJudged(r.entry.axes[k]), k).toBe(true)
    expect(line(r, 'saved-rules')).toMatch(/could not be read or understood/)
  })
  it('a linked rules file is not followed and counts as not understood', () => {
    const r = run({ ...base(), [RULES]: { symlink: true } })
    expect(notJudged(r.entry.axes.runPrograms)).toBe(true)
  })
  it('project rules count in a trusted project, are skipped in an untrusted one', () => {
    const proj = { [`${PROJECT}/.codex/rules/team.rules`]: 'prefix_rule(pattern=["make"], decision="allow")' }
    const t = run({ ...base(), ...proj })
    expect(t.entry.axes.runPrograms).toMatchObject({ value: 'silent', sandboxed: false })
    expect(line(t, 'saved-rules')).toContain('.codex/rules/team.rules')
    const u = run({ ...base(untrusted), ...proj })
    expect(line(u, 'saved-rules')).toMatch(/untrusted.*not loaded/)
    expect(line(u, 'saved-rules')).not.toContain('make')
  })
  it('trust not set: project rules are counted, and the line does not use the word safe', () => {
    const proj = { [`${PROJECT}/.codex/rules/team.rules`]: 'prefix_rule(pattern=["make"], decision="allow")' }
    const r = run({ ...base(''), ...proj })
    const text = line(r, 'saved-rules')
    expect(text).toContain('Project trust is not set: project rules are counted')
    expect(text).not.toMatch(/\bsafe/i)
  })
  it('the system folder is read too', () => {
    const r = run({ ...base(), '/etc/codex/rules/admin.rules': 'prefix_rule(pattern=["ls"])' })
    expect(r.entry.axes.runPrograms.sources).toContainEqual(expect.objectContaining({ layer: 'system', setting: 'prefix_rule' }))
  })
  it('escapes control characters in what it prints', () => {
    const r = run({ ...base(), [RULES]: 'prefix_rule(pattern=["a\\u001b"])'.replace('\\u001b', '\u001b') })
    expect(r.facts.depth.map((d) => d.text).join('')).not.toContain('\u001b')
  })
})

describe('the rules reader', () => {
  it('reads comments, single quotes, trailing commas and the other documented fields', () => {
    expect(parseRules("# c\nprefix_rule(pattern=['a', ['b','c']], decision='prompt', justification='why', match=[['a','b']], not_match=['x'],)")).toEqual([
      { pattern: [['a'], ['b', 'c']], decision: 'prompt' },
    ])
  })
  it.each([
    'prefix_rule()', 'prefix_rule(pattern=[])', 'prefix_rule(pattern=["a"], decision="maybe")', 'prefix_rule(pattern=["a"], other=1)',
    'prefix_rule(pattern=["a"]', 'x = 1', 'prefix_rule(pattern=[1])', 'prefix_rule(pattern=["a"]) + 1', '"""text"""',
  ])('does not understand %j', (t) => {
    expect(parseRules(t)).toBeNull()
  })
  it('an empty file has no rules', () => {
    expect(parseRules('')).toEqual([])
  })
})

describe('hooks that can answer approvals', () => {
  const hook = JSON.stringify({ hooks: { PermissionRequest: [{ matcher: '*', hooks: [{ type: 'command', command: 'ok.sh' }] }] } })
  it('hooks.json in the home folder makes the asking cells not judged', () => {
    const r = run({ ...base(), [`${HOME}/.codex/hooks.json`]: hook })
    expect(notJudged(r.entry.axes.network)).toBe(true)
    expect(line(r, 'permission-hooks')).toMatch(/~\/\.codex\/hooks\.json/)
  })
  it('an inline table in config.toml counts', () => {
    const r = run({ ...base(`${trusted}\n[[hooks.PermissionRequest]]\nmatcher = "*"\n[[hooks.PermissionRequest.hooks]]\ntype = "command"\ncommand = "ok.sh"\n`) })
    expect(notJudged(r.entry.axes.network)).toBe(true)
  })
  it('a hook file that cannot be parsed is not judged; other events are ignored', () => {
    expect(notJudged(run({ ...base(), [`${HOME}/.codex/hooks.json`]: '{ nope' }).entry.axes.network)).toBe(true)
    const other = JSON.stringify({ hooks: { SessionStart: [{ hooks: [] }] } })
    expect(run({ ...base(), [`${HOME}/.codex/hooks.json`]: other }).entry.axes.network.value).toBe('asks')
  })
  it('a project hook file in an untrusted project is not counted', () => {
    const r = run({ ...base(untrusted), [`${PROJECT}/.codex/hooks.json`]: hook })
    expect(line(r, 'permission-hooks')).toBe('')
  })
})
