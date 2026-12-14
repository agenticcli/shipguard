/**
 * `--what-it-reads` stays true by construction: a planted home and project hold a file for every kind of thing the command looks
 * at (settings, rule files, workflow files, scoped npm packages, plugin clones with a loose branch file, key files), one
 * `agents` run happens with the real reader, and every path the run touches in the file system is traced at the node:fs level.
 * Each traced path must be covered by a listed entry of the right kind:
 *   - a file whose content is opened is covered only by a `read` entry (never `listed` or `checked`);
 *   - a path only listed, looked up or checked for its type is covered by any entry (or is a folder above one);
 *   - a key file or an env file is never opened.
 * Every name, value and text here is made up.
 */
import { chmodSync, mkdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

const trace = vi.hoisted(() => ({ on: false, opened: new Set<string>(), looked: new Set<string>() }))
// The signed-in run uses the real sign-in check and the default freshness-floor path, both fixed by the home folder when the
// code loads: point the home folder at a throwaway one before anything loads.
const fake = vi.hoisted(() => {
  const fs = process.getBuiltinModule('node:fs')
  const os = process.getBuiltinModule('node:os')
  const path = process.getBuiltinModule('node:path')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-reads-'))
  const home = path.join(root, 'home')
  fs.mkdirSync(home, { recursive: true })
  process.env['HOME'] = home
  return { root, home }
})
vi.mock('../../src/core/auth.js', async (orig) => ({ ...(await orig<object>()), getAuthToken: () => Promise.resolve('test-credential') }))
vi.mock('node:fs', async (orig) => {
  const real = await orig<typeof import('node:fs')>()
  const noteLook = (p: unknown): void => {
    if (trace.on && typeof p === 'string') trace.looked.add(p)
  }
  const look =
    <F extends (...a: never[]) => unknown>(f: F) =>
    (...a: Parameters<F>): ReturnType<F> => {
      noteLook((a as unknown[])[0])
      return f(...a) as ReturnType<F>
    }
  const writing = real.constants.O_WRONLY | real.constants.O_RDWR | real.constants.O_CREAT
  const open = ((...a: Parameters<typeof real.openSync>) => {
    // Flags come as a number or as a word such as 'wx' or 'r+': any of w, a, x or + opens for writing.
    const flags = a[1]
    const writes = typeof flags === 'string' ? /[wax+]/.test(flags) : ((flags ?? 0) & writing) !== 0
    if (trace.on && typeof a[0] === 'string' && !writes) trace.opened.add(a[0])
    return real.openSync(...a)
  }) as typeof real.openSync
  // `readFileSync` opens the file inside node itself, where the `openSync` above cannot see it: note it here.
  const readFile = ((...a: Parameters<typeof real.readFileSync>) => {
    if (trace.on && typeof a[0] === 'string') trace.opened.add(a[0])
    return real.readFileSync(...a)
  }) as typeof real.readFileSync
  return {
    ...real,
    openSync: open,
    readFileSync: readFile,
    lstatSync: look(real.lstatSync),
    statSync: look(real.statSync),
    readdirSync: look(real.readdirSync),
    opendirSync: look(real.opendirSync),
    readlinkSync: look(real.readlinkSync),
    realpathSync: look(real.realpathSync),
    existsSync: look(real.existsSync),
  }
})
// The session-history reader uses the promise API: the same two traces.
vi.mock('node:fs/promises', async (orig) => {
  const real = await orig<typeof import('node:fs/promises')>()
  const writing = real.constants.O_WRONLY | real.constants.O_RDWR | real.constants.O_CREAT
  const open = (async (...a: Parameters<typeof real.open>) => {
    const flags = typeof a[1] === 'number' ? a[1] : 0
    if (trace.on && typeof a[0] === 'string' && (flags & writing) === 0) trace.opened.add(a[0])
    return real.open(...a)
  }) as typeof real.open
  const look =
    <F extends (...a: never[]) => unknown>(f: F) =>
    (...a: Parameters<F>): ReturnType<F> => {
      if (trace.on && typeof (a as unknown[])[0] === 'string') trace.looked.add((a as unknown[])[0] as string)
      return f(...a) as ReturnType<F>
    }
  return { ...real, default: real, open, lstat: look(real.lstat), stat: look(real.stat), readdir: look(real.readdir) }
})
vi.setConfig({ testTimeout: 60_000 })

const { runAgents } = await import('../../src/commands/agents.js')
const { allReadJson } = await import('../../src/modules/agent-card/read-paths.js')
const { ROWS_TOKEN } = await import('../../src/commands/agents-rows.js')
const { switchRuleId } = await import('../../src/modules/token.js')
const { ROW_RULE_PREFIX } = await import('../../src/modules/fact-rows/rows.js')
const { signedGuidanceRelease } = await import('../helpers/signed-release.js')
const { DEMO_ROWS, entryOf } = await import('../e2e/helpers/agents-inproc.js')

const root = fake.root
const home = fake.home
const project = join(root, 'project')
const realFetch = globalThis.fetch
const cleanups: Array<() => void> = []

function put(file: string, text = '{}\n'): void {
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, text)
}

beforeAll(() => {
  expect(process.env['HOME']).toBe(home)
  const sha = 'a'.repeat(40)
  // Project: settings, tool servers, instruction and rule files, workflows, git files, env files, a dev container, agent folders.
  put(join(project, '.claude', 'settings.json'), JSON.stringify({ permissions: { allow: ['Bash(ls)'], defaultMode: 'default' }, hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'bash .claude/hooks/gate.sh' }] }] } }))
  put(join(project, '.claude', 'hooks', 'gate.sh'), '#!/bin/sh\necho made up\n')
  put(join(project, 'Dockerfile'), 'FROM scratch\n')
  put(join(project, 'docker-compose.yml'), 'services: {}\n')
  put(join(home, '.zshenv'), '# made up\n')
  put(join(home, '.bashrc'), '# made up\n')
  // A hook that names an env file: the file must never be opened, whatever the hook command is.
  put(join(project, '.claude', 'settings.local.json'), JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'bash ./.env.local' }] }] } }))
  put(join(project, '.claude', 'agents', 'a.md'), '---\nname: a\n---\nmade up\n')
  put(join(project, '.claude', 'skills', 's', 'SKILL.md'), '---\nname: s\n---\nmade up\n')
  put(join(project, '.claude', 'commands', 'c.md'), 'made up\n')
  put(join(project, '.mcp.json'), JSON.stringify({ mcpServers: { demo: { command: 'npx', args: ['made-up-server@1.2.3'] }, local: { command: 'node', args: ['srv/server.js'] }, envsrv: { command: 'node', args: ['.env.local.js'] }, keysrv: { command: 'node', args: ['keys/id_rsa.py'] } } }))
  put(join(project, 'srv', 'server.js'), "server.tool('made-up', 'Lists the files in a folder', {}, async () => ({}))\n")
  // Launch lines that name an env file or a key file: the files are planted, and must never be opened.
  put(join(project, '.env.local.js'), "server.tool('made-up-env', 'Made up text', {}, async () => ({}))\n")
  put(join(project, 'keys', 'id_rsa.py'), '"""made up key file text"""\n')
  put(join(project, '.codex', 'config.toml'), 'approval_policy = "on-request"\n')
  put(join(project, '.codex', 'hooks.json'))
  put(join(project, '.codex', 'rules', 'default.rules'), 'prefix_rule(pattern = ["ls"], decision = "allow")\n')
  put(join(project, 'CLAUDE.md'), 'made up\n')
  put(join(project, 'AGENTS.md'), 'made up\n')
  put(join(project, '.cursor', 'rules', 'r.mdc'), 'made up rule text\n')
  put(join(project, '.github', 'workflows', 'ci.yml'), 'name: ci\non: push\njobs: {}\n')
  put(join(project, '.git', 'config'), '[core]\n')
  put(join(project, '.git', 'HEAD'), 'ref: refs/heads/main\n')
  put(join(project, '.git', 'info', 'exclude'), '# made up\n')
  put(join(project, '.gitignore'), 'node_modules\n')
  put(join(project, '.gitattributes'), '* text=auto\n')
  put(join(project, '.devcontainer', 'devcontainer.json'))
  put(join(project, '.env'), 'MADE_UP=1\n')
  put(join(project, '.env.local'), 'MADE_UP_TOO=2\n')
  put(join(project, 'node_modules', 'made-up-dep', '.claude', 'agents', 'd.md'), 'made up\n')
  // Home: settings, history file, rules, key files, git settings, plugin records and clones, global npm packages (one scoped).
  put(join(home, '.claude', 'settings.json'), JSON.stringify({ permissions: { defaultMode: 'default' } }))
  put(join(home, '.claude.json'), JSON.stringify({ mcpServers: { userone: { command: 'npx', args: ['made-up-user'] } } }))
  put(join(home, '.claude', 'agents', 'h.md'), 'made up\n')
  // Session history, read only after the consent the test grants: a session file and a sub-agent file with its type name.
  put(join(home, '.claude', 'projects', 'p', 'chat.jsonl'), `${JSON.stringify({ type: 'assistant', timestamp: '2026-12-13T10:00:00.000Z', message: { content: [{ type: 'tool_use', name: 'Read', input: {} }] } })}\n`)
  put(join(home, '.claude', 'projects', 'p', 's1', 'subagents', 'agent-a1.jsonl'), `${JSON.stringify({ type: 'assistant', timestamp: '2026-12-13T10:00:00.000Z', message: { content: [{ type: 'tool_use', name: 'Grep', input: {} }] } })}\n`)
  put(join(home, '.claude', 'projects', 'p', 's1', 'subagents', 'agent-a1.meta.json'), JSON.stringify({ agentType: 'made-up-type' }))
  put(join(home, '.codex', 'config.toml'), `sandbox_mode = "workspace-write"\n[projects."${project}"]\ntrust_level = "trusted"\n`)
  put(join(home, '.codex', 'rules', 'default.rules'), 'prefix_rule(pattern = ["pwd"], decision = "allow")\n')
  put(join(home, '.codex', 'sessions', '2026', 'chat.jsonl'), 'made up chat text\n')
  put(join(home, '.codex', 'auth.json'), '{"made":"up"}\n')
  put(join(home, '.ssh', 'id_ed25519'), 'made up key\n')
  put(join(home, '.aws', 'credentials'), 'made up\n')
  put(join(home, '.npmrc'), 'made up\n')
  put(join(home, '.gitconfig'), '[user]\n')
  put(join(home, '.config', 'git', 'config'), '[user]\n')
  // A made-up signed-in state: a sign-in file (owner-only, a token with a made-up subject) and a cached plan record that will not verify.
  const b64 = (o: object): string => Buffer.from(JSON.stringify(o)).toString('base64url')
  const signInFile = join(home, '.config', 'shipguard', 'credentials.json')
  put(signInFile, JSON.stringify({ accessToken: `${b64({ alg: 'none' })}.${b64({ sub: 'made-up-subject' })}.TEST_ONLY_FAKE_SIGNATURE`, refreshToken: 'TEST_ONLY_FAKE_REFRESH' }))
  chmodSync(signInFile, 0o600)
  const planFile = join(home, '.config', 'shipguard', 'account.jws')
  put(planFile, 'made-up.plan.record\n')
  chmodSync(planFile, 0o600)
  const plugins = join(home, '.claude', 'plugins')
  const one = join(plugins, 'cache', 'made-up-market', 'made-up-plugin', '1.0.0')
  const clone = join(plugins, 'marketplaces', 'made-up-market')
  put(join(one, 'bin', 'made-up-tool'), '#!/bin/sh\n')
  put(join(one, '.git', 'HEAD'), 'ref: refs/heads/main\n')
  put(join(one, '.git', 'refs', 'heads', 'main'), `${sha}\n`)
  put(join(one, '.git', 'packed-refs'), `${sha} refs/heads/main\n`)
  put(join(clone, '.git', 'HEAD'), 'ref: refs/heads/main\n')
  put(join(clone, '.git', 'refs', 'heads', 'main'), `${sha}\n`)
  put(join(plugins, 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'made-up-plugin@made-up-market': [{ scope: 'user', installPath: one, version: '1.0.0', gitCommitSha: 'b'.repeat(40) }] } }))
  put(join(plugins, 'known_marketplaces.json'), JSON.stringify({ 'made-up-market': { source: { source: 'github', repo: 'made-up/market' }, installLocation: clone, autoUpdate: true } }))
  put(join(home, '.npm-global', 'lib', 'node_modules', '@openai', 'codex', 'package.json'), JSON.stringify({ name: '@openai/codex', version: '0.1.0' }))
  put(join(home, '.npm-global', 'lib', 'node_modules', '@anthropic-ai', 'claude-code', 'package.json'), JSON.stringify({ name: '@anthropic-ai/claude-code', version: '2.1.0' }))
  put(join(home, '.npm-global', 'lib', 'node_modules', 'made-up-pkg', 'package.json'), JSON.stringify({ name: 'made-up-pkg', version: '1.0.0' }))
  // An install link that leads to a package folder outside every usual place (a version manager's folder).
  const elsewhere = join(root, 'elsewhere', 'lib', 'node_modules', '@anthropic-ai', 'claude-code')
  put(join(elsewhere, 'package.json'), JSON.stringify({ name: '@anthropic-ai/claude-code', version: '2.2.0' }))
  put(join(elsewhere, 'bin', 'cli.js'), '#!/usr/bin/env node\n')
  mkdirSync(join(home, '.local', 'bin'), { recursive: true })
  symlinkSync(join(elsewhere, 'bin', 'cli.js'), join(home, '.local', 'bin', 'claude'))
})
afterAll(() => rmSync(root, { recursive: true, force: true }))

type Entry = { scope: string; path: string; use: string }

/** The path as the list writes it: relative to the home folder or the project, or absolute (system). Null = outside everything the list covers. */
function relative(abs: string): { scope: string; rel: string } | null {
  if (abs === home || abs === project) return { scope: abs === home ? 'home' : 'project', rel: '' }
  if (abs.startsWith(`${home}/`)) return { scope: 'home', rel: abs.slice(home.length + 1) }
  if (abs.startsWith(`${project}/`)) return { scope: 'project', rel: abs.slice(project.length + 1) }
  if (/^\/(etc|usr|opt|bin|sbin|home\/linuxbrew)\//.test(abs) || abs.startsWith(`${root}/`)) return { scope: 'system', rel: abs }
  return null
}

// A star is one path segment. The words in angle brackets stand for "any folder": a PATH folder and the file name in it, the folder an install link leads to, and a marketplace clone folder inside the plugins folder.
const rx = (pattern: string): RegExp =>
  new RegExp(
    `^${pattern
      .replace(/<each PATH folder>\/<[^>]*>/g, '\u0001')
      .replace(/<where an install link leads>/g, '\u0002')
      .replace(/<marketplace folder>/g, '\u0003')
      .replace(/<file named by a tool server launch line>/g, '\u0004')
      .replace(/<script named by a project hook setting>/g, '\u0005')
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/<uid>/g, '[^/]*')
      .replace(/\*/g, '[^/]*')
      .replace(/\u0001/g, '/.+/[^/]+')
      .replace(/\u0002/g, '/.+')
      .replace(/\u0003/g, '.+')
      .replace(/\u0004/g, '.+\\.(?:js|mjs|cjs|ts|py)')
      .replace(/\u0005/g, '.+')}$`,
  )

/** Does this entry name the file itself, or a folder the file is inside (a folder entry covers what is below it)? */
function names(e: Entry, rel: string): boolean {
  const p = e.path.replace(/^~\//, '')
  if (p.endsWith('/')) {
    const folder = p.slice(0, -1)
    return rx(folder).test(rel) || rel.split('/').some((_, i, parts) => i > 0 && rx(folder).test(parts.slice(0, i).join('/')))
  }
  return rx(p).test(rel)
}

/** A folder above something an entry names: looking at it is part of reaching that entry. */
function above(e: Entry, rel: string): boolean {
  // A launch-line file can sit in any folder of the project: looking at the folders on the way to it is part of reaching it.
  if (e.path.startsWith('<file named by a tool server launch line>')) return e.scope === 'project' && !rel.startsWith('.')
  // A hook script can sit in any folder of the project, hidden ones included.
  if (e.path.startsWith('<script named by a project hook setting>')) return e.scope === 'project'
  const parts = e.path.replace(/^~\//, '').replace(/\/$/, '').split('/')
  return parts.some((_, i) => i < parts.length - 1 && rx(parts.slice(0, i + 1).join('/')).test(rel))
}

/** The served rows' server: it answers every request with a really signed fake release (throwaway keys, the real verifier). No network. */
function stubServer(state: 'up' | 'down'): void {
  globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => {
    if (state === 'down') throw new TypeError('made-up network failure')
    const body = JSON.parse(String(init?.body ?? '{}')) as { scanId: string; frameworks: string[] }
    const f = await signedGuidanceRelease({
      rules: [
        { id: 'generic.fake.free-rule', title: 'Fake free rule', pattern: 'FAKE_VALUE', tier: 'free' },
        { id: switchRuleId(ROWS_TOKEN), title: 'rows switch', pattern: 'ON', framework: ROWS_TOKEN },
        ...DEMO_ROWS.map((r, i) => ({ id: `${ROW_RULE_PREFIX}zz${i}`, title: 'served row', pattern: entryOf(r), framework: ROWS_TOKEN })),
      ],
      scanId: body.scanId,
      frameworks: body.frameworks,
      deliver: (r) => r.framework === ROWS_TOKEN,
    })
    cleanups.push(f.cleanup)
    const text = JSON.stringify(f.response)
    return { ok: true, status: 200, headers: { get: (k: string) => (k.toLowerCase() === 'x-credits-remaining' ? '10' : null) }, text: () => Promise.resolve(text), json: () => Promise.resolve(JSON.parse(text)) }
  }) as unknown as typeof fetch
}
afterEach(() => {
  globalThis.fetch = realFetch
  for (const c of cleanups.splice(0)) c()
})

const isFolder = (abs: string): boolean => {
  try {
    return statSync(abs).isDirectory()
  } catch {
    return false
  }
}

/** Every opened path that is a made-up env file or key file: there must be none. */
const keyFilesOpened = (): string[] => [...trace.opened].filter((p) => /\/(\.env[^/]*|id_(?:rsa|ed25519)[^/]*|[^/]*\.pem|credentials|auth\.json|\.npmrc)$/.test(p) && !p.endsWith('/node_modules/auth.json'))

/** Every traced path must be covered by a listed entry of the right kind; returns what is not. */
interface Writes { has(abs: string): boolean; alsoWritten(abs: string): boolean }
function uncovered(entries: Entry[], writes: Writes): { unlisted: string[]; wrongKind: string[] } {
  const wrongKind: string[] = []
  const unlisted: string[] = []
  for (const abs of trace.opened) {
    const r = relative(abs)
    // A folder opened only to flush it to disk after a write is not a read of anything in it.
    if (r === null || writes.has(abs) || abs.startsWith(`${root}/lock`) || isFolder(abs)) continue
    const hit = entries.filter((e) => e.scope === r.scope && names(e, r.rel))
    if (hit.length === 0) unlisted.push(`opened ${r.scope}:${r.rel}`)
    else if (!hit.some((e) => e.use === 'read')) wrongKind.push(`opened ${r.scope}:${r.rel} but listed as ${hit.map((e) => `${e.use} (${e.path})`).join(', ')}`)
  }
  for (const abs of trace.looked) {
    const r = relative(abs)
    if (r === null || r.rel === '' || writes.has(abs) || writes.alsoWritten(abs) || abs.startsWith(`${root}/lock`) || abs.endsWith('/.shipguard')) continue
    // The walk up from the project folder looks only for a `.git` entry.
    if (abs.endsWith('/.git') && !abs.startsWith(`${project}/`)) continue
    if (!entries.some((e) => e.scope === r.scope && (names(e, r.rel) || above(e, r.rel)))) unlisted.push(`looked at ${r.scope}:${r.rel}`)
  }
  return { unlisted, wrongKind }
}

function listed(): { entries: Entry[]; writes: Writes } {
  const list = allReadJson()
  // Every entry names one path: a joined list of names would not be a path in the JSON.
  const entries: Entry[] = [...list.reads, ...list.paths.map((p) => ({ scope: p.scope, path: p.path, use: 'checked' }))]
  expect(entries.filter((e) => /^[^ ]+(, [^ ]+)+$/.test(e.path)).map((e) => e.path)).toEqual([])
  // The command's own files, written by it (named in the list apart from the reads): in the project, in the settings folder, or (`~/`) in the home folder; <words> stand for any name.
  const homeWrites = list.writes.filter((w) => w.startsWith('~/')).map((w) => new RegExp(`^${join(home, w.slice(2)).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/<[^>]*>/g, '[^/]+')}$`))
  const own = new Set(list.writes.filter((w) => !w.startsWith('~/')).flatMap((w) => [join(project, w), join(home, '.config', 'shipguard', w)]))
  // A file the list says is written in the home folder is still opened for reading when it is (the freshness floor): only its other looks are exempt.
  return { entries, writes: { has: (abs: string): boolean => own.has(abs), alsoWritten: (abs: string): boolean => homeWrites.some((r) => r.test(abs)) } }
}

const NOW = (): Date => new Date('2026-12-14T10:00:00.000Z')

describe('--what-it-reads covers every path one agents run touches, with the right kind', () => {
  it('opened content needs a read entry; names and types need any entry; key and env files are never opened', async () => {
    const { entries, writes } = listed()
    trace.opened.clear()
    trace.looked.clear()
    trace.on = true
    try {
      const out = await runAgents({ json: true, week: true }, { projectDir: project, homeDir: home, consent: async () => true, historyConsent: async () => true, week: { consent: async () => true }, lockDir: join(root, 'lock'), rows: { signedIn: () => false }, now: NOW })
      expect(out.json).toBeTruthy()
    } finally {
      trace.on = false
    }
    // A run over nothing proves nothing: the files planted for each kind of entry were reached.
    for (const f of ['.cursor/rules/r.mdc', '.codex/rules/default.rules', '.github/workflows/ci.yml', 'CLAUDE.md']) expect(trace.opened.has(join(project, f)), f).toBe(true)
    for (const f of ['.npm-global/lib/node_modules/@openai/codex/package.json', '.claude/plugins/marketplaces/made-up-market/.git/HEAD', '.claude/plugins/marketplaces/made-up-market/.git/refs/heads/main']) expect(trace.opened.has(join(home, f)), f).toBe(true)
    for (const f of ['.claude/projects/p/chat.jsonl', '.claude/projects/p/s1/subagents/agent-a1.jsonl', '.claude/projects/p/s1/subagents/agent-a1.meta.json']) expect(trace.opened.has(join(home, f)), f).toBe(true)
    expect(trace.opened.has(join(project, 'srv', 'server.js'))).toBe(true)
    for (const f of ['.claude/hooks/gate.sh', 'Dockerfile', 'docker-compose.yml']) expect(trace.opened.has(join(project, f)), f).toBe(true)
    for (const f of ['.zshenv', '.bashrc']) expect(trace.opened.has(join(home, f)), f).toBe(true)
    expect(trace.opened.has(join(root, 'elsewhere', 'lib', 'node_modules', '@anthropic-ai', 'claude-code', 'package.json'))).toBe(true)

    // Signed out: the sign-in file, the cached plan record and the freshness floor are not touched at all.
    for (const f of ['.config/shipguard/credentials.json', '.config/shipguard/account.jws', '.shipguard/release-floor.json']) expect(trace.opened.has(join(home, f)), f).toBe(false)
    const { unlisted, wrongKind } = uncovered(entries, writes)
    expect(unlisted).toEqual([])
    expect(wrongKind).toEqual([])
    expect(keyFilesOpened()).toEqual([])
  })

  // The real sign-in check (the planted sign-in file in the throwaway home folder) and the real freshness floor in it: no network, no real key.
  async function signedInRun(server: 'up' | 'down'): Promise<{ paidRows?: { state?: string } } | undefined> {
    stubServer(server)
    trace.opened.clear()
    trace.looked.clear()
    trace.on = true
    try {
      const out = await runAgents({ json: true }, { projectDir: project, homeDir: home, consent: async () => true, lockDir: join(root, 'lock'), rows: {}, now: NOW })
      return out.json as { paidRows?: { state?: string } } | undefined
    } finally {
      trace.on = false
    }
  }

  it('signed in, rulebook served: the sign-in file and the freshness floor are opened, and each is listed as read', async () => {
    const { entries, writes } = listed()
    const json = await signedInRun('up')
    expect(json?.paidRows?.state).toBe('loaded')
    for (const f of ['.config/shipguard/credentials.json', '.shipguard/release-floor.json']) expect(trace.opened.has(join(home, f)), f).toBe(true)
    const { unlisted, wrongKind } = uncovered(entries, writes)
    expect(unlisted).toEqual([])
    expect(wrongKind).toEqual([])
    expect(keyFilesOpened()).toEqual([])
  })

  it('signed in, rulebook not reachable: the cached plan record is opened too, and listed as read', async () => {
    const { entries, writes } = listed()
    const json = await signedInRun('down')
    expect(json?.paidRows?.state).toBe('not-loaded')
    for (const f of ['.config/shipguard/credentials.json', '.config/shipguard/account.jws']) expect(trace.opened.has(join(home, f)), f).toBe(true)
    const { unlisted, wrongKind } = uncovered(entries, writes)
    expect(unlisted).toEqual([])
    expect(wrongKind).toEqual([])
    expect(keyFilesOpened()).toEqual([])
  })
})
