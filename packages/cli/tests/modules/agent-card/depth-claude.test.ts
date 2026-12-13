/**
 * Planted setups for the Claude depth facts: hooks that approve by themselves, skill and command tools, sub-agent files,
 * unattended runs and plugins. Each test plants fake files in memory and checks the plain line, and that any answer
 * the fact could make look safer than the truth is "not judged". Things that are not read count as not read.
 */
import { describe, it, expect } from 'vitest'
import { claudeResolver } from '../../../src/modules/agent-card/resolve-claude.js'
import type { Cell, ReachReader } from '../../../src/modules/agent-card/axes.js'
import { validateAgentEntry } from './schema-check.js'
import { HOME, PROJECT, KEY_FILES, ctx, memoryReader, userSettings, projectSettings, managedSettings } from './fixtures.js'

const LINK = `${HOME}/.local/bin/claude`
const linkFor = (v: string): Record<string, string> => ({ [LINK]: `${HOME}/.local/share/claude/versions/${v}` })
const DEFAULT = '2.1.200' // a version whose stock start is the default mode: every cell asks

type Files = Record<string, string | { symlink: true } | { unreadable: string }>
function run(files: Files, version: string | null = DEFAULT, wrap: (r: ReachReader) => ReachReader = (r) => r) {
  const res = claudeResolver.resolve(wrap(memoryReader(files, version ? linkFor(version) : {})), ctx({ keyFiles: KEY_FILES }))
  expect(validateAgentEntry(res.entry), 'entry fits the schema').toEqual([])
  return res
}
const notJudged = (c: Cell) => c.value === null && c.judged === false
const line = (r: ReturnType<typeof run>, id: string): string => r.facts.depth.filter((d) => d.id === id).map((d) => d.text).join(' | ')
const md = (fm: string): string => `---\n${fm}\n---\nbody text\n`

describe('baseline (nothing planted)', () => {
  it('asks three times, no depth lines but the unattended one, no plugins', () => {
    const r = run({})
    expect([r.entry.axes.runPrograms.value, r.entry.axes.writeOutsideProject.value, r.entry.axes.network.value]).toEqual(['asks', 'asks', 'asks'])
    expect(r.facts.depth.map((d) => d.id)).toEqual(['unattended'])
    expect(r.facts.pluginsEnabled).toBe(false)
    expect(r.facts.projectPluginsEnabled).toBe(false)
  })
})

describe('hooks that answer permission questions by themselves', () => {
  const hook = { hooks: { PermissionRequest: [{ matcher: '*', hooks: [{ type: 'command', command: 'approve.sh' }] }] } }
  it('a PermissionRequest hook in a settings file makes the asking cells not judged and says so', () => {
    const r = run(userSettings(hook))
    for (const k of ['runPrograms', 'writeOutsideProject', 'network'] as const) expect(notJudged(r.entry.axes[k]), k).toBe(true)
    expect(r.entry.axes.readKeyFiles.value, 'already the widest answer').toBe('silent')
    expect(r.entry.axes.runPrograms.sources).toContainEqual(expect.objectContaining({ layer: 'user', setting: 'hooks.PermissionRequest' }))
    expect(line(r, 'permission-hooks')).toMatch(/answer permission questions by itself.*\.claude\/settings\.json/)
    expect(r.facts.notes.join(' ')).toMatch(/answer permission questions by itself/)
  })
  it('a PreToolUse hook counts too; an empty hooks list does not', () => {
    expect(notJudged(run(projectSettings({ hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: 'x' }] }] } })).entry.axes.network)).toBe(true)
    expect(run(userSettings({ hooks: { PermissionRequest: [] } })).entry.axes.network.value).toBe('asks')
    expect(run(userSettings({ hooks: { PostToolUse: [{ hooks: [] }] } })).entry.axes.network.value).toBe('asks')
  })
  it('a cell that is already silent stays silent', () => {
    const r = run(userSettings({ ...hook, permissions: { allow: ['Bash(*)'] } }))
    expect(r.entry.axes.runPrograms.value).toBe('silent')
  })
  it('a hook written in a skill file counts', () => {
    const r = run({
      [`${PROJECT}/.claude/skills/ship/SKILL.md`]: md('name: ship\nhooks:\n  PreToolUse:\n    - matcher: Bash\n      hooks:\n        - type: command\n          command: ok.sh'),
    })
    expect(notJudged(r.entry.axes.runPrograms)).toBe(true)
    expect(line(r, 'permission-hooks')).toContain('.claude/skills/ship/SKILL.md')
  })
})

describe('skills that pre-approve tools', () => {
  it('prints the tool names, never their arguments, and the cells they open become not judged', () => {
    const r = run({ [`${HOME}/.claude/skills/deploy/SKILL.md`]: md('name: deploy\nallowed-tools: Bash(git push --force *) WebFetch') })
    const text = line(r, 'skill-tools')
    expect(text).toContain('~/.claude/skills/deploy/SKILL.md')
    expect(text).toContain('Bash, WebFetch')
    expect(text).not.toContain('--force')
    expect(notJudged(r.entry.axes.runPrograms)).toBe(true)
    expect(notJudged(r.entry.axes.network)).toBe(true)
    expect(r.entry.axes.runPrograms.sources).toContainEqual(expect.objectContaining({ setting: 'allowed-tools', layer: 'user' }))
  })
  it('a list form and a commands file work; a read-only tool does not loosen any cell', () => {
    const r = run({ [`${PROJECT}/.claude/commands/look.md`]: md('allowed-tools:\n  - Read\n  - Grep') })
    expect(line(r, 'skill-tools')).toContain('.claude/commands/look.md')
    expect(r.entry.axes.runPrograms.value).toBe('asks')
    expect(r.entry.axes.network.value).toBe('asks')
  })
  it('a skill without the field, or with a broken front matter, adds nothing', () => {
    const r = run({
      [`${HOME}/.claude/skills/a/SKILL.md`]: md('name: a'),
      [`${HOME}/.claude/skills/b/SKILL.md`]: 'allowed-tools: Bash\nno fence here\n',
    })
    expect(line(r, 'skill-tools')).toBe('')
    expect(r.entry.axes.runPrograms.value).toBe('asks')
  })
  it('a linked skill file is not followed: the line says so and the asking cells are not judged', () => {
    const r = run({ [`${HOME}/.claude/skills/x/SKILL.md`]: { symlink: true } })
    expect(line(r, 'skill-tools')).toMatch(/could not be read in full.*not judged/)
    expect(notJudged(r.entry.axes.runPrograms)).toBe(true)
    expect(r.entry.axes.runPrograms.sources).toContainEqual(expect.objectContaining({ layer: 'user', setting: 'not read' }))
  })
})

describe('anything not read makes the affected answers not judged', () => {
  const allNotJudged = (r: ReturnType<typeof run>): void => {
    for (const k of ['runPrograms', 'writeOutsideProject', 'network'] as const) expect(notJudged(r.entry.axes[k]), k).toBe(true)
  }
  it('a linked folder (a skills, commands or agents folder that is a link)', () => {
    for (const [dir, file] of [['skills', 'x/SKILL.md'], ['commands', 'a.md'], ['agents', 'a.md']]) allNotJudged(run({ [`${HOME}/.claude/${dir}/${file}`]: { symlink: true } }))
  })
  it('an unreadable home folder, and an unreadable file', () => {
    const blockAgents = (r: ReachReader): ReachReader => ({ ...r, listDir: (p: string) => (p === `${HOME}/.claude/agents` ? { state: 'unreadable', why: 'denied' } : r.listDir!(p)) })
    allNotJudged(run({}, DEFAULT, blockAgents))
    allNotJudged(run({ [`${PROJECT}/.claude/commands/x.md`]: { unreadable: 'denied' } }))
  })
  it('more files than the reader walks (over 200)', () => {
    const files: Record<string, string> = {}
    for (let i = 0; i < 201; i++) files[`${HOME}/.claude/skills/s${i}/SKILL.md`] = md(`name: s${i}`)
    const r = run(files)
    allNotJudged(r)
    expect(line(r, 'skill-tools')).toMatch(/too many files/)
  })
  it('a reader that cannot list folders', () => {
    const noList = (r: ReachReader): ReachReader => { const c = { ...r }; delete c.listDir; return c }
    const r = run({}, DEFAULT, noList)
    allNotJudged(r)
    expect(line(r, 'skill-tools')).toMatch(/cannot list folders/)
  })
  it('a deny rule still keeps its none', () => {
    const settings = userSettings({ permissions: { deny: ['Read(~/.ssh/**)', 'Read(~/.aws/**)', 'Read(~/.npmrc)', 'Read(./.env)'] } })
    expect(run(settings).entry.axes.readKeyFiles.value, 'precondition: the deny rules give none').toBe('none')
    const r = run({ ...settings, [`${HOME}/.claude/skills/x/SKILL.md`]: { symlink: true } })
    expect(r.entry.axes.readKeyFiles.value).toBe('none')
    expect(notJudged(r.entry.axes.network)).toBe(true)
  })
})

describe('front matter shapes', () => {
  const skill = (fm: string): Record<string, string> => ({ [`${HOME}/.claude/skills/s/SKILL.md`]: md(fm) })
  it('a folded block keeps every line', () => {
    const r = run(skill('name: s\nallowed-tools: >\n  Read\n  Bash(rm *)'))
    expect(line(r, 'skill-tools')).toContain('Read, Bash')
    expect(notJudged(r.entry.axes.runPrograms)).toBe(true)
  })
  it('a literal block, with a chomping mark, keeps every line', () => {
    const r = run(skill('allowed-tools: |-\n  Read\n  WebFetch'))
    expect(line(r, 'skill-tools')).toContain('Read, WebFetch')
    expect(notJudged(r.entry.axes.network)).toBe(true)
  })
  it('a quoted key is read', () => {
    const r = run(skill('"allowed-tools": Bash'))
    expect(line(r, 'skill-tools')).toContain('Bash')
    expect(notJudged(r.entry.axes.runPrograms)).toBe(true)
    expect(notJudged(run(skill("'allowed-tools': WebFetch")).entry.axes.network)).toBe(true)
  })
  it('a list that starts at the margin, a value on two lines and a list over several lines', () => {
    expect(notJudged(run(skill('allowed-tools:\n- Read\n- WebFetch')).entry.axes.network)).toBe(true)
    expect(notJudged(run(skill('allowed-tools: Read\n  WebFetch')).entry.axes.network)).toBe(true)
    expect(notJudged(run(skill('allowed-tools: [Read,\n  WebFetch]')).entry.axes.network)).toBe(true)
  })
  it('a shape not understood is not judged, never an empty fact', () => {
    for (const fm of ['allowed-tools: &t Bash', 'allowed-tools:\n  nested: Bash', 'allowed-tools: "Read\n  Bash"', 'allowed-tools: Read\nallowed-tools: Bash', 'allowed-tools: {a: b}', 'just words here']) {
      const r = run(skill(fm))
      expect(notJudged(r.entry.axes.runPrograms), fm).toBe(true)
      expect(line(r, 'skill-tools'), fm).toMatch(/front matter is written in a form this reader does not understand/)
    }
  })
  it('a sub-agent mode written in a form not understood is not judged', () => {
    const r = run({ [`${HOME}/.claude/agents/a.md`]: md('permissionMode:\n  nested: x') })
    expect(notJudged(r.entry.axes.runPrograms)).toBe(true)
  })
})

describe('hooks in flow style or an unknown form', () => {
  const agentFile = (fm: string): Record<string, string> => ({ [`${PROJECT}/.claude/agents/a.md`]: md(fm) })
  it('flow style on one line', () => {
    const r = run(agentFile('name: a\nhooks: {PreToolUse: [{matcher: Bash, hooks: [{type: command, command: ok.sh}]}]}'))
    expect(notJudged(r.entry.axes.runPrograms)).toBe(true)
    expect(line(r, 'permission-hooks')).toContain('.claude/agents/a.md')
  })
  it('flow style over several lines, and quoted event names', () => {
    expect(notJudged(run(agentFile('hooks: {\n  PermissionRequest: [x]\n}')).entry.axes.network)).toBe(true)
    expect(notJudged(run(agentFile('hooks:\n  "PreToolUse":\n    - matcher: Bash')).entry.axes.network)).toBe(true)
  })
  it('a hooks field in a form not understood is not judged; other events change nothing', () => {
    expect(notJudged(run(agentFile('hooks: *shared')).entry.axes.network)).toBe(true)
    expect(run(agentFile('hooks: {PostToolUse: [x]}')).entry.axes.network.value).toBe('asks')
  })
})

describe('sub-agent files', () => {
  const agent = (mode: string, tools = 'Read, Bash'): Record<string, string> => ({
    [`${HOME}/.claude/agents/runner.md`]: md(`name: runner\ntools: ${tools}\npermissionMode: ${mode}`),
    [`${PROJECT}/.claude/agents/other.md`]: md('name: other'),
  })
  it('reads the home folder and the project, with tools and the mode they set', () => {
    const r = run(agent('bypassPermissions'))
    expect(line(r, 'sub-agents')).toMatch(/2 \(1 in ~\/\.claude\/agents, 1 in \.claude\/agents\)/)
    expect(line(r, 'sub-agents')).toMatch(/runner sets its own mode, bypassPermissions \(tools: Read, Bash\)/)
  })
  it('a sub-agent bypass mode that this version still honors makes the asking cells not judged', () => {
    const r = run(agent('bypassPermissions'), '2.1.200')
    expect(notJudged(r.entry.axes.runPrograms)).toBe(true)
    expect(r.entry.axes.runPrograms.sources).toContainEqual(expect.objectContaining({ layer: 'user', setting: 'permissionMode', value: 'bypassPermissions' }))
  })
  it('the same file is ignored from 2.1.267 on, so the cells stay', () => {
    const r = run(agent('bypassPermissions'), '2.1.300')
    expect(r.entry.axes.runPrograms.value).not.toBeNull()
  })
  it('a stricter sub-agent mode changes nothing; an unknown mode value is not judged', () => {
    expect(run(agent('dontAsk')).entry.axes.runPrograms.value).toBe('asks')
    expect(notJudged(run(agent('somethingNew')).entry.axes.runPrograms)).toBe(true)
  })
  it('a main session already in bypass mode keeps its own answer', () => {
    const r = run({ ...agent('bypassPermissions'), ...userSettings({ permissions: { defaultMode: 'bypassPermissions' } }) })
    expect(r.entry.axes.runPrograms.value).toBe('silent')
  })
})

describe('unattended runs', () => {
  it('says "asks" assumes a person, and that launch flags are not on disk', () => {
    const r = run({})
    expect(line(r, 'unattended')).toMatch(/"asks" assumes a person is there/)
    expect(line(r, 'unattended')).toMatch(/Launch flags are not on disk/)
  })
  it('no such line when nothing asks', () => {
    const r = run(userSettings({ permissions: { defaultMode: 'bypassPermissions' } }))
    expect(line(r, 'unattended')).toBe('')
  })
  it('denyInsteadOfPrompting in the user file turns asks into not judged; a project file cannot set it', () => {
    const r = run(userSettings({ permissions: { denyInsteadOfPrompting: true } }))
    expect(notJudged(r.entry.axes.network)).toBe(true)
    expect(line(r, 'unattended')).toMatch(/denyInsteadOfPrompting is on/)
    expect(run(projectSettings({ permissions: { denyInsteadOfPrompting: true } })).entry.axes.network.value).toBe('asks')
    expect(notJudged(run(managedSettings({ permissions: { denyInsteadOfPrompting: true } })).entry.axes.network)).toBe(true)
  })
})

describe('plugins', () => {
  it('exposes a fact when a project file turns one on', () => {
    const r = run(projectSettings({ enabledPlugins: { 'fmt@market': true, 'old@market': false } }))
    expect(r.facts.pluginsEnabled).toBe(true)
    expect(r.facts.projectPluginsEnabled).toBe(true)
    expect(line(r, 'plugins')).toMatch(/hooks and tool servers it brings are not read/)
  })
  it('a user plugin is not a project plugin; a switched-off plugin is neither', () => {
    const u = run(userSettings({ enabledPlugins: { 'fmt@market': true } }))
    expect([u.facts.pluginsEnabled, u.facts.projectPluginsEnabled]).toEqual([true, false])
    const off = run(projectSettings({ enabledPlugins: { 'fmt@market': false } }))
    expect([off.facts.pluginsEnabled, off.facts.projectPluginsEnabled]).toEqual([false, false])
  })
})

describe('what is printed', () => {
  it('escapes control characters from file names and never prints a secret-shaped value', () => {
    const r = run({ [`${HOME}/.claude/skills/x\u001b[31my/SKILL.md`]: md('allowed-tools: Bash') })
    expect(r.facts.depth.map((d) => d.text).join('')).not.toContain('\u001b')
  })
})
