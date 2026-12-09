// Fake test keys below: assembled at runtime from parts, never valid (rules: tests/helpers/fake-keys.ts).
/**
 * WP-11 (F9): keys in agent files. The module is OFF until `sgmod-agent-file-keys.switch.on` is in the verified rulebook.
 *
 * What it must do: stop a real-format key in CLAUDE.md, AGENTS.md, .cursorrules, .mcp.json, .claude/settings*.json,
 * .codex/config.toml and devcontainer env; show a look-alike at LOW; never demote a real key; never let a look-alike hide
 * a real key; never hide a key because a file does not parse; change nothing a user sees while the switch is off.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FileInfo, Finding, Policy } from '@agenticcli/shared'
import { secretsCheck } from '../../src/checks/secrets.js'
import { module as agentFileKeys } from '../../src/modules/agent-file-keys/index.js'
import { unquoteNames, findAgentFileKeys } from '../../src/modules/agent-file-keys/find.js'
import { isAgentFilePath } from '../../src/modules/agent-file-keys/paths.js'
import { planModules, registerModuleCommands, requestFrameworks, settleModules } from '../../src/modules/index.js'

vi.setConfig({ testTimeout: 120_000 })

vi.mock('../../src/core/git.js', () => ({ listGitIgnored: vi.fn(() => null), isGitRepo: vi.fn(() => false), listGitTracked: vi.fn(() => null), getChangedFiles: vi.fn(() => []) }))
const { scan } = await import('../../src/core/scanner.js')

const POLICY = {
  version: 1,
  project: { name: 't', framework: 'next', risk_profile: 'standard' },
  scan: { changed_files_only: false, generate_report: false },
  block: ['hardcoded_secret', 'exposed_env'],
  report: {},
} as unknown as Policy

const file = (relativePath: string, content: string): FileInfo => ({ path: `/p/${relativePath}`, relativePath, content })
/** What a scan reports for a file with the module OFF, and with it ON. */
const scanned = (f: FileInfo): Finding[] => secretsCheck.run([f], POLICY)
const withModule = (f: FileInfo): Finding[] => [...scanned(f), ...findAgentFileKeys([f], POLICY)]
const stops = (findings: Finding[]): Finding[] => findings.filter((x) => x.blocking && x.confidence !== 'LOW')

// ---- keys ----
function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const B62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
const URLSAFE = B62 + '-_'
const pick = (r: () => number, alphabet: string, n: number): string => {
  let s = ''
  for (let i = 0; i < n; i++) s += alphabet[Math.floor(r() * alphabet.length)]
  return s
}
function crc32(text: string): number {
  let c = 0xffffffff
  for (let i = 0; i < text.length; i++) {
    c ^= text.charCodeAt(i)
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  }
  return (c ^ 0xffffffff) >>> 0
}
const base62 = (n: number): string => {
  let out = ''
  for (let v = n; v > 0; v = Math.floor(v / 62)) out = B62[v % 62] + out
  return out.padStart(6, '0')
}
const r = rng(20261208)
const providers: Array<{ name: string; key: () => string }> = [
  { name: 'github classic', key: () => { const b = pick(r, B62, 30); return `ghp_${b}${base62(crc32(b))}` } },
  { name: 'github fine-grained', key: () => `github_pat_${pick(r, B62, 22)}_${pick(r, B62, 59)}` },
  { name: 'aws access key id', key: () => `AKIA${pick(r, B32, 16)}` },
  { name: 'stripe live', key: () => `sk_live_${pick(r, B62, 24 + Math.floor(r() * 75))}` },
  { name: 'openai project', key: () => `sk-proj-${pick(r, URLSAFE, 60 + Math.floor(r() * 90))}` },
  { name: 'anthropic', key: () => `sk-ant-api03-${pick(r, URLSAFE, 93)}AA` },
  { name: 'google', key: () => `AIza${pick(r, URLSAFE, 35)}` },
  { name: 'supabase secret', key: () => `sb_secret_${pick(r, URLSAFE, 20 + Math.floor(r() * 40))}` },
]
// No provider prefix: a secret-named value only. One digit is forced: a letters-only value is judged by a stricter rule.
// A GitHub-shaped token whose checksum does not add up: a look-alike. Written in two parts, like the Stripe prefix below.
const SK = 'sk_' + 'live_' // two parts, so no secret scanner reads this file as a key
const GH_LOOKALIKE = 'ghp' + '_aB3dE5gH7jK9mN1pQ3rS5tU7vW9xY1XXXXXX'
const RANDOM_TOKEN = (): string => pick(r, B62, 39) + pick(r, '0123456789', 1)

describe('which files are agent files', () => {
  it('takes the files of the plan, at any depth', () => {
    for (const p of [
      'CLAUDE.md', 'AGENTS.md', 'packages/app/CLAUDE.md', 'docs/AGENTS.md', '.cursorrules', '.mcp.json', 'sub/.mcp.json',
      '.claude/settings.json', '.claude/settings.local.json', 'x/.claude/settings.team.json', '.codex/config.toml',
      '.devcontainer/devcontainer.json', '.devcontainer/web/devcontainer.json', '.devcontainer.json', '.devcontainer/.env', '.devcontainer/dev.env',
      '.claude/skills/deploy/SKILL.md', '.agents/skills/x/SKILL.md', 'pkg/skills/y/skill.md',
    ]) expect(isAgentFilePath(p), p).toBe(true)
  })

  it('leaves out everything else: other settings, other config, test fixtures, virtual paths', () => {
    for (const p of [
      'README.md', 'src/index.ts', 'package.json', '.claude/commands/x.md', '.claude/agents/a.json', 'settings.json', '.codex/notes.toml', 'codex/config.toml',
      'tests/fixtures/CLAUDE.md', 'src/__tests__/AGENTS.md', '@agent-home/claude/CLAUDE.md', '@pkg/a/AGENTS.md', '@change/CLAUDE.md', '.env', 'devcontainer.json.bak',
      'SKILL.md', 'docs/SKILL.md', 'tests/skills/a/SKILL.md', '@pkg/skills/a/SKILL.md',
    ]) expect(isAgentFilePath(p), p).toBe(false)
  })
})

describe('unquoteNames keeps every line where it was', () => {
  it('unquotes JSON names on the same line and never joins or splits lines', () => {
    const text = '{\n  "env": {\n    "API_KEY": "abc",\n    \'TOKEN\' :\t"def"\n  },\n  "Authorization": "Bearer xyz"\n}\n'
    const out = unquoteNames(text)
    expect(out.split('\n').length).toBe(text.split('\n').length)
    expect(out).toContain('API_KEY: "abc"')
    expect(out).toContain('TOKEN:\t"def"')
    expect(out).toContain('auth_token: "xyz"')
  })

  it('a name that spans lines is left alone', () => {
    const text = '"A\nB": "x"\n"name"\n: "y"'
    expect(unquoteNames(text).split('\n').length).toBe(text.split('\n').length)
  })
})

describe('what the module adds to the scan', () => {
  it('a secret-named random value in CLAUDE.md and AGENTS.md (docs role, skipped by the scan) now stops', () => {
    for (const name of ['CLAUDE.md', 'AGENTS.md', 'docs/AGENTS.md']) {
      const f = file(name, `# Deploy\n\nExport it first:\n\nAPI_KEY=${RANDOM_TOKEN()}\n`)
      expect(stops(scanned(f)), `${name} before`).toHaveLength(0)
      const found = stops(findAgentFileKeys([f], POLICY))
      expect(found, name).toHaveLength(1)
      expect(found[0].line).toBe(5)
      expect(found[0].file).toBe(name)
      expect(found[0].evidence).not.toContain('API_KEY=')
    }
  })

  it('the JSON spelling "NAME": "value" in .mcp.json, .claude/settings*.json and devcontainer.json now stops', () => {
    const cases: Array<[string, string]> = [
      ['.mcp.json', `{\n  "mcpServers": {\n    "x": {\n      "env": {\n        "SERVICE_API_KEY": "${RANDOM_TOKEN()}"\n      }\n    }\n  }\n}\n`],
      ['.claude/settings.json', `{\n  "env": {\n    "SERVICE_TOKEN": "${RANDOM_TOKEN()}"\n  }\n}\n`],
      ['.claude/settings.local.json', `{ "env": {\n "SECRET": "${RANDOM_TOKEN()}" } }\n`],
      ['.devcontainer/devcontainer.json', `{\n  // comment\n  "containerEnv": {\n    "ACCESS_KEY": "${RANDOM_TOKEN()}",\n  }\n}\n`],
    ]
    for (const [name, text] of cases) {
      const f = file(name, text)
      expect(stops(scanned(f)), `${name} before`).toHaveLength(0)
      expect(stops(findAgentFileKeys([f], POLICY)), name).toHaveLength(1)
    }
  })

  it('a bearer token in a header', () => {
    const f = file('.mcp.json', `{\n  "headers": {\n    "Authorization": "Bearer ${RANDOM_TOKEN()}"\n  }\n}\n`)
    expect(stops(findAgentFileKeys([f], POLICY))).toHaveLength(1)
  })

  it('a file that does not parse is read line by line: the key is still found (no fail-open)', () => {
    const broken = file('.mcp.json', `{ "mcpServers": { "x": {\n "env": { "SERVICE_API_KEY": "${RANDOM_TOKEN()}"\n  ,,, ]]] "unterminated: \n`)
    expect(stops(findAgentFileKeys([broken], POLICY))).toHaveLength(1)
    const toml = file('.codex/config.toml', `[mcp_servers.x.env\nAPI_KEY = "${RANDOM_TOKEN()}"\n`)
    expect(stops(withModule(toml))).toHaveLength(1)
  })

  it('reports each value once: a key the scan already stops is not reported twice', () => {
    for (const p of providers) {
      for (const name of ['CLAUDE.md', '.cursorrules', '.mcp.json', '.codex/config.toml', '.claude/settings.json']) {
        const f = file(name, `{ "API_KEY": "${p.key()}" }\n`)
        expect(stops(withModule(f)), `${p.name} in ${name}`).toHaveLength(1)
      }
    }
  })

  it('the module reads real files only and nothing else: a non-agent file and a virtual file give nothing', () => {
    const key = RANDOM_TOKEN()
    expect(findAgentFileKeys([file('src/config.json', `{ "API_KEY": "${key}" }`)], POLICY)).toEqual([])
    expect(findAgentFileKeys([file('@agent-home/claude/CLAUDE.md', `API_KEY=${key}`)], POLICY)).toEqual([])
  })
})

describe('look-alikes are not stopped', () => {
  const AWS_DOC = 'AKIAIOSFODNN7EXAMPLE'
  it('stand-ins, references and documentation keys give no stop in any agent file', () => {
    const lines = [
      'API_KEY=your-api-key-goes-here-0123456789abcdef',
      'API_KEY=${API_KEY}',
      'API_KEY=<paste the key here>',
      'TOKEN=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      `export AWS_ACCESS_KEY_ID=${AWS_DOC}`,
      `STRIPE=${SK}${'x'.repeat(28)}`,
      `STRIPE=${SK}4eC39HqLyjWDarjtT1zdp7dc`, // the public Stripe documentation key
      `GH=${GH_LOOKALIKE}`,
      'AWS=AK' + 'IA1234567890ABCDEF', // 0, 1, 8, 9 are not in an AWS key id
    ]
    for (const name of ['CLAUDE.md', 'AGENTS.md', '.cursorrules', '.mcp.json', '.codex/config.toml']) {
      for (const line of lines) {
        const f = file(name, `${line}\n{ "API_KEY": "${line.split('=').slice(1).join('=')}" }\n`)
        expect(stops(withModule(f)), `${name}: ${line}`).toHaveLength(0)
      }
    }
  })

  it('a look-alike that is shown is shown at LOW and does not block, also when the module reports it', () => {
    const f = file('CLAUDE.md', `GH=${GH_LOOKALIKE}\n`)
    for (const x of withModule(f)) {
      expect(x.confidence).toBe('LOW')
      expect(x.blocking).toBe(false)
    }
  })
})

describe('a look-alike never hides a real key (dedupe is by value)', () => {
  it('on one line, in every shape', () => {
    const real = providers[0].key()
    const lookalike = GH_LOOKALIKE
    const token = RANDOM_TOKEN()
    const shapes = [
      `${lookalike} ${real}`, `${real} ${lookalike}`, `see ${lookalike}; use ${real}`,
      `{ "API_KEY": "${lookalike}", "SECRET": "${token}" }`, `API_KEY=${lookalike} SECRET=${token}`,
    ]
    for (const name of ['CLAUDE.md', '.mcp.json', 'docs/AGENTS.md', '.cursorrules']) {
      for (const s of shapes) expect(stops(withModule(file(name, s + '\n'))).length, `${name}: ${s}`).toBeGreaterThanOrEqual(1)
    }
  })

  it('a real key does not hide another real key on the same line: both are reported', () => {
    const provider = providers[0].key()
    const token = RANDOM_TOKEN()
    for (const name of ['.mcp.json', '.claude/settings.json', '.devcontainer/devcontainer.json']) {
      const f = file(name, `{ "GH": "${provider}", "SERVICE_API_KEY": "${token}" }\n`)
      expect(stops(withModule(f)), name).toHaveLength(2)
    }
    expect(stops(withModule(file('CLAUDE.md', `use ${provider} and then API_KEY=${token}\n`)))).toHaveLength(2)
  })
})

describe('real-format keys are never demoted: 3000 random keys per provider, in every agent file shape', () => {
  const SHAPES: Array<{ name: string; line: (k: string, i: number) => string }> = [
    { name: 'CLAUDE.md', line: (k, i) => `Step ${i}: run \`deploy --token ${k}\` from the repo root.` },
    { name: 'docs/AGENTS.md', line: (k) => `export SERVICE_API_KEY=${k}` },
    { name: '.cursorrules', line: (k) => `When calling the API use ${k} as the key.` },
    { name: '.mcp.json', line: (k, i) => `        "SVC${i}_API_KEY": "${k}",` },
    { name: '.claude/settings.json', line: (k, i) => `    "T${i}_TOKEN": "${k}",` },
    { name: '.codex/config.toml', line: (k, i) => `K${i}_API_KEY = "${k}"` },
    { name: '.devcontainer/devcontainer.json', line: (k, i) => `    "c${i}": { "SECRET": "${k}" },` },
  ]
  const PER_SHAPE = Math.ceil(3000 / SHAPES.length)
  for (const p of providers) {
    it(p.name, () => {
      const missed: string[] = []
      for (const shape of SHAPES) {
        const keys = Array.from({ length: PER_SHAPE }, () => p.key())
        const f = file(shape.name, keys.map((k, i) => shape.line(k, i)).join('\n'))
        const stopped = new Set(stops(withModule(f)).map((x) => x.line))
        keys.forEach((k, i) => { if (!stopped.has(i + 1)) missed.push(`${shape.name}:${i + 1}`) })
      }
      expect(missed, 'a real-format key that did not stop').toEqual([])
    })
  }

  it('secret-named random values with no provider prefix stop in the JSON and prose shapes', () => {
    const missed: string[] = []
    for (const shape of SHAPES) {
      const keys = Array.from({ length: 400 }, () => RANDOM_TOKEN())
      const f = file(shape.name, keys.map((k, i) => shape.line(k, i)).join('\n'))
      const stopped = new Set(stops(withModule(f)).map((x) => x.line))
      keys.forEach((_, i) => { if (!stopped.has(i + 1)) missed.push(`${shape.name}:${i + 1}`) })
    }
    // Prose such as "run deploy --token <k>" has no name followed by `=` or `:`: that shape is outside this rule.
    expect(missed.filter((m) => !m.startsWith('CLAUDE.md') && !m.startsWith('.cursorrules'))).toEqual([])
  })
})

describe('never throws and reads no network', () => {
  it('odd content (huge line, binary-looking, unbalanced quotes, empty) is handled; nothing is fetched', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('no network'))
    const odd = ['', '\0\0\0', '"'.repeat(5000), '{'.repeat(20000), 'a'.repeat(300000), '"API_KEY": ' + '"'.repeat(100), '\r\n\r\n', '‮"TOKEN": "x"']
    for (const name of ['CLAUDE.md', '.mcp.json', '.codex/config.toml']) {
      for (const text of odd) expect(() => findAgentFileKeys([file(name, text)], POLICY), `${name} ${text.slice(0, 10)}`).not.toThrow()
    }
    expect(fetchSpy).not.toHaveBeenCalled()
    fetchSpy.mockRestore()
  })
})

describe('core in 0.14.0: on unless SHIPGUARD_OFF names it, nothing new for the user', () => {
  const registry = [agentFileKeys]

  it('has no token, so no switch rule is needed and none is sent', () => {
    expect(agentFileKeys.built).toBe(true)
    expect(agentFileKeys.token).toBeUndefined()
    const plan = planModules({ env: {}, registry })
    expect(requestFrameworks(plan, ['generic'])).toEqual(['generic'])
    expect(settleModules(plan, undefined).on.map((m) => m.id)).toEqual(['agent-file-keys'])
  })

  it('SHIPGUARD_OFF=agent-file-keys switches it off, out loud', () => {
    const plan = planModules({ env: { SHIPGUARD_OFF: 'agent-file-keys' }, registry })
    expect(settleModules(plan, undefined).on).toEqual([])
    expect(settleModules(plan, undefined).report()).toEqual({ on: [], off: [{ id: 'agent-file-keys', reason: 'SHIPGUARD_OFF' }] })
  })

  it('adds no screen line, no command and no help entry', () => {
    expect(agentFileKeys.facts).toBeUndefined()
    expect(agentFileKeys.command).toBeUndefined()
    expect(agentFileKeys.collect).toBeUndefined()
    expect(agentFileKeys.collectUserLevel).toBeUndefined()
    const added: string[] = []
    expect(registerModuleCommands(planModules({ env: {}, registry }), (c) => added.push(c.name()), new Set())).toEqual([])
    expect(added).toEqual([])
    expect(settleModules(planModules({ env: {}, registry }), undefined).facts({ findings: [] })).toEqual([])
  })

  describe('through scan()', () => {
    const dirs: string[] = []
    afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })
    async function run(files: Record<string, string>, env: NodeJS.ProcessEnv | 'no-modules') {
      const dir = mkdtempSync(join(tmpdir(), 'sg-afk-'))
      dirs.push(dir)
      writeFileSync(join(dir, 'package.json'), '{"name":"fixture"}')
      for (const [n, b] of Object.entries(files)) { mkdirSync(dirname(join(dir, n)), { recursive: true }); writeFileSync(join(dir, n), b) }
      const cwd = process.cwd()
      process.chdir(dir)
      try {
        const modules = env === 'no-modules' ? undefined : settleModules(planModules({ env, registry }), undefined)
        return await scan({ format: 'json' } as never, undefined, undefined, modules)
      } finally { process.chdir(cwd) }
    }
    const planted = [RANDOM_TOKEN(), RANDOM_TOKEN(), providers[0].key(), RANDOM_TOKEN()]
    const FILES = (): Record<string, string> => ({
      'CLAUDE.md': `Run it with\n\nAPI_KEY=${planted[0]}\n`,
      '.mcp.json': `{\n  "mcpServers": { "x": { "env": {\n    "SERVICE_API_KEY": "${planted[1]}"\n  } } }\n}\n`,
      '.claude/settings.json': `{ "env": { "KEY": "${planted[2]}" } }\n`,
      '.codex/config.toml': `args = ["--token", "${planted[3]}"]\n`,
    })

    it('SHIPGUARD_OFF=agent-file-keys: the findings are exactly those of a scan without modules (0.13 behaviour)', async () => {
      const files = FILES()
      const plain = await run(files, 'no-modules')
      const off = await run(files, { SHIPGUARD_OFF: 'agent-file-keys' })
      expect(off.findings).toEqual(plain.findings)
      expect(plain.findings.filter((x) => x.file === 'CLAUDE.md' || x.file === '.mcp.json')).toEqual([])
    })

    it('ON: each planted key is one stopping finding on its own line, a provider key is not reported twice', async () => {
      const on = await run(FILES(), {})
      const stopping = on.findings.filter((x) => x.blocking && x.confidence !== 'LOW')
      expect(stopping.map((x) => `${x.file}:${x.line}`).sort()).toEqual(['.claude/settings.json:1', '.codex/config.toml:1', '.mcp.json:3', 'CLAUDE.md:3'])
      expect(on.recommendation).not.toBe('SAFE_TO_SHIP')
      for (const k of planted) expect(JSON.stringify(on)).not.toContain(k)
    })
  })
})

describe('keys given as a command-line flag in an args array', () => {
  it('"--api-key", "<value>" on one line or two stops, for a provider key and for a random value', () => {
    for (const value of [providers[0].key(), providers[3].key(), RANDOM_TOKEN()]) {
      for (const text of [
        `{ "mcpServers": { "x": { "command": "npx", "args": ["-y", "srv", "--api-key", "${value}"] } } }\n`,
        `{\n  "args": [\n    "--api-key",\n    "${value}"\n  ]\n}\n`,
        `{\n  "args": [\n    "--token", "${value}"\n  ]\n}\n`,
      ]) expect(stops(withModule(file('.mcp.json', text))), text).toHaveLength(1)
    }
    const two = findAgentFileKeys([file('.mcp.json', `{\n "args": [\n "--api-key",\n "${RANDOM_TOKEN()}"\n ]\n}`)], POLICY)
    expect(two.map((x) => x.line)).toEqual([4])
  })

  it('a flag with no key behind it, or a look-alike, does not stop', () => {
    for (const text of ['{ "args": ["--api-key", "${API_KEY}"] }', '{ "args": ["--api-key", "your-api-key-goes-here-0123456789abcdef"] }', '{ "args": ["--token"] }']) {
      expect(stops(withModule(file('.mcp.json', text + '\n'))), text).toHaveLength(0)
    }
  })
})
