import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildLock, checkSetup, detectChanges, lockPath, lockRewriteLine, readLock, renderLines, writeLock } from '../../src/modules/change-guard/index.js'
import type { ChangeReport, SetupFacts } from '../../src/modules/change-guard/index.js'
import { baseFacts, claude, codex, edit, server, sha } from '../helpers/setup-facts.js'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sg-lock-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const approve = (facts: SetupFacts, at = '2026-12-14T10:00:00.000Z'): void => {
  expect(writeLock(buildLock(facts, at, '0.0.0'), dir).ok).toBe(true)
}
const report = (facts: SetupFacts): ChangeReport => {
  const read = readLock(dir)
  if (read.state !== 'ok') throw new Error(`lock ${read.state}`)
  return detectChanges(read.lock, facts)
}
const lines = (facts: SetupFacts): string => renderLines(checkSetup(facts, { dir }), new Date('2026-12-15T00:00:00Z')).join('\n')

describe('lock file', () => {
  it('is written at mode 600 in a 700 folder, and reads back', () => {
    const sub = join(dir, 'cfg')
    expect(writeLock(buildLock(baseFacts(), '2026-12-14T10:00:00.000Z', '0.0.0'), sub).ok).toBe(true)
    expect(statSync(lockPath(sub)).mode & 0o777).toBe(0o600)
    expect(statSync(sub).mode & 0o777).toBe(0o700)
    expect(readLock(sub).state).toBe('ok')
  })

  it('gives the same bytes for the same facts, whatever the order of the lists', () => {
    const a = baseFacts()
    const b = edit(a, (c) => {
      c.allowRules.reverse()
      c.settings = Object.fromEntries(Object.entries(c.settings).reverse())
    })
    expect(JSON.stringify(buildLock(a, 't', 'v'))).toBe(JSON.stringify(buildLock(b, 't', 'v')))
  })

  it('stores a hash of each always-allow rule, never its text (a rule can carry a typed token)', () => {
    const facts = edit(baseFacts(), (c) => c.allowRules.push({ rule: 'Bash(curl -H "Authorization: Bearer fake-token-1234" *)', runsAnything: true, scope: 'user' }))
    approve(facts)
    const text = readFileSync(lockPath(dir), 'utf8')
    expect(text).not.toContain('fake-token-1234')
    expect(text).not.toContain('Read(*)')
    expect(readLock(dir).state).toBe('ok')
    expect(checkSetup(facts, { dir }).state).toBe('quiet')
  })

  it('stores a hash of each deny rule and each skill allowed-tools rule, never the text', () => {
    const facts = edit(baseFacts(), (c) => {
      c.denyRules.push('Read(/home/someone/secret-project/**)')
      const s = c.skills[0]
      if (s) s.allowedTools.push({ rule: 'Bash(curl https://internal.example.test/*)', runsAnything: false })
    })
    approve(facts)
    const text = readFileSync(lockPath(dir), 'utf8')
    expect(text).not.toContain('secret-project')
    expect(text).not.toContain('internal.example.test')
    expect(text).not.toContain('Bash(git *)')
    expect(text).not.toContain('Bash(rm')
    expect(checkSetup(facts, { dir }).state).toBe('quiet')
  })

  it('a removed always-allow rule is a quiet line that names no text', () => {
    approve(edit(baseFacts(), (c) => c.allowRules.push({ rule: 'Bash(ls)', runsAnything: false, scope: 'user' })))
    const r = report(baseFacts())
    expect(r.quiet.items[0]?.text).toBe('an always-allow rule was removed')
  })

  it('holds names and hashes only: a secret value smuggled into the facts never reaches the file', () => {
    const facts = edit(baseFacts(), (c) => {
      c.servers = [server({ secrets: [{ name: 'GITHUB_TOKEN', form: 'literal', value: 'fake-token-value-0000' } as never] })]
    })
    approve(facts)
    const text = readFileSync(lockPath(dir), 'utf8')
    expect(text).not.toContain('fake-token-value-0000')
    expect(text).toContain('GITHUB_TOKEN:literal')
  })
})

describe('lock that cannot be trusted is never "all quiet"', () => {
  const never = (facts: SetupFacts, state: string): void => {
    expect(checkSetup(facts, { dir }).state).toBe(state)
    expect(lines(facts)).not.toContain('all quiet')
  }

  it('missing', () => never(baseFacts(), 'lock-missing'))

  it('hand edited', () => {
    approve(baseFacts())
    writeFileSync(lockPath(dir), readFileSync(lockPath(dir), 'utf8').replace('"runsAnything": false', '"runsAnything": true'), { mode: 0o600 })
    never(baseFacts(), 'lock-tampered')
  })

  it('garbage JSON, wrong layout, wrong hash', () => {
    approve(baseFacts())
    writeFileSync(lockPath(dir), '{not json', { mode: 0o600 })
    never(baseFacts(), 'lock-tampered')
    writeFileSync(lockPath(dir), '{"schema":"other"}', { mode: 0o600 })
    never(baseFacts(), 'lock-tampered')
    approve(baseFacts())
    const body = JSON.parse(readFileSync(lockPath(dir), 'utf8')) as Record<string, unknown>
    writeFileSync(lockPath(dir), JSON.stringify({ ...body, lockSha256: sha('0') }), { mode: 0o600 })
    never(baseFacts(), 'lock-tampered')
  })

  it('readable by others (mode 644)', () => {
    approve(baseFacts())
    chmodSync(lockPath(dir), 0o644)
    never(baseFacts(), 'lock-unreadable')
  })

  it('a symlink', () => {
    approve(baseFacts())
    const real = join(dir, 'real.json')
    writeFileSync(real, readFileSync(lockPath(dir), 'utf8'), { mode: 0o600 })
    unlinkSync(lockPath(dir))
    symlinkSync(real, lockPath(dir))
    never(baseFacts(), 'lock-unreadable')
  })

  it('says what is wrong and how to fix it', () => {
    expect(lines(baseFacts())).toContain('shipguard agents approve')
  })
})

describe('unchanged setup', () => {
  it('prints all quiet with the surface count and the approval date', () => {
    approve(baseFacts())
    const r = checkSetup(baseFacts(), { dir })
    expect(r.state).toBe('quiet')
    expect(lines(baseFacts())).toMatch(/^all quiet, \d+ surfaces, approved 14 Dec$/)
  })
})

describe('six lock sessions in a row', () => {
  it('1. approve writes the lock at mode 600', () => {
    approve(baseFacts())
    expect(statSync(lockPath(dir)).mode & 0o777).toBe(0o600)
  })

  it('2. a new always-allow Bash(node *) is a headline', () => {
    approve(baseFacts())
    const now = edit(baseFacts(), (c) => c.allowRules.push({ rule: 'Bash(node *)', runsAnything: true, scope: 'user' }))
    const r = report(now)
    expect(r.state).toBe('headlines')
    expect(r.headlines).toHaveLength(1)
    expect(r.headlines[0]).toMatchObject({ class: 'wider', new: 'Bash(node *)', old: null })
    expect(r.headlines[0]?.text).toBe('new always-allow: Bash(node *)')
  })

  it('3. Bash(npm test) and an instruction-file text edit: no headline, quiet count 2 (quiet-narrower, quiet-edit)', () => {
    approve(baseFacts())
    const now = edit(baseFacts(), (c) => {
      c.allowRules.push({ rule: 'Bash(npm test)', runsAnything: false, scope: 'user' })
      c.instructionFiles = [{ path: 'CLAUDE.md', sha256: sha('f') }]
    })
    const r = report(now)
    expect(r.headlines).toHaveLength(0)
    expect(r.quiet.count).toBe(2)
    expect(r.quiet.items.map((c) => c.class).sort()).toEqual(['quiet-edit', 'quiet-narrower'])
    expect(r.state).toBe('quiet-changes')
  })

  it('4. a fixed server version 1.2.0 to 1.2.1 is quiet (quiet-version)', () => {
    approve(baseFacts())
    const now = edit(baseFacts(), (c) => (c.servers = [server({ versionText: '1.2.1' })]))
    const r = report(now)
    expect(r.headlines).toHaveLength(0)
    expect(r.quiet.items.map((c) => c.class)).toEqual(['quiet-version'])
    expect(r.quiet.items[0]?.text).toBe('github server: version 1.2.0, now 1.2.1')
  })

  it('5. fixed to no version plus a new plugin hook = two headlines (new-way-to-run)', () => {
    approve(baseFacts())
    const now = edit(baseFacts(), (c) => {
      c.servers = [server({ versionText: null, pinned: 'floating' })]
      const p = c.plugins[0]
      if (p) {
        p.version = '1.5'
        p.hookSha256s = [sha('7')]
      }
    })
    const r = report(now)
    expect(r.headlines).toHaveLength(2)
    expect(r.headlines.every((h) => h.class === 'new-way-to-run')).toBe(true)
    expect(r.headlines.map((h) => h.text).sort()).toEqual([
      'github server: version 1.2.0, now none',
      'plugin acme-tools 1.4 to 1.5: adds a hook',
    ])
  })

  it('6. remove the rule and put it back before approving: no new line, the one headline stays, quiet count unchanged', () => {
    approve(baseFacts())
    const withNode = edit(baseFacts(), (c) => c.allowRules.push({ rule: 'Bash(node *)', runsAnything: true, scope: 'user' }))
    const first = report(withNode)
    const removed = edit(withNode, (c) => (c.allowRules = c.allowRules.filter((r) => r.rule !== 'Bash(node *)')))
    expect(checkSetup(removed, { dir }).state).toBe('quiet')
    const again = report(withNode)
    expect(again.headlines.map((h) => h.text)).toEqual(first.headlines.map((h) => h.text))
    expect(again.headlines).toHaveLength(1)
    expect(again.quiet.count).toBe(first.quiet.count)
  })
})

describe('every new way to run code is a headline (new-way-to-run)', () => {
  const cases: [string, (c: ReturnType<typeof claude>) => void][] = [
    ['a new local server', (c) => c.servers.push(server({ name: 'docs', pkg: 'mcp-remote', versionText: '0.1.15', shapeSha256: sha('1') }))],
    ['a changed server launch', (c) => (c.servers = [server({ shapeSha256: sha('3') })])],
    ['a new hook', (c) => c.hooks.push({ id: 'pre-0', scope: 'user', event: 'PreToolUse', commandSha256: sha('5'), fetchPipe: false })],
    ['a new plugin with a hook', (c) => c.plugins.push({ name: 'x', scope: 'user', version: '1', contentSha256: sha('6'), hookSha256s: [sha('6')] })],
    ['a new skill with a script', (c) => c.skills.push({ name: 'build', scope: 'user', scriptSha256: sha('8'), allowedTools: [] })],
    ['a skill script that changed', (c) => {
      const s = c.skills[0]
      if (s) s.scriptSha256 = sha('8')
    }],
  ]
  for (const [name, change] of cases) {
    it(name, () => {
      approve(baseFacts())
      const r = report(edit(baseFacts(), (c) => change(c)))
      expect(r.headlines.length, name).toBeGreaterThan(0)
      expect(r.headlines[0]?.class).toBe('new-way-to-run')
    })
  }

  it('a hook that gains download-and-run is a headline', () => {
    const base = edit(baseFacts(), (c) => c.hooks.push({ id: 'h', scope: 'user', event: 'Stop', commandSha256: sha('5'), fetchPipe: false }))
    approve(base)
    const r = report(edit(base, (c) => (c.hooks = [{ id: 'h', scope: 'user', event: 'Stop', commandSha256: sha('5'), fetchPipe: true }])))
    expect(r.headlines[0]?.class).toBe('new-way-to-run')
  })

  it('the new server line names the package and version', () => {
    approve(baseFacts())
    const r = report(edit(baseFacts(), (c) => c.servers.push(server({ name: 'docs', pkg: 'mcp-remote', versionText: '0.1.15', shapeSha256: sha('1'), secrets: [] }))))
    expect(r.headlines[0]?.text).toBe('new server docs: mcp-remote 0.1.15')
  })
})

describe('other headline classes', () => {
  it('a new secret handed to a server; a reference turned into a typed value', () => {
    approve(baseFacts())
    const r = report(edit(baseFacts(), (c) => (c.servers = [server({ secrets: [{ name: 'GITHUB_TOKEN', form: 'literal' }, { name: 'AWS_KEY', form: 'reference' }] })])))
    expect(r.headlines[0]?.class).toBe('new-secret')
    expect(r.headlines[0]?.text).toContain('AWS_KEY')
    expect(r.headlines[0]?.text).toContain('GITHUB_TOKEN')
  })

  it('a new network target: remote server, moved host', () => {
    const remote = server({ name: 'api', launchKind: 'http-remote', pkg: null, versionText: null, pinned: 'n/a', remoteHost: 'a.example.test', secrets: [] })
    const base = edit(baseFacts(), (c) => c.servers.push(remote))
    approve(base)
    expect(report(edit(base, (c) => c.servers.push(server({ name: 'b', launchKind: 'http-remote', pkg: null, versionText: null, pinned: 'n/a', remoteHost: 'b.example.test', secrets: [], shapeSha256: sha('1') })))).headlines[0]?.class).toBe('new-network')
    const moved = report(edit(base, (c) => (c.servers = c.servers.map((s) => (s.name === 'api' ? { ...s, remoteHost: 'c.example.test' } : s)))))
    expect(moved.headlines[0]).toMatchObject({ class: 'new-network', old: 'a.example.test', new: 'c.example.test' })
  })

  it('autonomy widened: auto-approve, deny rule removed, mode, sandbox network', () => {
    approve(baseFacts())
    expect(report(edit(baseFacts(), (c) => (c.servers = [server({ autoApprove: true })]))).headlines[0]?.class).toBe('wider')
    const noDeny = report(edit(baseFacts(), (c) => (c.denyRules = []))).headlines[0]
    expect(noDeny).toMatchObject({ class: 'wider', new: null, text: 'a deny rule was removed' })
    expect(report(edit(baseFacts(), (c) => (c.mode = 'bypassPermissions'))).headlines[0]?.class).toBe('wider')
    const net = report(edit(baseFacts(), (_c, x) => (x.settings['sandbox_workspace_write.network_access'] = true)))
    expect(net.headlines[0]).toMatchObject({ class: 'new-network', old: 'false', new: 'true' })
    expect(net.headlines[0]?.text).toBe('Codex sandbox: internet off, now on')
  })

  it('a skill allowed to run any command is a headline, with old and new values', () => {
    approve(baseFacts())
    const r = report(edit(baseFacts(), (c) => {
      const s = c.skills[0]
      if (s) s.allowedTools = [{ rule: 'Bash(*)', runsAnything: true }]
    }))
    expect(r.headlines[0]?.text).toBe('skill deploy: 1 limited rule, now any command')
  })

  it('the always-allow rule that now runs anything', () => {
    approve(baseFacts())
    const r = report(edit(baseFacts(), (c) => (c.allowRules = [{ rule: 'Read(*)', runsAnything: true, scope: 'user' }])))
    expect(r.headlines[0]?.class).toBe('wider')
  })

  it('a widened cell is a headline line with old and new', () => {
    approve(baseFacts())
    const now = edit(baseFacts(), (c) => (c.cells.runPrograms = { value: 'silent', judged: true, sandboxed: false }))
    const r = report(now)
    expect(r.state).toBe('headlines')
    expect(r.cellChanges[0]).toMatchObject({ text: 'Claude run code: asks, now silent', widened: true })
    expect(lines(now)).toContain('Claude run code: asks, now silent')
  })
})

describe('harmless edits roll into the quiet count', () => {
  const cases: [string, (c: ReturnType<typeof claude>, x: ReturnType<typeof codex>) => void, string][] = [
    ['a narrow allow rule', (c) => c.allowRules.push({ rule: 'Bash(ls)', runsAnything: false, scope: 'user' }), 'quiet-narrower'],
    ['a new deny rule', (c) => c.denyRules.push('Bash(curl *)'), 'quiet-narrower'],
    ['a skill rule added that stays narrow', (c) => c.skills[0]?.allowedTools.push({ rule: 'Bash(ls)', runsAnything: false }), 'quiet-narrower'],
    ['a removed allow rule', (c) => (c.allowRules = []), 'quiet-narrower'],
    ['a removed server', (c) => (c.servers = []), 'quiet-narrower'],
    ['an instruction file edit', (c) => (c.instructionFiles = [{ path: 'CLAUDE.md', sha256: sha('0') }]), 'quiet-edit'],
    ['a new instruction file', (c) => c.instructionFiles.push({ path: 'AGENTS.md', sha256: sha('0') }), 'quiet-edit'],
    ['a plugin version bump with no new code', (c) => {
      const p = c.plugins[0]
      if (p) {
        p.version = '1.5'
        p.contentSha256 = sha('0')
      }
    }, 'quiet-version'],
    ['the sandbox network turned off', (_c, x) => (x.settings['sandbox_workspace_write.network_access'] = false), ''],
    ['the mode narrowed', (c) => (c.mode = 'plan'), 'quiet-narrower'],
    ['an agent version bump', (c) => (c.version = '2.2.0'), 'quiet-version'],
  ]
  for (const [name, change, cls] of cases) {
    it(name, () => {
      approve(baseFacts())
      const r = report(edit(baseFacts(), (c, x) => change(c, x)))
      if (cls === '') return expect(r.state).toBe('quiet')
      expect(r.headlines, name).toHaveLength(0)
      expect(r.quiet.count).toBe(1)
      expect(r.quiet.items[0]?.class).toBe(cls)
      expect(r.state).toBe('quiet-changes')
    })
  }

  it('an unranked setting change is quiet', () => {
    const base = edit(baseFacts(), (c) => (c.settings = { theme: 'dark' }))
    approve(base)
    const r = report(edit(base, (c) => (c.settings = { theme: 'light' })))
    expect(r.quiet.items[0]).toMatchObject({ class: 'quiet-edit', old: 'dark', new: 'light' })
  })

  it('the quiet count is printed and the quiet details are in the report', () => {
    approve(baseFacts())
    const now = edit(baseFacts(), (c) => c.allowRules.push({ rule: 'Bash(ls)', runsAnything: false, scope: 'user' }))
    expect(lines(now)).toContain('1 quiet change')
    expect(lines(now)).not.toContain('all quiet')
  })
})

describe('named changes print old and new', () => {
  it('shows the panel lines for a whole drifted setup', () => {
    approve(baseFacts())
    const now = edit(baseFacts(), (c, x) => {
      c.servers = [server({ versionText: null, pinned: 'floating' }), server({ name: 'docs', pkg: 'mcp-remote', versionText: '0.1.15', shapeSha256: sha('1') })]
      const sk = c.skills[0]
      if (sk) sk.allowedTools = [{ rule: 'Bash(*)', runsAnything: true }]
      const p = c.plugins[0]
      if (p) {
        p.version = '1.5'
        p.hookSha256s = [sha('7')]
      }
      c.allowRules.push({ rule: 'Bash(node *)', runsAnything: true, scope: 'user' })
      x.settings['sandbox_workspace_write.network_access'] = true
      c.cells.runPrograms = { value: 'silent', judged: true, sandboxed: false }
    })
    const out = lines(now)
    expect(out).toContain('6 changes since you approved on 14 Dec')
    for (const l of [
      'github server: version 1.2.0, now none',
      'new server docs: mcp-remote 0.1.15',
      'skill deploy: 1 limited rule, now any command',
      'plugin acme-tools 1.4 to 1.5: adds a hook',
      'new always-allow: Bash(node *)',
      'Codex sandbox: internet off, now on',
      'Claude run code: asks, now silent',
      'Approve: shipguard agents approve',
    ]) expect(out, l).toContain(l)
    expect(out).toMatch(/\d+ other items unchanged/)
  })
})

describe('the rewrite line', () => {
  const REWRITE = 'an agent here can run programs or write outside the project without asking, so it could rewrite this lock'
  const cell = (value: 'none' | 'asks' | 'a model decides' | 'silent' | null, sandboxed = false) => ({ value, judged: value !== null, sandboxed })
  it('is said when an agent runs programs silently and unsandboxed', () => {
    const f = edit(baseFacts(), (c) => (c.cells.runPrograms = cell('silent')))
    expect(lockRewriteLine(f)).toBe(REWRITE)
  })
  it('is also said when "a model decides" runs programs, or writes outside the project are not asked', () => {
    expect(lockRewriteLine(edit(baseFacts(), (c) => (c.cells.runPrograms = cell('a model decides'))))).toBe(REWRITE)
    expect(lockRewriteLine(edit(baseFacts(), (c) => (c.cells.writeOutsideProject = cell('silent'))))).toBe(REWRITE)
    expect(lockRewriteLine(edit(baseFacts(), (c) => (c.cells.writeOutsideProject = cell('a model decides'))))).toBe(REWRITE)
  })
  it('is not said when asked, none, sandboxed or not judged', () => {
    expect(lockRewriteLine(baseFacts())).toBeNull()
    expect(lockRewriteLine(edit(baseFacts(), (c) => (c.cells.runPrograms = cell('silent', true))))).toBeNull()
    expect(lockRewriteLine(edit(baseFacts(), (c) => (c.cells.writeOutsideProject = cell('silent', true))))).toBeNull()
    expect(lockRewriteLine(edit(baseFacts(), (c) => (c.cells.runPrograms = cell(null))))).toBeNull()
    expect(lockRewriteLine(edit(baseFacts(), (c) => (c.cells.writeOutsideProject = cell('none'))))).toBeNull()
  })
})
