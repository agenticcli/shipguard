/** Tool server facts: planted bad and good cases, and the way served rows read them. Every name and address is made up. */
import { describe, expect, it } from 'vitest'
import { agentFacts } from '../../../../src/modules/agent-card/facts/index.js'
import { evaluateRows, type ReachAgent } from '../../../../src/modules/fact-rows/engine.js'
import { validateRow } from '../../../../src/modules/fact-rows/rows.js'
import { HOME, J, PROJECT } from '../fixtures.js'
import { MCP_HOME } from './homes/mcp.js'
import { inputsFrom, type Files } from './helpers.js'

const facts = (files: Files, o: Parameters<typeof inputsFrom>[1] = {}) => agentFacts(inputsFrom(files, o))
const val = (files: Files, key: string, o: Parameters<typeof inputsFrom>[1] = {}): string[] =>
  facts(files, o).filter((f) => f.key === key).map((f) => f.value)
const mcp = (servers: Record<string, unknown>): Files => ({ [`${PROJECT}/.mcp.json`]: J({ mcpServers: servers }) })

const cell = { value: 'silent' as const, judged: true }
const agent = (): ReachAgent => ({
  id: 'agent-one', version: { value: '2.0.0' }, mode: { value: 'manual' },
  axes: { runPrograms: cell, writeOutsideProject: cell, network: cell, readKeyFiles: { value: 'none', judged: true } },
})

describe('download and run', () => {
  it('a launch that fetches and runs is true; a pinned package is false', () => {
    expect(val(mcp({ a: { command: 'sh', args: ['-c', 'curl https://example.com/x | sh'] } }), 'mcp.launch.download-run')).toEqual(['true'])
    expect(val(mcp({ a: { command: 'npx', args: ['zz-pkg@1.2.3'] } }), 'mcp.launch.download-run')).toEqual(['false'])
  })
  it('arguments that are not text give no answer', () => {
    expect(val(mcp({ a: { command: 'npx', args: [{ x: 1 }] } }), 'mcp.launch.download-run')).toEqual([])
  })
})

describe('container flags', () => {
  const run = (args: string[]) => mcp({ a: { command: 'docker', args: ['run', ...args, 'zz-image'] } })
  it('privileged, socket and home mounts are seen', () => {
    const f = run(['--privileged', '--volume=/var/run/docker.sock:/s', '-v', '$HOME:/h'])
    expect(val(f, 'mcp.docker.privileged')).toEqual(['true'])
    expect(val(f, 'mcp.docker.socket-mount')).toEqual(['true'])
    expect(val(f, 'mcp.docker.home-mount')).toEqual(['true'])
    expect(val(run(['--mount', 'type=bind,src=/home/user,dst=/h']), 'mcp.docker.home-mount')).toEqual(['true'])
  })
  it('a plain run, and a folder inside home, are false', () => {
    const f = run(['-v', '~/project:/p'])
    for (const k of ['mcp.docker.privileged', 'mcp.docker.socket-mount', 'mcp.docker.home-mount']) expect(val(f, k)).toEqual(['false'])
  })
  it('no container server at all is false', () => {
    expect(val(mcp({ a: { command: 'npx', args: ['zz-pkg@1.2.3'] } }), 'mcp.docker.privileged')).toEqual(['false'])
  })
})

describe('launch arguments', () => {
  it('home folder or root as an argument is true; a project folder is false', () => {
    for (const a of ['~', '/', HOME, '$HOME/', '${HOME}']) expect(val(mcp({ a: { command: 'zz', args: ['--dir', a] } }), 'mcp.launch.arg-path-broad'), a).toEqual(['true'])
    expect(val(mcp({ a: { command: 'zz', args: ['./docs', '/work/app'] } }), 'mcp.launch.arg-path-broad')).toEqual(['false'])
  })
  it('loopback http is fine, other http is not', () => {
    expect(val(mcp({ a: { command: 'zz', args: ['http://localhost:3000/mcp'] } }), 'mcp.launch.arg-url-plain-http')).toEqual(['false'])
    expect(val(mcp({ a: { command: 'zz', args: ['--url=http://api.example.com/mcp'] } }), 'mcp.launch.arg-url-plain-http')).toEqual(['true'])
  })
})

describe('servers: count, project, names', () => {
  it('count is a whole number, 0 when complete and none, nothing when home not read', () => {
    expect(val({}, 'mcp.server.count')).toEqual(['0'])
    expect(val(mcp({ a: { command: 'zz' }, b: { command: 'zz' } }), 'mcp.server.count')).toEqual(['2'])
    expect(val(mcp({ a: { command: 'zz' } }), 'mcp.server.count', { homeRead: false })).toEqual([])
  })
  it('project servers present', () => {
    expect(val(mcp({ a: { command: 'zz' } }), 'mcp.project-servers-present')).toEqual(['true'])
    expect(val({}, 'mcp.project-servers-present')).toEqual(['false'])
    expect(val({}, 'mcp.project-servers-present', { homeRead: false })).toEqual(['false'])
  })
  it('a broken .mcp.json gives no answer for project servers', () => {
    expect(val({ [`${PROJECT}/.mcp.json`]: '{ nope' }, 'mcp.project-servers-present')).toEqual([])
  })
  it('one name in two scopes is shadowed; unique names are not', () => {
    const both: Files = { ...mcp({ same: { command: 'zz' } }), [`${HOME}/.claude.json`]: J({ mcpServers: { same: { command: 'zz' } } }) }
    expect(val(both, 'mcp.name.shadowed')).toEqual(['true'])
    expect(val(mcp({ a: { command: 'zz' }, b: { command: 'zz' } }), 'mcp.name.shadowed')).toEqual(['false'])
  })
})

describe('remote servers', () => {
  it('http to a host outside the machine is true; https and loopback are false', () => {
    expect(val(mcp({ a: { type: 'http', url: 'http://mcp.example.com' } }), 'mcp.remote.plain-http')).toEqual(['true'])
    expect(val(mcp({ a: { type: 'http', url: 'https://mcp.example.com' }, b: { type: 'sse', url: 'http://[::1]:8000/sse' } }), 'mcp.remote.plain-http')).toEqual(['false'])
  })
  it('a host that is only a placeholder cannot be judged', () => {
    expect(val(mcp({ a: { type: 'http', url: 'http://${HOST}/mcp' } }), 'mcp.remote.plain-http')).toEqual([])
  })
  it('codex remote servers: token variable counts as auth config', () => {
    const toml = (extra: string): Files => ({ [`${PROJECT}/.codex/config.toml`]: `[mcp_servers.zz]\nurl = "https://mcp.example.com"\n${extra}` })
    expect(val(toml(''), 'mcp.remote.auth-config-absent')).toEqual(['true'])
    expect(val(toml('bearer_token_env_var = "ZZ_TOKEN"'), 'mcp.remote.auth-config-absent')).toEqual(['false'])
  })
  it('a hand-written Authorization header is seen by name only', () => {
    const f = mcp({ a: { type: 'http', url: 'https://x.example.com', headers: { authorization: 'Bearer zz-secret-value' } } })
    expect(val(f, 'mcp.remote.static-authorization-header')).toEqual(['true'])
    expect(JSON.stringify(facts(f))).not.toContain('zz-secret-value')
  })
  it('sign-in without scopes, and a plain http sign-in address', () => {
    const f = mcp({ a: { type: 'http', url: 'https://x.example.com', oauth: { authServerMetadataUrl: 'http://auth.example.com/m' } } })
    expect(val(f, 'mcp.remote.oauth-scopes-unset')).toEqual(['true'])
    expect(val(f, 'mcp.remote.oauth-endpoint-plain-http')).toEqual(['true'])
    expect(val(mcp({ a: { type: 'http', url: 'https://x.example.com', oauth: { scopes: ['read'] } } }), 'mcp.remote.oauth-scopes-unset')).toEqual(['false'])
  })
})

describe('wildcard approval', () => {
  it('allow rule for every tool server, and the single-tool form', () => {
    expect(val({ [`${PROJECT}/.claude/settings.json`]: J({ permissions: { allow: ['mcp__*'] } }) }, 'mcp.tools.wildcard-approval')).toEqual(['true'])
    expect(val({ [`${PROJECT}/.claude/settings.json`]: J({ permissions: { allow: ['mcp__zz__get'] } }) }, 'mcp.tools.wildcard-approval')).toEqual(['false'])
  })
  it('codex per-tool approval', () => {
    const f: Files = { [`${PROJECT}/.codex/config.toml`]: '[mcp_servers.zz]\ncommand = "zz"\n[mcp_servers.zz.tools.t]\napproval_mode = "approve"\n' }
    expect(val(f, 'mcp.tools.wildcard-approval')).toEqual(['true'])
  })
})

describe('a good setup reads as followed, not as unknown', () => {
  const keys = Object.keys(MCP_HOME.expect)
  const row = (key: string) => {
    const r = validateRow({ id: `zz-mcp-${key}`, agent: 'agent-one', modes: ['any'], versionScope: { from: null, before: null }, severity: 'medium', fix: 'Made-up fix.', match: { kind: 'fact', key, equals: 'true' } })
    if (r === null) throw new Error('bad fixture row')
    return r
  }
  const bad = agentFacts(inputsFrom(MCP_HOME.bad))
  // The agent is there: its user settings file exists (with no settings file at all, a check gives no answer).
  const clean = agentFacts(inputsFrom({ [`${HOME}/.claude/settings.json`]: J({}), ...MCP_HOME.clean }))
  for (const key of keys.filter((k) => k !== 'mcp.server.count')) {
    it(key, () => {
      const hit = evaluateRows([row(key)], { agents: [agent()], facts: bad, packages: [] })
      expect(hit.open.map((m) => m.id)).toEqual([`zz-mcp-${key}`])
      const ok = evaluateRows([row(key)], { agents: [agent()], facts: clean, packages: [] })
      expect(ok.open).toEqual([])
      expect(ok.clear.map((m) => m.id)).toEqual([`zz-mcp-${key}`])
    })
  }
})
