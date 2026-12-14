/**
 * `--what-it-reads` is the full list: every reader path constant appears in it, and a path a reader names inline is caught here.
 * Nothing is read from a real home folder: the list is built from constants.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { runAgents } from '../../../src/commands/agents.js'
import { CONTROL_FILES } from '../../../src/modules/agent-card/control-files.js'
import { KEY_FILE_PATHS } from '../../../src/modules/agent-card/cred-presence.js'
import { FILES as INSTRUCTION_FILES } from '../../../src/modules/agent-card/facts/code/startup-instr.js'
import { DEP_ROOTS } from '../../../src/modules/agent-card/facts/code/startup-misc.js'
import { TABLE } from '../../../src/modules/agent-card/facts/table/index.js'
import { allReadJson, allReadLines, FINDINGS_FILE, readPaths } from '../../../src/modules/agent-card/read-paths.js'
import { CODEX_INSTALL_LINKS, CODEX_SYSTEM_LINKS } from '../../../src/modules/agent-card/resolve-codex.js'
import { INSTALL_LINKS, SYSTEM_LINKS } from '../../../src/modules/agent-card/version.js'

const SRC = join(__dirname, '../../../src')
const text = allReadLines().join('\n')

describe('--what-it-reads lists every reader path', () => {
  it('has every constant the readers use', () => {
    const wanted = [
      ...CONTROL_FILES.map((c) => c.path),
      ...INSTRUCTION_FILES,
      ...DEP_ROOTS.map((d) => `${d}/`),
      ...INSTALL_LINKS,
      ...CODEX_INSTALL_LINKS,
      ...SYSTEM_LINKS,
      ...CODEX_SYSTEM_LINKS,
      ...TABLE.flatMap((l) => (l.source === 'path' && typeof l.path === 'string' ? [l.path.replace(/^~\//, '')] : [])),
      ...KEY_FILE_PATHS.map((e) => e.name.replace('{uid}', '<uid>')),
      FINDINGS_FILE,
    ]
    for (const w of wanted) expect(text, w).toContain(w)
  })

  it('says what each use means, that key files are presence and modes only and never opened, and what is written', () => {
    expect(text).toMatch(/read = opened and parsed/)
    expect(text).toMatch(/presence only = never opened/)
    expect(text).toMatch(/never opens a file/)
    expect(text).toMatch(/Written \(only these/)
    expect(text).toContain(FINDINGS_FILE)
  })

  it('agent, skill and command folders are marked as opened, and every written file is named', () => {
    const j = allReadJson()
    const use = (path: string, scope: string) => j.reads.find((r) => r.path === path && r.scope === scope)?.use
    expect(use('.claude/agents/', 'project')).toBe('read')
    expect(use('.claude/skills/', 'project')).toBe('read')
    expect(use('.claude/commands/', 'project')).toBe('read')
    expect(CONTROL_FILES.filter((c) => c.agent === 'codex' && c.roles.includes('agents')).length).toBeGreaterThan(0)
    for (const c of CONTROL_FILES.filter((x) => x.roles.includes('agents') || x.roles.includes('skills'))) expect(use(c.path, c.scope), c.path).toBe('read')
    for (const w of ['.shipguard/.gitignore', 'consent.json', 'consent.key']) {
      expect(j.writes).toContain(w)
      expect(text).toContain(w)
    }
  })

  it('says the sign-in file is rewritten, and only when an expired sign-in is renewed', () => {
    const j = allReadJson()
    expect(j.writes).toContain('~/.config/shipguard/credentials.json')
    expect(j.writes.some((w) => w.startsWith('~/.config/shipguard/credentials.json.') && w.endsWith('.tmp'))).toBe(true)
    expect(text).toMatch(/~\/\.config\/shipguard\/credentials\.json {2}\(your sign-in file, only when an expired sign-in is renewed/)
    const e = j.reads.find((r) => r.scope === 'home' && r.path === '.config/shipguard/credentials.json')
    expect(e?.what).not.toMatch(/never kept/)
    expect(e?.what).toMatch(/Written below/)
  })

  it('every entry names one path: no joined list of names, so each path in the JSON is a path', () => {
    for (const r of allReadJson().reads) expect(r.path, r.path).not.toMatch(/^[^ ]+(, [^ ]+)+$/)
    const home = allReadJson().reads.filter((r) => r.scope === 'home').map((r) => r.path)
    for (const f of ['.bashrc', '.bash_profile', '.profile', '.zshrc', '.zprofile', '.zshenv']) expect(home, f).toContain(f)
  })

  it('names the ShipGuard sign-in and plan files a signed-in run reads, and says they are read only when signed in', () => {
    const reads = allReadJson().reads
    for (const f of ['.config/shipguard/credentials.json', '.config/shipguard/account.jws']) {
      const e = reads.find((r) => r.scope === 'home' && r.path === f)
      expect(e, f).toBeDefined()
      expect(e?.use).toBe('read')
      expect(e?.what, f).toMatch(/signed in/)
    }
  })

  it('names every git file read inside a plugin folder: HEAD, the branch file HEAD names, and packed-refs', () => {
    const j = allReadJson()
    for (const p of ['.claude/plugins/<marketplace folder>/.git/HEAD', '.claude/plugins/<marketplace folder>/.git/refs/heads/*', '.claude/plugins/<marketplace folder>/.git/packed-refs']) {
      expect(j.reads.some((r) => r.scope === 'home' && r.path === p && r.use === 'read'), p).toBe(true)
    }
  })

  it('names the walk up the parent folders that looks for a git root: presence only, the first one found ends it', () => {
    const j = allReadJson()
    const walk = j.reads.find((r) => r.scope === 'project' && r.path.startsWith('../.git'))
    expect(walk?.use).toBe('checked')
    expect(walk?.path).toMatch(/never including the home folder/)
    expect(walk?.what).toMatch(/before any consent/)
    expect(walk?.what).toMatch(/first one found/)
  })

  it('the JSON carries the same paths, the key files and the written files', () => {
    const j = allReadJson()
    expect(j.reads.length).toBe(readPaths().length)
    expect(j.paths.length).toBe(KEY_FILE_PATHS.length)
    expect(j.writes).toContain(FINDINGS_FILE)
  })

  it('the command prints it and reads nothing else', async () => {
    const out = await runAgents({ whatItReads: true }, {})
    expect(out.lines.join('\n')).toBe(text)
    expect(out.gathered).toBeNull()
  })
})

/** A path a reader builds inline: it must be in the list (exactly, below a listed folder, or a listed folder below it). */
function inList(token: string, listed: string[]): boolean {
  return listed.some((p) => {
    // The marketplace folder word stands for a folder name, like a star.
    const pattern = p.replace(/\/$/, '').replace(/<marketplace folder>/g, '*')
    // A pattern with a star matches whole, or as the start or end of the inline path (a reader joins a folder and a tail).
    if (pattern.includes('*')) return new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`).test(token) || pattern.startsWith(token) || pattern.endsWith(`/${token}`)
    return token === pattern || token.startsWith(`${pattern}/`) || pattern.startsWith(`${token}/`)
  })
}

// Strings that look like paths in the readers but are not read: a name compared with, a folder written to, a word in a pattern.
const NOT_A_READ = new Set([
  '.localhost', '.env.PATH', '.shipguard', '.bin', '.config/git/credentials',
  // File-name endings and method names that follow a quote: not paths.
  '.md', '.toml', '.exe', '.length', '.repeat', '.includes', '.rules',
  // Names an agent protects from its own writes (compared with, never read), and a doc example of a hook path.
  '.vscode', '.aws', '.bashrc', '.zshrc', '.profile', '.bash_profile', '.zprofile', '.agents', '.claude/hooks/x.sh',
])

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sourceFiles(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : []))
}

/** Every dotted path literal in one source text that is not in the list (and not a known non-read). */
function unlistedIn(src: string, listed: string[]): string[] {
  const out: string[] = []
  for (const m of src.matchAll(/(?:\$\{[A-Za-z.]+\}\/|['"`])(?:~\/)?(\.[A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)?(?:\/[A-Za-z0-9_*{}.-]+)*)/g)) {
    const token = m[1]!.replace(/\/$/, '')
    if (NOT_A_READ.has(token) || token.includes('{')) continue
    if (!inList(token, listed)) out.push(token)
  }
  return out
}

describe('a path a reader names inline is in the list', () => {
  const listed = [...readPaths().map((p) => p.path), ...KEY_FILE_PATHS.map((e) => e.name)]

  it('the scan itself: a planted unlisted path is caught, a listed one and a folder below a listed one are not', () => {
    expect(unlistedIn("const p = join(home, '.madeup-agent/settings.json')", listed)).toEqual(['.madeup-agent/settings.json'])
    expect(unlistedIn("const p = join(home, `.madeup-agent`)", listed)).toEqual(['.madeup-agent'])
    expect(unlistedIn("const p = join(root, '.mcp.json')", listed)).toEqual([])
    expect(unlistedIn("const p = join(root, '.claude/skills/x/SKILL.md')", listed)).toEqual([])
    expect(unlistedIn("const p = join(root, '.localhost')", listed)).toEqual([])
  })

  it('every dotted path literal in the reader sources is listed (and the scan sees a real number of them)', () => {
    const files = [...sourceFiles(join(SRC, 'modules/agent-card')), join(SRC, 'commands/agents.ts'), join(SRC, 'commands/agents-rows.ts')]
    const missing = new Set<string>()
    let seen = 0
    for (const f of files) {
      if (f.endsWith('read-paths.ts') || f.endsWith('cred-presence.ts')) continue
      const src = readFileSync(f, 'utf-8')
      seen += (src.match(/['"`]\.[A-Za-z]/g) ?? []).length
      for (const token of unlistedIn(src, listed)) missing.add(`${token}  (${f.slice(SRC.length + 1)})`)
    }
    expect(seen).toBeGreaterThan(20)
    expect([...missing]).toEqual([])
  })
})
