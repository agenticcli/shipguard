/** Agent-setup facts: placeholders are not credentials, one-string and wrapped launch lines are read, one odd TOML table never hides the rest. Made-up fixtures only. */
import { describe, expect, it } from 'vitest'
import { extractFacts, unreadParts } from '../../../src/modules/agent-inventory/facts.js'
import { createFreeAgentChecks } from '../../../src/modules/free-agent-checks/index.js'
import { parseTomlLite, parseTomlPartial } from '../../../src/modules/agent-inventory/toml-lite.js'

/** The extractor with the credential kind on (the code is kept; a scan runs with it off, see facts-wiring.test.ts). */
const ON = { inlineCredential: true }
const mcp = (obj: unknown, rel = '.mcp.json') => extractFacts('mcp-json', rel, JSON.stringify(obj), ON)
const codex = (t: string) => extractFacts('settings-toml', '.codex/config.toml', t, ON)
const unpinned = (f: Array<{ kind: string; value: string }>) => f.filter((x) => x.kind === 'mcp.unpinned-package').map((x) => x.value)

describe('placeholder credentials are not inline credentials', () => {
  it('the bare word "value" and other stand-in words', () => {
    for (const v of ['value', 'token', 'key', 'secret', 'your-key', '<key>', 'xxx', 'changeme', 'YOUR_API_KEY', 'dummy-key-12345']) {
      expect(mcp({ mcpServers: { s: { type: 'http', url: 'https://x.example.com', headers: { API_KEY: v } } } }), v).toEqual([])
    }
  })
  it('a dummy key next to a /path/to/ placeholder path is an example entry', () => {
    const e = { command: 'node', args: ['/path/to/server/build/index.js'], env: { API_KEY: 'zq4-8812734' } }
    expect(mcp({ mcpServers: { s: e } })).toEqual([])
    expect(mcp({ mcpServers: { s: { ...e, args: ['C:\\path\\to\\server\\index.js'] } } })).toEqual([])
  })
  it('a key in a real provider format is still reported next to a /path/to/ path; the dummy next to it is not', () => {
    const fake = ['sk', '_live_', 'Zq8Lm2Xv9Rt4Bn7Cw3Hd5Kp1'].join('')
    const f = mcp({ mcpServers: { s: { command: 'node', args: ['/path/to/server.js'], env: { API_KEY: fake, OTHER_KEY: 'zq4-8812734' } } } })
    expect(f.map((x) => x.key)).toEqual(['mcpServers.s.env.API_KEY'])
    expect(JSON.stringify(f)).not.toContain('Zq8Lm2')
  })
  it('a real-looking literal next to a real path is still a fact (shape only)', () => {
    const f = mcp({ mcpServers: { s: { command: 'node', args: ['/srv/app/index.js'], env: { API_KEY: 'zq4-8812734-wx91' } } } })
    expect(f.map((x) => x.kind)).toEqual(['mcp.inline-credential'])
    expect(JSON.stringify(f)).not.toContain('zq4')
  })
})

describe('launch lines', () => {
  it('a whole command in one string, with or without args', () => {
    expect(unpinned(mcp({ mcpServers: { a: { command: 'npx -y made-up-pkg@latest' } } }))).toEqual(['npx made-up-pkg@latest'])
    expect(unpinned(mcp({ mcpServers: { a: { command: 'npx -y made-up-pkg', args: ['--port', '1'] } } }))).toEqual(['npx made-up-pkg'])
    expect(unpinned(mcp({ mcpServers: { a: { command: 'npx -y made-up-pkg@1.2.3' } } }))).toEqual([])
  })
  it('a path with spaces to npx is still one command', () => {
    expect(unpinned(mcp({ mcpServers: { a: { command: 'C:\\Program Files\\nodejs\\npx', args: ['-y', 'made-up-pkg'] } } }))).toEqual(['npx made-up-pkg'])
  })
  it('cmd /c wraps npx', () => {
    expect(unpinned(mcp({ mcpServers: { a: { command: 'cmd', args: ['/c', 'npx', '-y', 'made-up-pkg@latest'] } } }))).toEqual(['npx made-up-pkg@latest'])
    expect(unpinned(mcp({ mcpServers: { a: { command: 'cmd /c npx -y made-up-pkg' } } }))).toEqual(['npx made-up-pkg'])
    expect(unpinned(mcp({ mcpServers: { a: { command: 'cmd', args: ['/c', 'npx', '-y', 'made-up-pkg@1.2.3'] } } }))).toEqual([])
    expect(mcp({ mcpServers: { a: { command: 'cmd', args: ['/c', 'echo', 'hi'] } } })).toEqual([])
  })
  it('bunx and pnpm dlx are read like npx', () => {
    expect(unpinned(mcp({ mcpServers: { a: { command: 'bunx', args: ['made-up-pkg'] } } }))).toEqual(['bunx made-up-pkg'])
    expect(unpinned(mcp({ mcpServers: { a: { command: 'bunx', args: ['--bun', 'made-up-pkg@1.2.3'] } } }))).toEqual([])
    expect(unpinned(mcp({ mcpServers: { a: { command: 'pnpm', args: ['dlx', 'made-up-pkg@latest'] } } }))).toEqual(['pnpm dlx made-up-pkg@latest'])
    expect(mcp({ mcpServers: { a: { command: 'pnpm', args: ['run', 'start'] } } })).toEqual([])
  })
  it('uvx --from with extras is read; extras do not make a pin', () => {
    expect(unpinned(mcp({ mcpServers: { a: { command: 'uvx', args: ['--from', 'made-up-pkg[cli]', 'tool'] } } }))).toEqual(['uvx made-up-pkg[cli]'])
    expect(unpinned(mcp({ mcpServers: { a: { command: 'uvx', args: ['--from', 'made-up-pkg[cli]==1.2.3', 'tool'] } } }))).toEqual([])
  })
  it('uvx --from git+URL: unpinned without a commit or tag, pinned with one; the URL never reaches the value', () => {
    const url = 'git+https://user:pw@git.example.com/org/made-up.git'
    const f = mcp({ mcpServers: { a: { command: 'uvx', args: ['--from', url, 'tool'] }, b: { command: 'uvx', args: ['--from', `${url}@main`, 'tool'] } } })
    expect(f).toHaveLength(2)
    expect(JSON.stringify(f)).not.toMatch(/pw|git\.example/)
    const sha = 'a'.repeat(40)
    expect(mcp({ mcpServers: { a: { command: 'uvx', args: ['--from', `${url}@${sha}`, 'tool'] }, b: { command: 'uvx', args: ['--from', `${url}@v1.2.3#subdirectory=x`, 'tool'] } } })).toEqual([])
  })
})

describe('TOML: multi-line strings, array tables, one bad table', () => {
  it('multi-line basic and literal strings parse', () => {
    expect(parseTomlLite('a = """\nline one\nline "two"\\\n   three"""\nb = \'\'\'\nraw \\n text\'\'\'\nc = 1\n')).toEqual({ a: 'line one\nline "two"three', b: 'raw \\n text', c: 1 })
    expect(parseTomlLite('a = """open')).toBeNull()
  })
  it('a multi-line string at the top does not drop the file: its later facts are read', () => {
    const f = codex('instructions = """\nbe careful\n"""\n[mcp_servers.s]\ncommand = "npx"\nargs = ["-y", "made-up-pkg"]\n[profiles.yolo]\napproval_policy = "never"\n')
    expect(f.map((x) => x.kind).sort()).toEqual(['codex.approval.never', 'mcp.unpinned-package'])
  })
  it('[[array tables]] parse, with sub-tables', () => {
    expect(parseTomlLite('[[hooks]]\nname = "a"\n[hooks.opts]\nx = 1\n[[hooks]]\nname = "b"\n')).toEqual({ hooks: [{ name: 'a', opts: { x: 1 } }, { name: 'b' }] })
    expect(codex('[[hooks.pre]]\ncmd = "x"\n[[hooks.pre]]\ncmd = "y"\napproval_policy = "never"\n')).toEqual([])
  })
  it('a table that cannot be read is skipped and counted, the rest is kept', () => {
    const text = '[mcp_servers.a]\ncommand = "npx"\nargs = ["made-up-a"]\n[odd]\nwhen = 2026-01-01\nmore = 1\n[mcp_servers.b]\ncommand = "npx"\nargs = ["made-up-b"]\n'
    expect(parseTomlLite(text)).toBeNull()
    const p = parseTomlPartial(text)!
    expect(p.failed).toBe(1)
    expect(unpinned(codex(text))).toEqual(['npx made-up-a', 'npx made-up-b'])
    expect(unreadParts('settings-toml', '.codex/config.toml', text)).toBe(1)
  })
  it('a file that reads fully, or is not a Codex config, has no unread parts; a too-large one does', () => {
    expect(unreadParts('settings-toml', '.codex/config.toml', 'approval_policy = "never"\n')).toBe(0)
    expect(unreadParts('mcp-json', '.mcp.json', 'not json')).toBe(0)
    expect(unreadParts('settings-toml', '.codex/config.toml', '#'.repeat(300000))).toBe(1)
  })
  it('the screen says a Codex config was partly read, and how many tables were not', async () => {
    const bad = '[mcp_servers.a]\ncommand = "npx"\nargs = ["made-up-a"]\n[odd]\nwhen = 2026-01-01\n[odd2]\nwhen = 2026-01-02\n'
    const h = createFreeAgentChecks({ built: true })
    await h.module.collect!({ root: '/r', mode: 'full', files: [{ path: '/r/.codex/config.toml', relativePath: '.codex/config.toml', content: bad }] })
    expect(h.getSetup()!.lines.join('\n')).toContain('partly read: 2 tables could not be parsed in 1 file (the rest was read)')
    const ok = createFreeAgentChecks({ built: true })
    await ok.module.collect!({ root: '/r', mode: 'full', files: [{ path: '/r/.codex/config.toml', relativePath: '.codex/config.toml', content: 'approval_policy = "never"\n' }] })
    expect(ok.getSetup()!.lines.join('\n')).not.toContain('partly read')
  })
})
