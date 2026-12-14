/** Saved Codex rules that allow a broad program, and servers open on every interface: planted bad and good, edge cases, unreadable input. */
import { describe, expect, it } from 'vitest'
import { agentFacts } from '../../../../src/modules/agent-card/facts/index.js'
import { bindsAllInterfaces } from '../../../../src/modules/agent-card/facts/code/bind-all.js'
import { isBroadAllow } from '../../../../src/modules/agent-card/facts/code/codex-rules.js'
import { parseRules } from '../../../../src/modules/agent-card/depth-codex.js'
import { HOME, J, PROJECT } from '../fixtures.js'
import { inputsFrom, type Files } from './helpers.js'

const values = (files: Files, key: string, opts: Parameters<typeof inputsFrom>[1] = {}): string[] =>
  agentFacts(inputsFrom(files, opts)).filter((f) => f.key === key).map((f) => f.value)
const broad = (text: string): boolean => (parseRules(text) ?? []).some(isBroadAllow)

describe('broad allow rules', () => {
  it('one broad program, an interpreter with one word, or a missing decision (allow) is broad', () => {
    expect(broad('prefix_rule(pattern = ["git"], decision = "allow")')).toBe(true)
    expect(broad('prefix_rule(pattern = ["curl"])')).toBe(true)
    expect(broad('prefix_rule(pattern = [["bash", "sh"], "-c"], decision = "allow")')).toBe(true)
    expect(broad('prefix_rule(pattern = ["/usr/bin/python3"], decision = "allow")')).toBe(true)
  })
  it('a narrow rule, a prompt or a forbidden decision is not', () => {
    expect(broad('prefix_rule(pattern = ["git", "status"], decision = "allow")')).toBe(false)
    expect(broad('prefix_rule(pattern = ["git"], decision = "prompt")')).toBe(false)
    expect(broad('prefix_rule(pattern = ["curl"], decision = "forbidden")')).toBe(false)
    expect(broad('prefix_rule(pattern = ["ls"], decision = "allow")')).toBe(false)
  })
  it('producer: a home rules file read with a yes; an untrusted project folder is not read; a bad file gives nothing', () => {
    const rules = (t: string): Files => ({ [`${HOME}/.codex/rules/default.rules`]: t, [`${HOME}/.codex/config.toml`]: 'model = "zz"\n' })
    expect(values(rules('prefix_rule(pattern = ["git"], decision = "allow")\n'), 'perm.codex-rule.broad-allow', { homeRead: true })).toEqual(['true'])
    expect(values(rules('prefix_rule(pattern = ["git", "log"], decision = "allow")\n'), 'perm.codex-rule.broad-allow', { homeRead: true })).toEqual(['false'])
    expect(values(rules('this is not a rule file'), 'perm.codex-rule.broad-allow', { homeRead: true })).toEqual([])
    const untrusted: Files = {
      [`${HOME}/.codex/config.toml`]: `[projects."${PROJECT}"]\ntrust_level = "untrusted"\n`,
      [`${PROJECT}/.codex/rules/zz.rules`]: 'prefix_rule(pattern = ["git"], decision = "allow")\n',
    }
    expect(values(untrusted, 'perm.codex-rule.broad-allow', { homeRead: true })).toEqual(['false'])
  })
})

describe('bind all interfaces', () => {
  it('a host flag, an address word or a container port with no address opens every interface', () => {
    expect(bindsAllInterfaces(['tool', '--host', '0.0.0.0'])).toBe(true)
    expect(bindsAllInterfaces(['tool', '--host=0.0.0.0'])).toBe(true)
    expect(bindsAllInterfaces(['tool', '--bind', '[::]'])).toBe(true)
    expect(bindsAllInterfaces(['tool', '0.0.0.0:8080'])).toBe(true)
    expect(bindsAllInterfaces(['docker', 'run', '-p', '8080:8080', 'img'])).toBe(true)
    expect(bindsAllInterfaces(['docker', 'run', '--publish=0.0.0.0:8080:8080', 'img'])).toBe(true)
  })
  it('loopback, no host flag and a loopback-bound container port are clear', () => {
    expect(bindsAllInterfaces(['tool', '--host', '127.0.0.1'])).toBe(false)
    expect(bindsAllInterfaces(['tool', '--port', '9000'])).toBe(false)
    expect(bindsAllInterfaces(['docker', 'run', '-p', '127.0.0.1:8080:8080', 'img'])).toBe(false)
    expect(bindsAllInterfaces(['tool', '--note', '0.0.0.0'])).toBe(false)
  })
  it('producer: env host, remote servers skipped, odd launch words give nothing', () => {
    const mcp = (s: object): Files => ({ [`${PROJECT}/.mcp.json`]: J({ mcpServers: { zz: s } }) })
    expect(values(mcp({ command: 'zz', env: { HOST: '0.0.0.0' } }), 'mcp.launch.bind-all-interfaces')).toEqual(['true'])
    expect(values(mcp({ command: 'zz', args: ['--port', '1'] }), 'mcp.launch.bind-all-interfaces')).toEqual(['false'])
    expect(values(mcp({ type: 'http', url: 'https://example.com/mcp' }), 'mcp.launch.bind-all-interfaces')).toEqual(['false'])
    expect(values(mcp({ command: 'zz', args: [1] }), 'mcp.launch.bind-all-interfaces')).toEqual([])
  })
})
