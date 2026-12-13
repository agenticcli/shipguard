/**
 * The "found" fact: counts by kind and place, from planted fixtures. Without a yes the home folder is not opened and its counts
 * are "not read", never zero.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { foundLines } from '../../../src/modules/agent-card/found.js'
import { gatherReach } from '../../../src/modules/agent-card/reach-input.js'
import { buildReport } from '../../../src/modules/report/index.js'
import { REASON } from '../../../src/modules/report/constants.js'

let root: string
let home: string
let proj: string
const group = (command: string) => ({ matcher: 'Bash', hooks: [{ type: 'command', command }] })
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'found-'))
  home = join(root, 'home')
  proj = join(root, 'proj')
  for (const d of [`${proj}/.claude/skills/one`, `${proj}/.claude/skills/two`, `${proj}/.claude/agents`, `${home}/.claude/skills/three`, `${home}/.claude/agents`, `${home}/.codex`]) {
    mkdirSync(d, { recursive: true })
  }
  writeFileSync(join(proj, '.claude', 'agents', 'a.md'), 'x')
  writeFileSync(join(proj, '.claude', 'agents', 'note.txt'), 'x')
  writeFileSync(join(home, '.claude', 'agents', 'b.md'), 'x')
  writeFileSync(join(home, '.claude', 'agents', 'c.md'), 'x')
  writeFileSync(join(proj, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'p@m': true, 'q@m': false }, hooks: { Stop: [group('echo a')] } }))
  writeFileSync(join(proj, '.mcp.json'), JSON.stringify({ mcpServers: { one: { command: 'node', args: ['a.js'] } } }))
  writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ enabledPlugins: { 'r@m': true }, hooks: { Stop: [group('echo b')] } }))
  writeFileSync(join(home, '.claude.json'), JSON.stringify({ mcpServers: { two: { command: 'node', args: ['b.js'] }, three: { command: 'node', args: ['c.js'] } } }))
  writeFileSync(join(home, '.codex', 'config.toml'), '[[hooks.PreToolUse]]\nmatcher = "Bash"\n[[hooks.PreToolUse.hooks]]\ntype = "command"\ncommand = "echo c"\n')
  writeFileSync(join(proj, '.env'), 'X=1\n')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const row = (rows: readonly { kind: string }[] | undefined, kind: string) => rows?.find((r) => r.kind === kind)

describe('found counts', () => {
  it('with a yes: project and home counts by kind', async () => {
    const g = await gatherReach({ projectDir: proj, homeDir: home, consent: async () => true })
    const f = g.report.localFacts.found
    expect(row(f, 'tool servers')).toMatchObject({ project: 1, user: 2, local: 0 })
    expect(row(f, 'hooks')).toMatchObject({ project: 1, user: 2 })
    expect(row(f, 'skills')).toMatchObject({ project: 2, user: 1 })
    expect(row(f, 'plugins')).toMatchObject({ project: 1, user: 1 })
    expect(row(f, 'sub-agent files')).toMatchObject({ project: 1, user: 2 })
    expect(row(f, 'key files')).toMatchObject({ project: 1 })
    expect(foundLines(f ?? []).join('\n')).toContain('tool servers: 1 in project, 2 user')
  })

  it('without a yes: the home counts are not read (never zero) and nothing in the home is listed', async () => {
    const g = await gatherReach({ projectDir: proj, homeDir: home, consent: async () => false })
    const f = g.report.localFacts.found
    expect(row(f, 'tool servers')).toMatchObject({ project: 1, user: null })
    expect(row(f, 'skills')).toMatchObject({ project: 2, user: null })
    expect(row(f, 'key files')?.user).toBeNull()
    expect(foundLines(f ?? []).join('\n')).toContain('Home folder not read')
  })

  it('an empty project says so plainly', async () => {
    const rows = ['tool servers', 'hooks', 'skills', 'plugins', 'sub-agent files', 'key files'].map((kind) => ({ kind: kind as 'hooks', project: 0, user: 0 }))
    expect(foundLines(rows).join('\n')).toContain('nothing found')
  })

  it('the servers and hooks area always carries the one fixed not-checked line', async () => {
    const g = await gatherReach({ projectDir: proj, homeDir: home, consent: async () => true })
    const r = buildReport({ tier: 'free', localFacts: g.report.localFacts, doors: g.report.doors, keyFiles: g.report.keyFiles, changes: null, rows: null })
    const a = r.dimensions.find((x) => x.id === 'servers')!
    expect(a.notChecked.filter((n) => n.reason === REASON.pluginPartsNotRead)).toHaveLength(1)
  })
})
