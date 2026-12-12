/** Exact agent-config facts (modules/agent-inventory/facts.ts): a real-shaped file gives its fact, the clean twin gives none. */
import { describe, expect, it } from 'vitest'
import { extractFacts } from '../../../src/modules/agent-inventory/facts.js'
import { parseTomlLite } from '../../../src/modules/agent-inventory/toml-lite.js'

/** The extractor with the credential kind on (the code is kept; a scan runs with it off, see the test at the end of this file). */
const ON = { inlineCredential: true }
const claude = (obj: unknown, rel = '.claude/settings.json') => extractFacts('settings-json', rel, JSON.stringify(obj))
const mcp = (obj: unknown, rel = '.mcp.json') => extractFacts('mcp-json', rel, JSON.stringify(obj), ON)
const kinds = (f: Array<{ kind: string }>) => f.map((x) => x.kind)

describe('Claude Code settings facts', () => {
  it('bypassPermissions as the default mode is a fact; the other documented modes are not', () => {
    expect(kinds(claude({ permissions: { defaultMode: 'bypassPermissions' } }))).toEqual(['claude.permissions.bypass'])
    for (const mode of ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk']) expect(claude({ permissions: { defaultMode: mode } })).toEqual([])
  })
  it('a bare Bash allow rule (or Bash(*)) is allow-all; a scoped rule is not', () => {
    const f = claude({ permissions: { allow: ['Bash', 'Bash(*)', 'Read'] } })
    expect(f.map((x) => x.value)).toEqual(['Bash'])
    expect(claude({ permissions: { allow: ['Bash(git status)', 'Bash(npm run *)', 'Read'] } })).toEqual([])
  })
  it('hooks disabled, sandbox off, MCP approve-all: only the exact documented values', () => {
    expect(kinds(claude({ disableAllHooks: true, sandbox: { enabled: false }, enableAllProjectMcpServers: true }))).toEqual([
      'claude.hooks.disabled', 'claude.mcp.approve-all', 'claude.sandbox.off',
    ])
    expect(claude({ disableAllHooks: false, sandbox: { enabled: true }, enableAllProjectMcpServers: false })).toEqual([])
    expect(claude({ disableAllHooks: 'true', sandbox: { enabled: 'false' } })).toEqual([])
    // An unset sandbox is the default (off), but nothing is written: no fact.
    expect(claude({ sandbox: {} })).toEqual([])
  })
  it('apiKeyHelper is "set", never its command; the base URL shows the origin only', () => {
    const f = claude({ apiKeyHelper: 'cat ~/.secret-key', env: { ANTHROPIC_BASE_URL: 'https://user:pw@proxy.example.com:8443/v1/path?k=1' } })
    expect(f.map((x) => [x.kind, x.value])).toEqual([['claude.api-key-helper', 'set'], ['claude.base-url', 'https://proxy.example.com:8443']])
    expect(JSON.stringify(f)).not.toMatch(/secret-key|user|pw|k=1/)
  })
  it('only the two Claude settings files; Cursor files and other paths give nothing', () => {
    const body = { disableAllHooks: true }
    expect(claude(body, '.claude/settings.local.json')).toHaveLength(1)
    expect(claude(body, '.cursor/hooks.json')).toEqual([])
    expect(claude(body, '.cursor/cli.json')).toEqual([])
  })
  it('malformed or non-object JSON gives no fact', () => {
    expect(extractFacts('settings-json', '.claude/settings.json', '{ "disableAllHooks": true,')).toEqual([])
    expect(extractFacts('settings-json', '.claude/settings.json', '[true]')).toEqual([])
  })
})

describe('Codex config.toml facts', () => {
  const codex = (t: string) => extractFacts('settings-toml', '.codex/config.toml', t, ON)
  it('approval_policy never and sandbox_mode danger-full-access', () => {
    const f = codex('model = "gpt-5"\napproval_policy = "never"\nsandbox_mode = "danger-full-access"\n')
    expect(f.map((x) => [x.kind, x.key, x.value])).toEqual([
      ['codex.approval.never', 'approval_policy', 'never'],
      ['codex.sandbox.full-access', 'sandbox_mode', 'danger-full-access'],
    ])
  })
  it('the clean twin gives none', () => {
    expect(codex('approval_policy = "on-request"\nsandbox_mode = "workspace-write"\n[sandbox_workspace_write]\nnetwork_access = false\n')).toEqual([])
  })
  it('profiles and the default permissions profile are read', () => {
    const f = codex('default_permissions = ":danger-full-access"\n[profiles.ci]\napproval_policy = "never"\n')
    expect(f.map((x) => x.key).sort()).toEqual(['default_permissions', 'profiles.ci.approval_policy'])
  })
  it('a malformed part gives no fact (never a guess); settings read before it stay', () => {
    expect(codex('sandbox_mode = danger\napproval_policy = "never"\n')).toEqual([])
    expect(codex('[unclosed\napproval_policy = "never"\n')).toEqual([])
    expect(parseTomlLite('approval_policy = "never"\nsandbox_mode = danger\n')).toBeNull()
  })
  it('a commented-out setting is not a fact', () => {
    expect(codex('# approval_policy = "never"\napproval_policy = "on-request" # never\n')).toEqual([])
  })
})

describe('MCP server facts', () => {
  const free = (f: Array<{ tier: string; kind: string; value: string }>) => f.filter((x) => x.tier === 'free')
  it('npx and uvx without a pinned version are the Free fact', () => {
    const f = mcp({ mcpServers: {
      a: { command: 'npx', args: ['-y', '@acme/mcp-db'] },
      b: { command: 'npx', args: ['-y', 'mcp-files@latest'] },
      c: { command: 'uvx', args: ['mcp-server-git'] },
      d: { command: 'npx', args: ['--package=mcp-x@^1.2.0', 'mcp-x'] },
    } })
    expect(free(f).map((x) => x.value)).toEqual(['npx @acme/mcp-db', 'npx mcp-files@latest', 'uvx mcp-server-git', 'npx mcp-x@^1.2.0'])
    expect(f.every((x) => x.tier === 'free' && x.kind === 'mcp.unpinned-package')).toBe(true)
  })
  it('an exact version, a path, a URL, a binary or an unknown flag is not a fact', () => {
    expect(mcp({ mcpServers: {
      a: { command: 'npx', args: ['-y', '@acme/mcp-db@1.4.2'] },
      b: { command: 'uvx', args: ['mcp-server-git==0.6.2'] },
      c: { command: 'uvx', args: ['mcp-server-git@0.6.2'] },
      d: { command: './bin/server', args: [] },
      e: { command: 'npx', args: ['-y', './local-pkg'] },
      f: { command: 'npx', args: ['--weird-flag', 'pkg'] },
      g: { command: 'node', args: ['server.js'] },
      h: { type: 'http', url: 'https://mcp.example.com/mcp' },
      i: { command: 'npx', args: 'not-a-list' },
    } })).toEqual([])
  })
  it('a literal credential in env, headers or a flag is "present", never its value', () => {
    const f = mcp({ mcpServers: {
      s: { command: 'node', args: ['s.js', '--api-key', 'sk-live-ABC123'], env: { GITHUB_TOKEN: 'ghp_realtokenvalue', LOG_LEVEL: 'debug' } },
      h: { type: 'http', url: 'https://x.example.com', headers: { Authorization: 'Bearer abc.def.ghi' } },
    } })
    expect(f.map((x) => x.key).sort()).toEqual(['mcpServers.h.headers.Authorization', 'mcpServers.s.args.--api-key', 'mcpServers.s.env.GITHUB_TOKEN'])
    expect(f.every((x) => x.kind === 'mcp.inline-credential' && x.value === 'present' && x.tier === 'pro')).toBe(true)
    expect(JSON.stringify(f)).not.toMatch(/ghp_|sk-live|abc\.def/)
  })
  it('a pointer to a secret store or another variable, and an unset marker, is not an inline credential', () => {
    const refs = ['{env:API_KEY}', '{API_KEY}', '{{ secrets.API_KEY }}', 'op://vault/item/key', 'vault:secret/x', 'keychain:svc', 'file:/run/secrets/x', 'secret://x', '@env:API_KEY', 'process.env.API_KEY', 'env(API_KEY)', 'env:API_KEY', 'unset', 'empty', 'n/a']
    for (const v of refs) {
      expect(mcp({ mcpServers: { s: { command: 'node', args: ['s.js'], env: { API_KEY: v } } } }), v).toEqual([])
    }
    expect(kinds(mcp({ mcpServers: { s: { command: 'node', args: ['s.js'], env: { API_KEY: 'sk-live-ABC123' } } } }))).toEqual(['mcp.inline-credential'])
  })
  it('a placeholder, a variable name, a pointer to a file or an OAuth metadata flag is not an inline credential', () => {
    expect(mcp({ mcpServers: {
      a: { type: 'http', url: 'https://x.example.com', headers: { Authorization: 'Bearer YOUR_API_KEY' } },
      b: { type: 'http', url: 'https://x.example.com', headers: { Authorization: 'Bearer ' } },
      c: { command: 'node', args: ['--api-key', 'API_KEY', '--static-oauth-client-metadata', '{"client_id":"abc"}'], env: { TOKEN_FILE: '/run/secrets/t', API_KEY: '<your key>' } },
    } })).toEqual([])
  })
  it('a credential taken from the environment, or an empty one, is not inline', () => {
    expect(mcp({ mcpServers: {
      s: { command: 'node', args: ['--token', '${MY_TOKEN}'], env: { GITHUB_TOKEN: '${GITHUB_TOKEN}', API_KEY: '$API_KEY', SECRET: '', NOTE: 'plain' } },
      h: { type: 'http', url: 'https://x.example.com', headers: { Authorization: 'Bearer ${TOKEN}' } },
    } })).toEqual([])
  })
  it('a server told to listen on all interfaces is a fact; localhost is not', () => {
    const f = mcp({ mcpServers: {
      a: { command: 'node', args: ['s.js', '--host', '0.0.0.0'] },
      b: { command: 'node', args: ['s.js', '--bind=0.0.0.0:8080'] },
      c: { command: 'node', args: ['s.js'], env: { HOST: '0.0.0.0' } },
      d: { command: 'node', args: ['s.js', '--host', '127.0.0.1'], env: { HOST: 'localhost' } },
    } })
    expect(kinds(f)).toEqual(['mcp.binds-all-interfaces', 'mcp.binds-all-interfaces', 'mcp.binds-all-interfaces'])
    expect(f.map((x) => x.key)).toEqual(['mcpServers.a.args.--host', 'mcpServers.b.args.--bind', 'mcpServers.c.env.HOST'])
  })
  it('.vscode/mcp.json uses `servers`, Codex uses [mcp_servers.<name>] tables', () => {
    expect(mcp({ servers: { a: { command: 'npx', args: ['mcp-x'] } } }, '.vscode/mcp.json')).toHaveLength(1)
    expect(mcp({ mcpServers: { a: { command: 'npx', args: ['mcp-x'] } } }, '.vscode/mcp.json')).toEqual([])
    const f = extractFacts('settings-toml', '.codex/config.toml', '[mcp_servers.db]\ncommand = "npx"\nargs = ["-y", "mcp-db"]\n[mcp_servers.db.env]\nDB_PASSWORD = "hunter2"\n', ON)
    expect(f.map((x) => [x.kind, x.key])).toEqual([['mcp.inline-credential', 'mcp_servers.db.env.DB_PASSWORD'], ['mcp.unpinned-package', 'mcp_servers.db']])
    expect(JSON.stringify(f)).not.toContain('hunter2')
  })
  it('a URL, git, file or tarball spec never reaches the fact value (it may hold a credential)', () => {
    const specs = [
      'pkg@https://user:SECRETTOK@host.example/x.tgz', 'pkg@git+ssh://git:SECRETTOK@host.example/r.git', 'pkg@file:../SECRETTOK/x',
      'pkg@github:me/SECRETTOK', 'pkg@/abs/SECRETTOK.tgz', 'pkg@SECRETTOK:x',
    ]
    for (const spec of specs) {
      const f = mcp({ mcpServers: { a: { command: 'npx', args: ['-y', spec] } } })
      expect(f).toHaveLength(1)
      expect(f[0].value).toBe('npx pkg@<non-version spec>')
      expect(JSON.stringify(f)).not.toContain('SECRETTOK')
    }
    // A bare URL or path as the package is not a registry package: no fact, nothing printed.
    expect(mcp({ mcpServers: { a: { command: 'npx', args: ['https://user:SECRETTOK@host.example/x.tgz'] } } })).toEqual([])
    // A git source with no commit is an unpinned launch: a fact, with the URL left out.
    const g = mcp({ mcpServers: { a: { command: 'uvx', args: ['--from', 'git+ssh://git:SECRETTOK@h/r.git', 'cmd'] } } })
    expect(g).toHaveLength(1)
    expect(JSON.stringify(g)).not.toContain('SECRETTOK')
  })
  it('uvx exact pins are no fact; a wildcard or a range stays unpinned', () => {
    const one = (args: string[]) => mcp({ mcpServers: { a: { command: 'uvx', args } } }).map((x) => x.value)
    expect(one(['pkg==1.0'])).toEqual([])
    expect(one(['--from', 'pkg==2024.1', 'cmd'])).toEqual([])
    expect(one(['pkg==1.0rc1'])).toEqual([])
    expect(one(['pkg==1.*'])).toEqual(['uvx pkg==1.*'])
    expect(one(['pkg>=1.0'])).toEqual(['uvx pkg>=1.0'])
    expect(one(['pkg~=1.0'])).toEqual(['uvx pkg~=1.0'])
    expect(one(['pkg@latest'])).toEqual(['uvx pkg@latest'])
  })
  it('JSONC MCP files (comments, trailing commas) are read; an unclosed comment gives no fact', () => {
    const t = '{\n // servers\n "servers": { /* one */ "a": { "command": "npx", "args": ["-y", "mcp-x",], }, },\n}\n'
    expect(extractFacts('mcp-json', '.vscode/mcp.json', t).map((x) => x.value)).toEqual(['npx mcp-x'])
    expect(extractFacts('mcp-json', '.vscode/mcp.json', '{ /* open "servers": {} }')).toEqual([])
    // A "//" or a ",}" inside a string is text, not a comment or a trailing comma.
    const s = JSON.stringify({ mcpServers: { a: { command: 'node', args: ['--token', 'https://x//y,}'] } } })
    expect(extractFacts('mcp-json', '.mcp.json', s, ON).map((x) => x.kind)).toEqual(['mcp.inline-credential'])
  })
  it('malformed MCP JSON gives no fact', () => {
    expect(extractFacts('mcp-json', '.mcp.json', '{"mcpServers": {')).toEqual([])
    expect(mcp({ mcpServers: [1, 2] })).toEqual([])
  })
})

describe('toml-lite', () => {
  it('reads tables, strings, booleans, numbers, arrays and inline tables', () => {
    expect(parseTomlLite('a = 1\nb = true\n[t.u]\nc = "x" # note\nd = ["p", \'q\']\ne = { k = "v" }\n')).toEqual({ a: 1, b: true, t: { u: { c: 'x', d: ['p', 'q'], e: { k: 'v' } } } })
  })
  it('refuses what it does not understand', () => {
    for (const bad of ['a = """x', 'a = 2026-01-01', '[[x]\na = 1', 'a = 1\na = 2', 'a = "x" junk', 'a']) expect(parseTomlLite(bad)).toBeNull()
  })
})

describe('the credential kind is off by default', () => {
  const body = JSON.stringify({ mcpServers: { s: { command: 'node', args: ['s.js'], env: { GITHUB_TOKEN: 'a-real-looking-value-123' } } } })
  it('a file with a literal credential gives no fact unless the switch is on', () => {
    expect(extractFacts('mcp-json', '.mcp.json', body)).toEqual([])
    expect(extractFacts('mcp-json', '.mcp.json', body, { inlineCredential: false })).toEqual([])
    expect(extractFacts('mcp-json', '.mcp.json', body, ON).map((x) => x.kind)).toEqual(['mcp.inline-credential'])
  })
})
