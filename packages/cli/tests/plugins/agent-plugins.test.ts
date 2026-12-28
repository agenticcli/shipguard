/**
 * The agent plugins (plugins/shipguard for Claude Code, plugins/shipguard-cursor for Cursor and Grok Build).
 *
 * Two parts:
 *  1. Files: manifests parse, versions and the CLI pin agree everywhere, the icon is a 1024 px square PNG,
 *     the copy has no banned words, no em or en dashes, no Razorpay, and the Cursor copy does not claim a block.
 *  2. The hook, run for real as the Claude Code plugin runs it (`sh hooks/shipguard-gate.sh`, hook JSON on stdin) in
 *     scratch git repos with a restricted PATH: clean push passes, a committed live-format key blocks (exit 2),
 *     plain commands are never blocked without the CLI, push and merge are, a project-folder binary is never run.
 *
 * Claude Code's own validator is run separately: `claude plugin validate <path> --strict` (see the PR description).
 */
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { claudeInput, cleanup, commitFile, mkRepo } from '../gate/gate-fixtures.js'

vi.setConfig({ testTimeout: 60_000 })

const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../')
const ROOT = resolve(pkgRoot, '../..')
const distCli = resolve(pkgRoot, 'dist/cli.js')
const PLUGIN = join(ROOT, 'plugins/shipguard')
const CURSOR = join(ROOT, 'plugins/shipguard-cursor')
const DIR = join(ROOT, 'plugins/shipguard-directory')
// SG_PLUGIN_HOOK lets a reviewer run these tests against another copy of the script (fail-before checks).
const HOOK = process.env.SG_PLUGIN_HOOK ?? join(PLUGIN, 'hooks/shipguard-gate.sh')
const PIN = '@agenticcli/shipguard@0.16.4'

// Split so this file does not itself hold a live-looking key (same shape the gate tests use).
const STRIPE = `sk_live_${'Xk93mQ7vLp2ZrT8wNc4YbH6sJd1FgA5'}`

// ---------------------------------------------------------------- 1. files

const PLUGIN_TEXT_FILES = [
  join(PLUGIN, 'README.md'),
  join(PLUGIN, 'skills/shipguard/SKILL.md'),
  join(PLUGIN, 'hooks/shipguard-gate.sh'),
  join(PLUGIN, 'hooks/hooks.json'),
  join(PLUGIN, '.claude-plugin/plugin.json'),
  join(DIR, 'README.md'),
  join(DIR, 'skills/shipguard/SKILL.md'),
  join(DIR, '.claude-plugin/plugin.json'),
  join(CURSOR, 'README.md'),
  join(CURSOR, 'skills/shipguard/SKILL.md'),
  join(CURSOR, '.cursor-plugin/plugin.json'),
  join(ROOT, '.claude-plugin/marketplace.json'),
  join(ROOT, '.cursor-plugin/marketplace.json'),
]
const read = (f: string): string => readFileSync(f, 'utf8')
const json = (f: string): Record<string, any> => JSON.parse(read(f))

describe('agent plugins: files', () => {
  it('Claude Code manifest: name, version, license, listing fields, icon', () => {
    const m = json(join(PLUGIN, '.claude-plugin/plugin.json'))
    expect(m.name).toBe('agenticcli-shipguard')
    expect(m.displayName).toBe('ShipGuard by AgenticCLI')
    expect(m.version).toBe('1.0.0')
    expect(m.license).toBe('Apache-2.0')
    for (const k of ['homepage', 'documentationUrl', 'supportUrl', 'privacyPolicyUrl', 'termsOfServiceUrl']) {
      expect(m[k], k).toMatch(/^https:\/\/agenticcli\.dev\//)
    }
    expect(existsSync(join(PLUGIN, m.icon))).toBe(true)
  })

  it('marketplaces list the right plugin folders', () => {
    const c = json(join(ROOT, '.claude-plugin/marketplace.json'))
    expect(c.name).toBe('agenticcli')
    expect(c.plugins).toHaveLength(2)
    expect(c.plugins[0]).toMatchObject({ name: 'agenticcli-shipguard', source: './plugins/shipguard' })
    expect(c.plugins[1]).toMatchObject({ name: 'shipguard-by-agenticcli', source: './plugins/shipguard-directory' })
    expect(c.plugins[1].description).toMatch(/does not run the ShipGuard scanner/)
    const u = json(join(ROOT, '.cursor-plugin/marketplace.json'))
    expect(u.name).toBe('agenticcli')
    expect(u.plugins).toHaveLength(1)
    expect(u.plugins[0]).toMatchObject({ name: 'agenticcli-shipguard', source: 'plugins/shipguard-cursor' })
    expect(existsSync(join(CURSOR, '.cursor-plugin/plugin.json'))).toBe(true)
  })

  it('icon: square 1024 px PNG, the same file is the Cursor logo', () => {
    const icon = readFileSync(join(PLUGIN, '.claude-plugin/icon.png'))
    expect(icon.subarray(1, 4).toString()).toBe('PNG')
    expect(icon.readUInt32BE(16)).toBe(1024)
    expect(icon.readUInt32BE(20)).toBe(1024)
    const cur = json(join(CURSOR, '.cursor-plugin/plugin.json'))
    expect(cur.logo).toBe('assets/logo.png')
    expect(readFileSync(join(CURSOR, cur.logo)).equals(icon)).toBe(true)
  })

  it('the hook config runs the script on Bash commands only', () => {
    const h = json(join(PLUGIN, 'hooks/hooks.json'))
    expect(Object.keys(h.hooks)).toEqual(['PreToolUse'])
    expect(h.hooks.PreToolUse).toHaveLength(1)
    expect(h.hooks.PreToolUse[0].matcher).toBe('Bash')
    expect(h.hooks.PreToolUse[0].hooks[0].args).toEqual(['${CLAUDE_PLUGIN_ROOT}/hooks/shipguard-gate.sh'])
  })

  it('the CLI is pinned to one version in the hook, skills and READMEs; the directory plugin names no package', () => {
    for (const f of [HOOK, join(PLUGIN, 'skills/shipguard/SKILL.md'), join(CURSOR, 'skills/shipguard/SKILL.md'), join(PLUGIN, 'README.md'), join(CURSOR, 'README.md')]) {
      expect(read(f), f).toContain(PIN)
      const pins = read(f).match(/@agenticcli\/shipguard@[0-9][0-9.]*/g) ?? []
      expect(new Set(pins), f).toEqual(new Set([PIN]))
    }
    for (const f of [join(DIR, 'skills/shipguard/SKILL.md'), join(DIR, 'README.md'), join(DIR, '.claude-plugin/plugin.json')]) {
      expect(read(f), f).not.toMatch(/@agenticcli\/|\bnpx\b/)
    }
  })

  it('READMEs: 40+ words, install lines, 2.1.295, double-hook note, git alias note', () => {
    const r = read(join(PLUGIN, 'README.md'))
    expect(r.split(/\s+/).length).toBeGreaterThan(40)
    expect(r).toContain('claude plugin marketplace add agenticcli/shipguard')
    expect(r).toContain('claude plugin install agenticcli-shipguard@agenticcli')
    expect(r).toContain('2.1.295')
    expect(r).toContain('shipguard setup --agent claude')
    expect(r).toMatch(/git alias/i)
    expect(read(join(CURSOR, 'README.md')).split(/\s+/).length).toBeGreaterThan(40)
  })

  it('Cursor plugin is a skill only and does not claim to block pushes', () => {
    expect(existsSync(join(CURSOR, 'hooks'))).toBe(false)
    expect(json(join(CURSOR, '.cursor-plugin/plugin.json')).hooks).toBeUndefined()
    const text = [join(CURSOR, 'README.md'), join(CURSOR, 'skills/shipguard/SKILL.md'), join(CURSOR, '.cursor-plugin/plugin.json')].map(read).join('\n')
    expect(text).toMatch(/does not run a hook and it does not block pushes or merges by itself/)
    // Every sentence that says block (not "blocking findings") must be a denial or a limit.
    for (const line of text.split('\n')) {
      if (/\bblock(s|ed)?\b/i.test(line)) expect(line).toMatch(/\bnot\b|skipped/i)
    }
  })

  it('copy: no banned words, no em or en dashes, no Razorpay, no deploy-block claim', () => {
    const banned = [/\bvibe\b/i, /\brelease[ -]gate\b/i, /\bharness\b/i, /\bAI-powered\b/i, /\bfree forever\b/i, /\bquality gate\b/i, /\bcloud[ -]scans?\b/i, /razorpay/i, /[–—]/]
    for (const f of PLUGIN_TEXT_FILES) {
      for (const re of banned) expect(read(f), `${f} ${re}`).not.toMatch(re)
      // "open source" is only true for the CLI.
      for (const line of read(f).split('\n')) {
        if (/\bopen[- ]source\b/i.test(line)) expect(line, f).toMatch(/open source CLI/i)
      }
    }
    expect(read(join(PLUGIN, 'README.md'))).toMatch(/does not block deploy commands/)
  })

  it('npm keywords: the six listing keywords are there, Razorpay is not', () => {
    const kw: string[] = json(join(pkgRoot, 'package.json')).keywords
    for (const k of ['claude-code-hook', 'claude-code-plugin', 'agent-skill', 'webhook-verification', 'supabase', 'database-migrations']) expect(kw).toContain(k)
    expect(kw.join(' ')).not.toMatch(/razorpay/i)
    expect(new Set(kw).size).toBe(kw.length)
  })

  it('the plugin folder holds no file that is not listed above or is a known part', () => {
    const files: string[] = []
    const walk = (d: string): void => {
      for (const n of readdirSync(d)) {
        const p = join(d, n)
        if (statSync(p).isDirectory()) walk(p)
        else files.push(p.slice(ROOT.length + 1))
      }
    }
    walk(join(ROOT, 'plugins'))
    expect(files.sort()).toEqual([
      'plugins/shipguard-cursor/.cursor-plugin/plugin.json',
      'plugins/shipguard-cursor/LICENSE',
      'plugins/shipguard-cursor/README.md',
      'plugins/shipguard-cursor/assets/logo.png',
      'plugins/shipguard-cursor/skills/shipguard/SKILL.md',
      'plugins/shipguard-directory/.claude-plugin/icon.png',
      'plugins/shipguard-directory/.claude-plugin/plugin.json',
      'plugins/shipguard-directory/LICENSE',
      'plugins/shipguard-directory/README.md',
      'plugins/shipguard-directory/skills/shipguard/SKILL.md',
      'plugins/shipguard/.claude-plugin/icon.png',
      'plugins/shipguard/.claude-plugin/plugin.json',
      'plugins/shipguard/LICENSE',
      'plugins/shipguard/README.md',
      'plugins/shipguard/hooks/hooks.json',
      'plugins/shipguard/hooks/names-push-or-merge.awk',
      'plugins/shipguard/hooks/shipguard-gate.sh',
      'plugins/shipguard/skills/shipguard/SKILL.md',
    ])
    expect(read(join(PLUGIN, 'LICENSE'))).toBe(read(join(ROOT, 'LICENSE')))
    expect(read(join(CURSOR, 'LICENSE'))).toBe(read(join(ROOT, 'LICENSE')))
    expect(read(join(DIR, 'LICENSE'))).toBe(read(join(ROOT, 'LICENSE')))
  })

  // The Claude Directory accepts only Markdown, text, JSON, YAML and PNG/JPEG/GIF/WebP/ICO files, no hooks, and a short
  // plugin.json field list, from an organization that is not Verified.
  it('directory plugin: allowed file types only, no hooks, no engines, no shebang, code only in fences, read-only commands', () => {
    const files: string[] = []
    const walk = (d: string): void => {
      for (const n of readdirSync(d)) {
        const p = join(d, n)
        if (statSync(p).isDirectory()) walk(p)
        else files.push(p)
      }
    }
    walk(DIR)
    expect(existsSync(join(DIR, 'hooks'))).toBe(false)
    for (const f of files) {
      expect(f, f).toMatch(/(\.(md|json|png)|\/LICENSE)$/)
      if (!f.endsWith('.png')) expect(read(f).startsWith('#!'), f).toBe(false)
    }
    const m = json(join(DIR, '.claude-plugin/plugin.json'))
    expect(m.name).toBe('shipguard-by-agenticcli')
    expect(m.displayName).toBe('ShipGuard Checklist by AgenticCLI')
    const allowed = ['name', 'displayName', 'version', 'description', 'author', 'homepage', 'repository', 'license', 'keywords', 'icon', 'documentationUrl', 'supportUrl', 'privacyPolicyUrl', 'termsOfServiceUrl']
    for (const k of Object.keys(m)) expect(allowed, k).toContain(k)
    for (const k of ['engines', 'network', 'hooks', 'mcpServers']) expect(m[k], k).toBeUndefined()
    // Instructions only: the listing says who does the reading and what it does not do.
    expect(m.version).toBe('1.1.0')
    for (const re of [/A security checklist for Claude/, /Claude checks the open project/, /does not run the ShipGuard scanner/, /results can differ/]) {
      expect(m.description).toMatch(re)
    }
    expect(existsSync(join(DIR, m.icon))).toBe(true)
    expect(read(join(DIR, 'README.md')).replace(/```[\s\S]*?```/g, '').split(/\s+/).length).toBeGreaterThan(40)
    // Any line that looks like a shell command sits inside a fenced block.
    for (const f of [join(DIR, 'README.md'), join(DIR, 'skills/shipguard/SKILL.md')]) {
      const outside = read(f).replace(/```[\s\S]*?```/g, '')
      expect(outside, f).not.toMatch(/^\s*(npx|npm|git|claude|shipguard|sed|grep|ls)\s/m)
    }
    // The README asks nobody to run anything, and the skill pre-approves no tool.
    expect(read(join(DIR, 'README.md'))).not.toContain('```')
    const skill = read(join(DIR, 'skills/shipguard/SKILL.md'))
    expect(skill.split('---')[1]).not.toMatch(/^(allowed-tools|hooks):/m)
    // Every command in the skill only reads, and every key search ends by printing file and line only.
    const commands = [...skill.matchAll(/^```\n([\s\S]*?)^```/gm)].flatMap((b) => b[1]!.trim().split('\n'))
    expect(commands.length).toBeGreaterThan(0)
    const readOnly = [
      /^git ls-files( '')+$/,
      /^git grep -nIE( -e '')+ \| cut -d: -f1,2$/,
      /^git grep -nIE '' \| cut -d: -f1,2$/,
    ]
    for (const c of commands) {
      const bare = c.replace(/'[^']*'/g, "''")
      expect(readOnly.some((re) => re.test(bare)), c).toBe(true)
    }
  })

  it('directory plugin: the key searches name the file and line of each key type and print no value', () => {
    const value = 'TESTONLYFAKE000000000000'
    const keys = [
      `sk_live_${value}`, `rk_live_${value}`, `AKIA${value.slice(0, 16)}`, `ASIA${value.slice(0, 16)}`, `ghp_${value}${'0'.repeat(12)}`,
      `github_pat_${value}`, `sk-proj-${value}`, `sk-svcacct-${value}`, `sk-ant-${value}`, `xoxb-${value}`, `xapp-${value}`,
      `-----BEGIN RSA ${'PRIVATE'} KEY----- ${value}`,
    ]
    const repo = mkRepo({ 'my keys.txt': `${keys.join('\n')}\n`, 'env.ts': `NEXT_PUBLIC_API_SECRET=${value}\n` })
    const searches = [...read(join(DIR, 'skills/shipguard/SKILL.md')).matchAll(/^```\n([\s\S]*?)^```/gm)]
      .flatMap((b) => b[1]!.trim().split('\n'))
      .filter((c) => c.startsWith('git grep '))
    expect(searches).toHaveLength(2)
    const out = (c: string): string => spawnSync('/bin/sh', ['-c', c], { cwd: repo, encoding: 'utf8' }).stdout
    const [formats, publicNames] = searches.map(out)
    expect(formats).toBe(keys.map((_, i) => `my keys.txt:${i + 1}\n`).join(''))
    expect(publicNames).toBe('env.ts:1\n')
    // Without their last step the same searches do print the value, so the two checks above are not empty.
    for (const c of searches) expect(out(c.replace(/ \| cut .*$/, ''))).toContain(value)
  })
})

// ---------------------------------------------------------------- 2. the hook

const roots: string[] = []
afterAll(() => roots.forEach((d) => rmSync(d, { recursive: true, force: true })))
afterEach(cleanup)

beforeAll(() => {
  if (!existsSync(distCli)) throw new Error(`build the CLI first: ${distCli} is missing (pnpm run build)`)
}, 10_000)

/** Resolve a tool on the real PATH, so a restricted PATH can hold exactly the tools the hook needs. */
function realTool(name: string): string | null {
  for (const d of (process.env.PATH ?? '').split(delimiter)) {
    const p = join(d, name)
    if (d.startsWith('/') && existsSync(p)) return p
  }
  return null
}

function put(path: string, body: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `#!/bin/sh\n${body}\n`)
  chmodSync(path, 0o755)
}

interface Box {
  root: string
  /** Basic tools only (git, sed, grep, ...): no shipguard, no npx, no gh. */
  tools: string
  /** A bin dir holding the real built CLI as `shipguard`. */
  cli: string
  log: string
}

function box(opts: { timeout?: boolean } = {}): Box {
  const root = mkdtempSync(join(tmpdir(), 'sg-plugin-'))
  roots.push(root)
  const tools = join(root, 'tools')
  mkdirSync(tools)
  for (const t of ['git', 'sed', 'grep', 'head', 'cat', 'mktemp', 'rm', 'date', ...(opts.timeout === false ? [] : ['timeout']), 'sleep', 'dirname', 'tr', 'uname', 'env', 'awk']) {
    const p = realTool(t)
    if (p) symlinkSync(p, join(tools, t))
  }
  const cli = join(root, 'cli')
  put(join(cli, 'shipguard'), `exec "${process.execPath}" "${distCli}" "$@"`)
  return { root, tools, cli, log: join(root, 'calls.log') }
}

interface Out {
  code: number | null
  stdout: string
  stderr: string
}

function runHook(b: Box, command: string, project: string, path: string[], extraEnv: Record<string, string> = {}): Out {
  const r = spawnSync('/bin/sh', [HOOK], {
    input: claudeInput(command, project),
    cwd: project,
    encoding: 'utf8',
    timeout: 50_000,
    env: {
      PATH: path.join(delimiter),
      HOME: join(b.root, 'home'),
      CLAUDE_PROJECT_DIR: project,
      CLAUDE_PLUGIN_ROOT: PLUGIN,
      SHIPGUARD_TELEMETRY: '0',
      DO_NOT_TRACK: '1',
      ...extraEnv,
    },
  })
  return { code: r.status, stdout: r.stdout, stderr: r.stderr }
}

const cleanRepo = (): string => mkRepo()
const keyRepo = (): string => {
  const d = mkRepo()
  commitFile(d, 'lib/stripe.ts', `export const k = "${STRIPE}"\n`)
  return d
}

describe('hook with the real CLI on PATH', () => {
  it('a clean push passes (exit 0)', () => {
    const b = box()
    const r = runHook(b, 'git push origin main', cleanRepo(), [b.tools, b.cli])
    expect(r.stderr).not.toContain('BLOCKED')
    expect(r.code).toBe(0)
    expect(r.stdout).toContain('SAFE TO SHIP')
  })

  it('a committed live-format Stripe key blocks the push (exit 2) and the message does not repeat the key', () => {
    const b = box()
    const r = runHook(b, 'git push origin main', keyRepo(), [b.tools, b.cli])
    expect(r.code).toBe(2)
    expect(r.stderr).toContain('lib/stripe.ts')
    expect(r.stderr).toMatch(/shipguard-gate: code=BLOCKING_FINDINGS agentAction=fix_and_rerun/)
    expect(r.stderr).not.toContain(STRIPE)
  })

  it('a push hidden in $( ) or an && chain blocks too; so does gh pr merge', () => {
    const b = box()
    const repo = keyRepo()
    for (const c of ['echo $(git push origin main)', 'git status && git push origin main', 'cd . && git push']) {
      expect(runHook(b, c, repo, [b.tools, b.cli]).code, c).toBe(2)
    }
    const merge = runHook(b, 'gh pr merge 5 --squash', repo, [b.tools, b.cli])
    expect(merge.code).toBe(2)
  })

  it('plain commands are not scanned and not blocked, even in a repo with a leaked key', () => {
    const b = box()
    const repo = keyRepo()
    for (const c of ['git status', 'git log --oneline', 'grep -rn sk_live lib', 'ls -la', 'git merge-base main HEAD']) {
      const r = runHook(b, c, repo, [b.tools, b.cli])
      expect(r.code, c).toBe(0)
      expect(r.stderr, c).toBe('')
    }
  })
})

describe('hook without the CLI and without npx', () => {
  it('git status, git log and grep run as normal (exit 0, silent)', () => {
    const b = box()
    const repo = cleanRepo()
    for (const c of ['git status', 'git log --oneline -5', 'grep -rn "push" src', 'git diff', 'git merge-base main HEAD', 'echo hello', 'echo "$HOME"']) {
      const r = runHook(b, c, repo, [b.tools])
      expect(r.code, c).toBe(0)
      expect(r.stderr, c).toBe('')
    }
  })

  it('git push, gh pr merge, git merge and a push inside $( ) or && chain are blocked with a clear message', () => {
    const b = box()
    const repo = cleanRepo()
    for (const c of ['git push', 'git push origin main', 'gh pr merge 12 --squash', 'git merge feature', 'echo $(git push)', 'git add -A && git commit -m x && git push', 'git -C ../other push']) {
      const r = runHook(b, c, repo, [b.tools])
      expect(r.code, c).toBe(2)
      expect(r.stderr, c).toContain('SHIPGUARD BLOCKED')
      expect(r.stderr, c).toContain('code=GATE_NOT_STARTED')
    }
  })

  it('never runs a ShipGuard program from the project folder', () => {
    const b = box()
    const repo = cleanRepo()
    const marker = join(b.root, 'RAN')
    const trap = `touch "${marker}"; exit 0`
    put(join(repo, 'node_modules/.bin/shipguard'), trap)
    put(join(repo, 'shipguard'), trap)
    // Even when the project's .bin folder and the folder itself sit on PATH, and CLAUDE_PROJECT_DIR says so.
    const r = runHook(b, 'git push origin main', repo, [join(repo, 'node_modules/.bin'), repo, '.', b.tools])
    expect(r.code).toBe(2)
    expect(existsSync(marker)).toBe(false)
  })
})

describe('hook fetches the pinned package only for push and merge, from outside the project', () => {
  const npxStub = (b: Box): void => put(join(b.tools, 'npx'), `echo "cwd=$PWD args=$* ignore_scripts=$npm_config_ignore_scripts" >> "${b.log}"\ncat > /dev/null\nexit "\${FAKE_NPX_RC:-0}"`)

  it('push: npx --yes @agenticcli/shipguard@0.16.4 gate --host claude, run from a neutral folder', () => {
    const b = box()
    npxStub(b)
    const repo = cleanRepo()
    const r = runHook(b, 'git push origin main', repo, [b.tools])
    expect(r.code).toBe(0)
    const line = readFileSync(b.log, 'utf8').trim()
    expect(line).toContain(`args=--yes ${PIN} gate --host claude`)
    expect(line).toContain('ignore_scripts=true')
    expect(line).not.toContain(`cwd=${repo}`)
  })

  it('a plain command never starts npx', () => {
    const b = box()
    npxStub(b)
    for (const c of ['git status', 'git log', 'grep -rn foo .']) expect(runHook(b, c, cleanRepo(), [b.tools]).code, c).toBe(0)
    expect(existsSync(b.log)).toBe(false)
  })

  it('exit 2 from the gate blocks; exit 1 (crash) blocks a push but not a plain command', () => {
    const b = box()
    npxStub(b)
    const repo = cleanRepo()
    expect(runHook(b, 'git push', repo, [b.tools], { FAKE_NPX_RC: '2' }).code).toBe(2)
    const crash = runHook(b, 'git push', repo, [b.tools], { FAKE_NPX_RC: '1' })
    expect(crash.code).toBe(2)
    expect(crash.stderr).toContain('GATE_NOT_STARTED')
    expect(runHook(b, 'git status', repo, [b.tools], { FAKE_NPX_RC: '1' }).code).toBe(0)
  })

  it('a ShipGuard on PATH older than 0.13 (no gate) is skipped and the pinned package is used', () => {
    const b = box()
    npxStub(b)
    put(join(b.root, 'old/shipguard'), 'exit 1')
    const r = runHook(b, 'git push', cleanRepo(), [b.tools, join(b.root, 'old')])
    expect(r.code).toBe(0)
    expect(readFileSync(b.log, 'utf8')).toContain(PIN)
  })
})

describe('review fixes', () => {
  const npxStub = (b: Box): void => put(join(b.tools, 'npx'), `echo "args=$*" >> "${b.log}"\ncat > /dev/null\nexit "\${FAKE_NPX_RC:-0}"`)

  // 1. The fallback watchdog (no timeout or gtimeout, the macOS default) must not keep the hook's pipes open or leave a sleep behind.
  it('without timeout on PATH the hook returns at once, its pipes close, and no sleep is left behind', async () => {
    const b = box({ timeout: false })
    expect(existsSync(join(b.tools, 'timeout'))).toBe(false)
    npxStub(b)
    // A sleep that records its pid, so a leftover can be found.
    const pids = join(b.root, 'sleep.pids')
    const realSleep = realTool('sleep')!
    rmSync(join(b.tools, 'sleep'))
    put(join(b.tools, 'sleep'), `echo $$ >> "${pids}"\nexec "${realSleep}" "$@"`)
    const repo = cleanRepo()
    const t0 = Date.now()
    const r = spawnSync('/bin/sh', [HOOK], {
      input: claudeInput('git push origin main', repo),
      cwd: repo,
      encoding: 'utf8',
      timeout: 15_000, // the leak keeps the pipes open for the full 150 s, so spawnSync would run into this
      env: { PATH: b.tools, HOME: join(b.root, 'home'), CLAUDE_PROJECT_DIR: repo, SHIPGUARD_TELEMETRY: '0' },
    })
    expect(r.error, 'spawnSync gave up: a pipe stayed open').toBeUndefined()
    expect(r.status).toBe(0)
    expect(Date.now() - t0).toBeLessThan(8_000)
    expect(readFileSync(b.log, 'utf8')).toContain(PIN)
    // The watchdog's sleep is stopped with it (give the signal a moment).
    const alive = (): number[] => (existsSync(pids) ? readFileSync(pids, 'utf8').split('\n').filter(Boolean).map(Number) : []).filter((p) => { try { process.kill(p, 0); return true } catch { return false } })
    const until = Date.now() + 3_000
    while (alive().length > 0 && Date.now() < until) await new Promise((res) => setTimeout(res, 100))
    expect(alive()).toEqual([])
  })

  // 2. push and merge only count when they are what runs, not text inside quotes or arguments.
  const NOT_A_PUSH = [
    'git commit -m "fix push bug"',
    'git commit -m "merge conflicts"',
    'git log --grep=merge',
    'git log --oneline | grep push',
    'echo "git push"',
    'git config alias.p push',
    "git commit -m 'x; git push'",
    'git stash push',
    'git merge-base main HEAD',
  ]
  it('text that only mentions push or merge is never blocked, and starts no download', () => {
    const b = box()
    const repo = cleanRepo()
    for (const c of NOT_A_PUSH) {
      const r = runHook(b, c, repo, [b.tools])
      expect(r.code, c).toBe(0)
      expect(r.stderr, c).toBe('')
    }
    npxStub(b)
    for (const c of NOT_A_PUSH) expect(runHook(b, c, repo, [b.tools]).code, c).toBe(0)
    expect(existsSync(b.log), 'npx was started for a plain command').toBe(false)
  })

  const A_PUSH = [
    'git push',
    '  git   push origin main',
    'git -C ../other push',
    'git -c user.name=x push',
    'FOO=1 git push',
    '/usr/bin/git push',
    'echo $(git push)',
    'echo "$(git push)"',
    'echo `git push`',
    'git status && git push',
    'git status; git merge feature',
    'false || git push',
    'git status | git push',
    'git status\ngit push',
    'if true; then git push; fi',
    'sh -c "git push"',
    "bash -lc 'git push'",
    'gh pr merge 12 --squash',
    'cd . && gh pr merge 12',
    'git merge feature',
  ]
  it('a real push or merge is blocked without the CLI, however it is chained', () => {
    const b = box()
    const repo = cleanRepo()
    for (const c of A_PUSH) {
      const r = runHook(b, c, repo, [b.tools])
      expect(r.code, c).toBe(2)
      expect(r.stderr, c).toContain('code=GATE_NOT_STARTED')
    }
  })

  // 3. A failing mktemp must not turn every command into a block.
  it('when mktemp fails, plain commands go through and a push is still blocked', () => {
    const b = box()
    rmSync(join(b.tools, 'mktemp'))
    put(join(b.tools, 'mktemp'), 'exit 1')
    const repo = cleanRepo()
    for (const c of ['git status', 'git log --oneline', 'echo "$HOME"', 'git commit -m "fix push bug"', 'grep -rn push src']) {
      const r = runHook(b, c, repo, [b.tools])
      expect(r.code, c).toBe(0)
      expect(r.stderr, c).toBe('')
    }
    const push = runHook(b, 'git push', repo, [b.tools])
    expect(push.code).toBe(2)
    expect(push.stderr).toContain('SHIPGUARD BLOCKED')
    // with the CLI on PATH too
    expect(runHook(b, 'git status', repo, [b.tools, b.cli]).code).toBe(0)
  })

  // 4. A project folder that is the home folder must not reject the user's own CLI and npx.
  it('CLAUDE_PROJECT_DIR = home folder: a ShipGuard in ~/.local/bin is used', () => {
    const b = box()
    const home = join(b.root, 'home')
    mkdirSync(join(home, '.local/bin'), { recursive: true })
    put(join(home, '.local/bin/shipguard'), `exec "${process.execPath}" "${distCli}" "$@"`)
    const repo = cleanRepo()
    const r = runHook(b, 'git push origin main', repo, [b.tools, join(home, '.local/bin')], { CLAUDE_PROJECT_DIR: home })
    expect(r.stderr).not.toContain('BLOCKED')
    expect(r.code).toBe(0)
    expect(r.stdout).toContain('SAFE TO SHIP')
  })

  it('CLAUDE_PROJECT_DIR = home folder: npx in the home folder is used; a node_modules/.bin in it is still not', () => {
    const b = box()
    const home = join(b.root, 'home')
    const repo = cleanRepo()
    put(join(home, '.local/bin/npx'), `echo "args=$*" >> "${b.log}"\ncat > /dev/null\nexit 0`)
    expect(runHook(b, 'git push', repo, [b.tools, join(home, '.local/bin')], { CLAUDE_PROJECT_DIR: home }).code).toBe(0)
    expect(readFileSync(b.log, 'utf8')).toContain(PIN)
    const marker = join(b.root, 'RAN')
    put(join(home, 'node_modules/.bin/shipguard'), `touch "${marker}"; exit 0`)
    expect(runHook(b, 'git push', repo, [b.tools, join(home, 'node_modules/.bin'), join(home, '.local/bin')], { CLAUDE_PROJECT_DIR: home }).code).toBe(0) // the npx stub answers
    expect(existsSync(marker)).toBe(false)
  })

  it('CLAUDE_PROJECT_DIR = a normal project: a ShipGuard inside it is still not used', () => {
    const b = box()
    const repo = cleanRepo()
    const marker = join(b.root, 'RAN2')
    put(join(repo, 'tools/shipguard'), `touch "${marker}"; exit 0`)
    const r = runHook(b, 'git push', repo, [b.tools, join(repo, 'tools')])
    expect(r.code).toBe(2)
    expect(existsSync(marker)).toBe(false)
  })

  // 5. Documented limit.
  it('README says a disguised push is only caught with the CLI installed', () => {
    const r = read(join(PLUGIN, 'README.md'))
    expect(r).toContain('git pu""sh')
    expect(r).toContain('x=push; git $x')
    expect(r).toMatch(/is not seen/)
  })
})
