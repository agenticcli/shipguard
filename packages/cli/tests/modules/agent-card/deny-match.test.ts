/**
 * The shared deny matcher: one table of what it understands, and "unclear" for everything else. Both callers (the doors check
 * and the setup lock check) read "unclear" as "not judged".
 */
import { describe, expect, it } from 'vitest'
import { allowCoversWrite, denyCoversFile, denyCoversShell, denyCoversWrite, slashAnchor } from '../../../src/modules/agent-card/deny-match.js'

const ROOT = '/work/app'
const HOME = '/home/me'
const LOCK = '/home/me/.config/shipguard/agent.lock.json'

type Row = [name: string, rule: string, layer: string, target: string, want: 'yes' | 'no' | 'unclear']
const outside = (rule: string, layer: string, target: string, platform: NodeJS.Platform = 'linux') =>
  denyCoversFile([{ rule, layer }], { abs: target, projectRoot: ROOT, home: HOME }, platform)

describe('slashAnchor', () => {
  it.each([
    ['//a/b', 'project', 'absolute'],
    ['/a/b', 'project', 'project'],
    ['/a/b', 'project-local', 'project'],
    ['/a/b', 'user', 'user'],
    ['/a/b', 'managed', 'unplaced'],
    ['/a/b', 'something-new', 'unplaced'],
    ['a/b', 'project', 'relative'],
    ['~/a', 'user', 'relative'],
  ])('%s in %s reads as %s', (spec, layer, want) => {
    expect(slashAnchor(spec, layer)).toBe(want)
  })
})

describe('denyCoversFile: a file outside the project', () => {
  const rows: Row[] = [
    // tool name: only Edit closes a file write
    ['Edit with // path', 'Edit(//home/me/.config/shipguard/agent.lock.json)', 'managed', LOCK, 'yes'],
    ['Write with // path matches nothing', 'Write(//home/me/.config/shipguard/**)', 'managed', LOCK, 'no'],
    ['MultiEdit with path matches nothing', 'MultiEdit(//home/me/.config/shipguard/**)', 'user', LOCK, 'no'],
    ['NotebookEdit with path matches nothing', 'NotebookEdit(//home/me/.config/shipguard/**)', 'user', LOCK, 'no'],
    ['Read does not close a write', 'Read(//home/me/.config/shipguard/**)', 'user', LOCK, 'no'],
    ['Bash naming the folder does not close a write', 'Bash(cat /home/me/.config/shipguard/x)', 'user', LOCK, 'no'],
    ['an unknown tool is not read', 'Frobnicate(//home/me/.config/shipguard/**)', 'user', LOCK, 'no'],
    ['bare Edit closes every file', 'Edit', 'managed', LOCK, 'yes'],
    ['Edit(*) closes every file', 'Edit(*)', 'unplaced', LOCK, 'yes'],
    ['Edit(**) closes every file', 'Edit(**)', 'user', LOCK, 'yes'],
    ['bare Write does not close Edit', 'Write', 'user', LOCK, 'no'],
    // path form by layer
    ['// is absolute in any layer', 'Edit(//home/me/.config/shipguard/**)', 'managed', LOCK, 'yes'],
    ['~/ is absolute in any layer', 'Edit(~/.config/shipguard/**)', 'project', LOCK, 'yes'],
    ['~/ on its own', 'Edit(~/.config/shipguard)', 'user', LOCK, 'yes'],
    ['single slash in user settings starts at the user settings folder, so it misses a folder elsewhere', 'Edit(/home/me/.config/shipguard/**)', 'user', LOCK, 'no'],
    ['single slash in managed settings has no place', 'Edit(/home/me/.config/shipguard/**)', 'managed', LOCK, 'unclear'],
    ['single slash with no layer has no place', 'Edit(/home/me/.config/shipguard/**)', 'unplaced', LOCK, 'unclear'],
    ['single slash in project settings starts at the project folder, so it misses a folder elsewhere', 'Edit(/home/me/.config/shipguard/**)', 'project', LOCK, 'no'],
    ['single slash in user settings reaches the user settings folder', 'Edit(/shared/**)', 'user', '/home/me/.claude/shared/x', 'yes'],
    ['relative form is not placed outside the project', 'Edit(.config/shipguard/**)', 'project', LOCK, 'unclear'],
    ['.. is not read', 'Edit(//home/me/../me/.config/shipguard/**)', 'managed', LOCK, 'unclear'],
    ['a drive letter is not read', 'Edit(c:/Users/me/**)', 'managed', 'c:/Users/me/x', 'unclear'],
    ['a backslash is not read', 'Edit(//home\\me\\**)', 'managed', LOCK, 'unclear'],
    // forms
    ['a sibling folder with a longer name is not covered', 'Edit(//home/me/.config/shipguard-other/**)', 'managed', LOCK, 'no'],
    ['a folder above, recursive', 'Edit(//home/me/.config/**)', 'managed', LOCK, 'yes'],
    ['the folder itself covers what is under it', 'Edit(//home/me/.config/shipguard)', 'managed', LOCK, 'yes'],
    ['folder/* covers the files directly in it', 'Edit(//home/me/.config/shipguard/*)', 'managed', LOCK, 'yes'],
    ['folder/* does not reach deeper', 'Edit(//home/me/.config/*)', 'managed', LOCK, 'no'],
    ['another file in the same folder', 'Edit(//home/me/.config/shipguard/agent.lock.key)', 'managed', LOCK, 'no'],
    ['a glob that is not parsed', 'Edit(//home/me/.config/shi*/agent.lock.json)', 'managed', LOCK, 'unclear'],
    ['a brace glob that is not parsed', 'Edit(//home/me/.config/{shipguard,x}/**)', 'managed', LOCK, 'unclear'],
    // carve-outs
    ['a ! rule alone closes nothing', 'Edit(!//home/me/.config/shipguard/**)', 'managed', LOCK, 'no'],
  ]
  it.each(rows)('%s', (_name, rule, layer, target, want) => {
    expect(outside(rule, layer, target)).toBe(want)
  })

  it('"~/" cannot be placed without a home folder', () => {
    expect(denyCoversFile([{ rule: 'Edit(~/.config/**)', layer: 'user' }], { abs: LOCK, projectRoot: ROOT, home: null }, 'linux')).toBe('unclear')
  })

  it('a project single-slash rule cannot be placed without a project folder', () => {
    expect(denyCoversFile([{ rule: 'Edit(/x/**)', layer: 'project' }], { abs: LOCK, projectRoot: null, home: HOME }, 'linux')).toBe('unclear')
  })

  it('a project single-slash rule lands on a folder inside the project', () => {
    const t = { abs: '/work/app/.cfg/shipguard/agent.lock.json', projectRoot: ROOT, home: HOME }
    expect(denyCoversFile([{ rule: 'Edit(/.cfg/shipguard/**)', layer: 'project' }], t, 'linux')).toBe('yes')
    expect(denyCoversFile([{ rule: 'Edit(/.cfg/shipguard/**)', layer: 'user' }], t, 'linux')).toBe('no')
    expect(denyCoversFile([{ rule: 'Edit(/.cfg/shipguard/**)', layer: 'managed' }], t, 'linux')).toBe('unclear')
  })

  it('a ! carve-out in the same layer that could reopen the file makes it unclear; another layer does not', () => {
    const rules = (carveLayer: string) => [
      { rule: 'Edit(//home/me/.config/**)', layer: 'managed' },
      { rule: 'Edit(!//home/me/.config/shipguard/**)', layer: carveLayer },
    ]
    const t = { abs: LOCK, projectRoot: ROOT, home: HOME }
    expect(denyCoversFile(rules('managed'), t, 'linux')).toBe('unclear')
    expect(denyCoversFile(rules('user'), t, 'linux')).toBe('yes')
  })

  it('letter case: exact on Linux; elsewhere a rule that names letters is not trusted to close the file', () => {
    const rule = 'Edit(//home/me/.config/shipguard/**)'
    expect(outside(rule, 'managed', LOCK, 'linux')).toBe('yes')
    expect(outside(rule, 'managed', LOCK, 'darwin')).toBe('unclear')
    expect(outside(rule, 'managed', LOCK, 'win32')).toBe('unclear')
    expect(outside('Edit', 'managed', LOCK, 'darwin')).toBe('yes')
    expect(outside('Edit(//Home/Me/.config/shipguard/**)', 'managed', LOCK, 'linux')).toBe('no')
  })
})

describe('denyCoversWrite and allowCoversWrite: a file inside the project', () => {
  const deny = (rule: string, layer: string, path: string, platform: NodeJS.Platform = 'linux') => denyCoversWrite([{ rule, layer }], path, ROOT, platform)
  it.each([
    ['plain file', 'Edit(.claude/settings.json)', 'project', '.claude/settings.json', 'yes'],
    ['a folder covers what is under it', 'Edit(.claude)', 'project', '.claude/settings.json', 'yes'],
    ['folder/**', 'Edit(.claude/**)', 'project', '.claude/settings.json', 'yes'],
    ['another file', 'Edit(.claude/other.json)', 'project', '.claude/settings.json', 'no'],
    ['a bare name at any depth', 'Edit(settings.json)', 'project', '.claude/settings.json', 'yes'],
    ['single slash in project settings starts at the project', 'Edit(/.claude/**)', 'project', '.claude/settings.json', 'yes'],
    ['single slash in user settings never reaches the project', 'Edit(/.claude/**)', 'user', '.claude/settings.json', 'no'],
    ['single slash in managed settings is not placed', 'Edit(/.claude/**)', 'managed', '.claude/settings.json', 'unclear'],
    ['// inside the project', 'Edit(//work/app/.claude/**)', 'managed', '.claude/settings.json', 'yes'],
    ['// elsewhere, a plain path', 'Edit(//other/.claude/settings.json)', 'managed', '.claude/settings.json', 'no'],
    ['// elsewhere, a glob is not placed against the project', 'Edit(//other/.claude/**)', 'managed', '.claude/settings.json', 'unclear'],
    ['a glob that is not parsed', 'Edit(.claude/*.json)', 'project', '.claude/settings.json', 'unclear'],
    ['Write with a path matches nothing', 'Write(.claude/**)', 'project', '.claude/settings.json', 'no'],
    ['bare Edit', 'Edit', 'managed', '.claude/settings.json', 'yes'],
  ] as Row[])('deny: %s', (_n, rule, layer, path, want) => {
    expect(deny(rule, layer, path)).toBe(want)
  })

  it('the same answers whether the caller gives the path from the project or the whole path', () => {
    const rules = [{ rule: 'Edit(.claude/**)', layer: 'project' }]
    expect(denyCoversFile(rules, { abs: '/work/app/.claude/settings.json', projectRoot: ROOT }, 'linux')).toBe(deny('Edit(.claude/**)', 'project', '.claude/settings.json'))
  })

  it('allow rules fold letter case and a write tool by name alone allows the write', () => {
    const rule = (r: string, layer = 'project') => [{ rule: r, layer, effective: true }]
    expect(allowCoversWrite(rule('Edit(.CLAUDE/**)'), '.claude/settings.json', ROOT).covers).toBe('yes')
    expect(allowCoversWrite(rule('Write'), '.claude/settings.json', ROOT).covers).toBe('yes')
    expect(allowCoversWrite(rule('Write(.claude/**)'), '.claude/settings.json', ROOT).covers).toBe('no')
    expect(allowCoversWrite(rule('Edit(/.claude/**)', 'managed'), '.claude/settings.json', ROOT).covers).toBe('unclear')
    expect(allowCoversWrite([{ rule: 'Edit', layer: 'project', effective: false }], '.claude/settings.json', ROOT).covers).toBe('no')
  })
})

describe('denyCoversShell', () => {
  const d = (...rules: string[]) => rules.map((rule) => ({ rule, layer: 'user' }))
  it('needs Bash, and PowerShell too where that tool may be on', () => {
    expect(denyCoversShell(d(), false, 'linux')).toBe(false)
    expect(denyCoversShell(d('Bash'), false, 'linux')).toBe(true)
    expect(denyCoversShell(d('Bash'), true, 'linux')).toBe(false)
    expect(denyCoversShell(d('Bash'), false, 'win32')).toBe(false)
    expect(denyCoversShell(d('Bash'), false, undefined)).toBe(false)
    expect(denyCoversShell(d('Bash', 'PowerShell'), true, 'win32')).toBe(true)
    expect(denyCoversShell(d('Bash(npm test)'), false, 'linux')).toBe(false)
  })
})
