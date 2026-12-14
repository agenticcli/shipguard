import { createHash } from 'node:crypto'
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync, unlinkSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { approveSetup, checkSetup, detectChanges, loadSalt, lockPath, lockRewriteLine, projectIdOf, readLock, saltPath } from '../../src/modules/change-guard/index.js'
import { renderCheckLines } from '../../src/modules/agent-card/screen.js'
import type { ChangeReport, SetupFacts } from '../../src/modules/change-guard/index.js'
import { baseFacts, claude, codex, edit, server, sha } from '../helpers/setup-facts.js'

/** The check's lines at a width wide enough that no line wraps, so the texts can be compared whole. */
const renderLines = (r: Parameters<typeof renderCheckLines>[0], now?: Date): string[] => renderCheckLines(r, now, 10_000)

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sg-lock-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const approve = (facts: SetupFacts, at = '2026-12-14T10:00:00.000Z', where = dir): void => {
  expect(approveSetup(facts, at, '0.0.0', where).ok).toBe(true)
}
const report = (facts: SetupFacts): ChangeReport => {
  const read = readLock(dir)
  const key = loadSalt(dir)
  if (read.state !== 'ok' || !key.ok) throw new Error(`lock ${read.state}`)
  const baseline = read.lock.projects[projectIdOf(key.salt, facts)]
  if (baseline === undefined) throw new Error('project not approved')
  return detectChanges(baseline, facts, key.salt)
}
const lines = (facts: SetupFacts): string => renderLines(checkSetup(facts, { dir }), new Date('2026-12-15T00:00:00Z')).join('\n')

describe('lock file', () => {
  it('is written at mode 600 in a 700 folder, and reads back', () => {
    const sub = join(dir, 'cfg')
    approve(baseFacts(), '2026-12-14T10:00:00.000Z', sub)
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
    approve(a)
    const first = readFileSync(lockPath(dir), 'utf8')
    approve(b)
    expect(readFileSync(lockPath(dir), 'utf8')).toBe(first)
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

  it('a lock with an unknown layout number is not trusted and is not called older', () => {
    approve(baseFacts())
    const body = JSON.parse(readFileSync(lockPath(dir), 'utf8')) as Record<string, unknown>
    for (const schema of ['shipguard-agent-lock/0', 'shipguard-agent-lock/4', 'shipguard-agent-lock/99']) {
      writeFileSync(lockPath(dir), JSON.stringify({ ...body, schema }), { mode: 0o600 })
      expect(readLock(dir).state, schema).toBe('unknown-schema')
      expect(checkSetup(baseFacts(), { dir }).state, schema).toBe('lock-unknown')
      const out = lines(baseFacts())
      expect(out).toContain('layout this version of ShipGuard does not know')
      expect(out).toContain('approve again')
      expect(out).not.toContain('older version')
      expect(out).not.toContain('all quiet')
    }
    // Only the two earlier layouts read as older.
    for (const schema of ['shipguard-agent-lock/1', 'shipguard-agent-lock/2']) {
      writeFileSync(lockPath(dir), JSON.stringify({ ...body, schema }), { mode: 0o600 })
      expect(readLock(dir).state, schema).toBe('older')
    }
    // Approving again replaces an unknown layout.
    writeFileSync(lockPath(dir), JSON.stringify({ ...body, schema: 'shipguard-agent-lock/4' }), { mode: 0o600 })
    approve(baseFacts())
    expect(checkSetup(baseFacts(), { dir }).state).toBe('quiet')
  })

  it('an older lock gets its own plain line and still fails safe', () => {
    approve(baseFacts())
    const body = JSON.parse(readFileSync(lockPath(dir), 'utf8')) as Record<string, unknown>
    writeFileSync(lockPath(dir), JSON.stringify({ ...body, schema: 'shipguard-agent-lock/1' }), { mode: 0o600 })
    expect(checkSetup(baseFacts(), { dir }).state).toBe('lock-older')
    const out = lines(baseFacts())
    expect(out).toContain('older version of ShipGuard')
    expect(out).toContain('approve again')
    expect(out).not.toContain('changed outside ShipGuard')
    expect(out).not.toContain('all quiet')
    approve(baseFacts())
    expect(checkSetup(baseFacts(), { dir }).state).toBe('quiet')
  })

  it('a replaced key file says the key changed, not "no approved setup for this project yet"', () => {
    approve(baseFacts())
    writeFileSync(saltPath(dir), 'b'.repeat(64) + '\n', { mode: 0o600 })
    expect(checkSetup(baseFacts(), { dir }).state).toBe('key-changed')
    const out = lines(baseFacts())
    expect(out).toContain('key file beside the approved setup changed')
    expect(out).toContain('approve the setup again')
    expect(out).not.toContain('no approved setup for this project')
    expect(out).not.toContain('all quiet')
    // Approving again starts a lock that matches the key; the old, unreachable baselines are not carried over.
    approve(baseFacts())
    expect(checkSetup(baseFacts(), { dir }).state).toBe('quiet')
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

  it('3. Bash(ls) and an instruction-file text edit: no headline, quiet count 2 (quiet-narrower, quiet-edit)', () => {
    approve(baseFacts())
    const now = edit(baseFacts(), (c) => {
      c.allowRules.push({ rule: 'Bash(ls)', runsAnything: false, scope: 'user' })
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
    expect(out).toContain('7 changes since you approved on 14 Dec')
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
  const RUN = 'an agent here can run programs without asking, so it could rewrite this lock'
  const cell = (value: 'none' | 'asks' | 'a model decides' | 'silent' | null, sandboxed = false) => ({ value, judged: value !== null, sandboxed })
  it('is said when an agent runs programs silently and unsandboxed', () => {
    const f = edit(baseFacts(), (c) => (c.cells.runPrograms = cell('silent')))
    expect(lockRewriteLine(f)).toBe(RUN)
  })
  it('uses the cell\'s own word: "a model decides" is not "without asking"', () => {
    expect(lockRewriteLine(edit(baseFacts(), (c) => (c.cells.runPrograms = cell('a model decides'))))).toBe(
      'an agent here can run programs when its model decides, not you, so it could rewrite this lock',
    )
    expect(lockRewriteLine(edit(baseFacts(), (c) => (c.cells.writeOutsideProject = cell('silent'))))).toBe(
      'an agent here can write outside the project without asking, so it could rewrite this lock',
    )
    expect(lockRewriteLine(edit(baseFacts(), (c) => (c.cells.writeOutsideProject = cell('a model decides'))))).toBe(
      'an agent here can write outside the project when its model decides, not you, so it could rewrite this lock',
    )
  })
  it('names both actions and says "without asking" when any one of them is silent', () => {
    const f = edit(baseFacts(), (c) => {
      c.cells.runPrograms = cell('a model decides')
      c.cells.writeOutsideProject = cell('silent')
    })
    expect(lockRewriteLine(f)).toBe('an agent here can run programs or write outside the project without asking, so it could rewrite this lock')
  })
  it('is not said when asked, none, sandboxed or not judged', () => {
    expect(lockRewriteLine(baseFacts())).toBeNull()
    expect(lockRewriteLine(edit(baseFacts(), (c) => (c.cells.runPrograms = cell('silent', true))))).toBeNull()
    expect(lockRewriteLine(edit(baseFacts(), (c) => (c.cells.writeOutsideProject = cell('silent', true))))).toBeNull()
    expect(lockRewriteLine(edit(baseFacts(), (c) => (c.cells.runPrograms = cell(null))))).toBeNull()
    expect(lockRewriteLine(edit(baseFacts(), (c) => (c.cells.writeOutsideProject = cell('none'))))).toBeNull()
  })
  it('a deny rule that names the lock folder closes the write route, but not the run-programs route', () => {
    const deny = (c: ReturnType<typeof claude>): void => void c.denyRules.push('Edit(//home/me/.config/shipguard/**)')
    const writeOnly = edit(baseFacts(), (c) => {
      deny(c)
      c.cells.writeOutsideProject = cell('silent')
    })
    expect(lockRewriteLine(writeOnly, '/home/me/.config/shipguard')).toBeNull()
    const both = edit(baseFacts(), (c) => {
      deny(c)
      c.cells.writeOutsideProject = cell('silent')
      c.cells.runPrograms = cell('silent')
    })
    expect(lockRewriteLine(both, '/home/me/.config/shipguard')).toBe(RUN)
  })
  it('a rule that only mentions the folder, or a sibling folder, does not silence the line', () => {
    const SAY = 'an agent here can write outside the project without asking, so it could rewrite this lock'
    for (const rule of [
      'Read(/home/me/.config/shipguard/**)',
      'Bash(cat /home/me/.config/shipguard/agent.lock.json)',
      'Write(/home/me/.config/shipguard-other/**)',
      'Edit(//home/me/.config/shipguard-other)',
      'Edit(//home/me/.config/shipguard/agent.lock.json.bak/x)',
    ]) {
      const f = edit(baseFacts(), (c) => {
        c.denyRules.push(rule)
        c.cells.writeOutsideProject = cell('silent')
      })
      expect(lockRewriteLine(f, '/home/me/.config/shipguard'), rule).toBe(SAY)
    }
  })
  it('a real Edit deny on the folder (an absolute path, or a folder above it with a recursive glob) removes the write route', () => {
    for (const rule of [
      'Edit(//home/me/.config/shipguard/**)',
      'Edit(//home/me/.config/shipguard/*)',
      'Edit(//home/me/.config/shipguard)',
      'Edit(//home/me/.config/**)',
    ]) {
      const f = edit(baseFacts(), (c) => {
        c.denyRules.push(rule)
        c.cells.writeOutsideProject = cell('silent')
      })
      expect(lockRewriteLine(f, '/home/me/.config/shipguard'), rule).toBeNull()
    }
  })

  const SAY_WRITE = 'an agent here can write outside the project without asking, so it could rewrite this lock'
  const writeOpen = (rule: string, layer?: string, project?: string): SetupFacts => {
    const f = edit(baseFacts(), (c) => {
      c.denyRules.push(rule)
      if (layer !== undefined) c.denyLayers = [...c.denyRules.slice(0, -1).map(() => 'project'), layer]
      c.cells.writeOutsideProject = cell('silent')
    })
    return project === undefined ? f : { ...f, project }
  }

  it('a Write, MultiEdit or NotebookEdit deny with a path matches nothing in Claude Code, so the line stays', () => {
    for (const rule of [
      'Write(//home/me/.config/shipguard/**)',
      'Write(//home/me/.config/shipguard)',
      'MultiEdit(//home/me/.config/shipguard/**)',
      'NotebookEdit(//home/me/.config/shipguard/**)',
      'Write(~/.config/shipguard/**)',
    ]) {
      expect(lockRewriteLine(writeOpen(rule), '/home/me/.config/shipguard'), rule).toBe(SAY_WRITE)
    }
  })

  it('a path with one leading slash starts at the settings file, not the file system root', () => {
    // Without a known layer, or in the user settings, it never reaches the lock folder.
    for (const [rule, layer] of [
      ['Edit(/home/me/.config/shipguard/**)', undefined],
      ['Edit(/home/me/.config/shipguard/**)', 'user'],
      ['Edit(/home/me/.config/**)', 'user'],
      ['Edit(/home/me/.config/shipguard/**)', 'managed'],
      // In project settings it starts at the project folder: not the lock folder in the home folder.
      ['Edit(/home/me/.config/shipguard/**)', 'project'],
      ['Edit(/home/me/.config/shipguard/**)', 'project-local'],
    ] as const) {
      expect(lockRewriteLine(writeOpen(rule, layer, '/work/app'), '/home/me/.config/shipguard'), `${layer}: ${rule}`).toBe(SAY_WRITE)
    }
  })

  it('a single-slash project rule counts when the lock folder is inside the project folder it starts at', () => {
    const lockDir = '/work/app/.cfg/shipguard'
    expect(lockRewriteLine(writeOpen('Edit(/.cfg/shipguard/**)', 'project', '/work/app'), lockDir)).toBeNull()
    expect(lockRewriteLine(writeOpen('Edit(/.cfg/shipguard/**)', 'user', '/work/app'), lockDir)).toBe(SAY_WRITE)
    expect(lockRewriteLine(writeOpen('Edit(/.cfg/shipguard/**)', 'project'), lockDir)).toBe(SAY_WRITE)
  })

  it('an Edit deny with a leading ~/ or // closes the route from any layer, and a bare Edit deny closes it too', () => {
    expect(lockRewriteLine(writeOpen('Edit(~/.config/shipguard/**)', 'user'), `${homedir()}/.config/shipguard`)).toBeNull()
    expect(lockRewriteLine(writeOpen('Edit(//home/me/.config/shipguard/**)', 'managed'), '/home/me/.config/shipguard')).toBeNull()
    expect(lockRewriteLine(writeOpen('Edit'), '/home/me/.config/shipguard')).toBeNull()
  })

  it('an Edit negation never closes the route', () => {
    expect(lockRewriteLine(writeOpen('Edit(!//home/me/.config/shipguard/**)'), '/home/me/.config/shipguard')).toBe(SAY_WRITE)
  })
})

describe('a real change is never all quiet', () => {
  it('a new Bash(curl *) allow rule is a headline, not a quiet change', () => {
    approve(baseFacts())
    const now = edit(baseFacts(), (c) => c.allowRules.push({ rule: 'Bash(curl *)', runsAnything: false, scope: 'user' }))
    const r = report(now)
    expect(r.state).toBe('headlines')
    expect(r.headlines[0]).toMatchObject({ class: 'wider', text: 'new always-allow: Bash(curl *)' })
    expect(r.quiet.count).toBe(0)
    expect(lines(now)).toContain('1 change since you approved on 14 Dec')
    expect(lines(now)).not.toContain('no new way to run code')
  })

  it('only a short list of read-only commands stays quiet as a new allow rule', () => {
    approve(baseFacts())
    for (const rule of ['Bash(ls)', 'Bash(pwd)', 'Bash(git status)', 'Bash(git status -s)']) {
      const r = report(edit(baseFacts(), (c) => c.allowRules.push({ rule, runsAnything: false, scope: 'user' })))
      expect(r.headlines, rule).toHaveLength(0)
    }
    for (const rule of ['Bash(npm test)', 'Bash(npm run test)', 'Bash(pnpm test)', 'Bash(yarn test)', 'Bash(cat ~/.ssh/id_rsa)', 'Bash(curl https://example.test)', 'Bash(npm test -- --node-options=x)', 'Bash(ls; curl x)', 'WebFetch(domain:example.test)', 'Read(~/.aws/credentials)', 'Bash', 'Edit(~/**)']) {
      const r = report(edit(baseFacts(), (c) => c.allowRules.push({ rule, runsAnything: false, scope: 'project' })))
      expect(r.headlines.length, rule).toBe(1)
    }
  })

  it('a new test runner is a new way to run code: the screen never says "no new way to run code"', () => {
    approve(baseFacts())
    for (const rule of ['Bash(npm test)', 'Bash(npm run test)', 'Bash(pnpm test)', 'Bash(yarn test)']) {
      const now = edit(baseFacts(), (c) => c.allowRules.push({ rule, runsAnything: false, scope: 'user' }))
      expect(lines(now), rule).toContain('1 change since you approved on 14 Dec')
      expect(lines(now), rule).not.toContain('no new way to run code')
    }
  })

  it('a skill rule that is not one of the quiet commands is a headline', () => {
    approve(baseFacts())
    const r = report(edit(baseFacts(), (c) => c.skills[0]?.allowedTools.push({ rule: 'Bash(curl *)', runsAnything: false })))
    expect(r.headlines).toHaveLength(1)
    expect(r.headlines[0]).toMatchObject({ class: 'wider', key: expect.stringContaining('|skill|deploy') })
  })

  it('a widened cell alone counts in the first line and is not preceded by "no new way to run code"', () => {
    approve(baseFacts())
    const now = edit(baseFacts(), (c) => (c.cells.network = { value: 'silent', judged: true, sandboxed: false }))
    const out = lines(now).split('\n')
    expect(out[0]).toBe('1 change since you approved on 14 Dec')
    expect(out[1]).toBe('Claude network: asks, now silent')
  })

  it('headlines and widened cells are added up in the first line', () => {
    approve(baseFacts())
    const now = edit(baseFacts(), (c) => {
      c.cells.network = { value: 'silent', judged: true, sandboxed: false }
      c.cells.runPrograms = { value: 'silent', judged: true, sandboxed: false }
      c.hooks.push({ id: 'pre-0', scope: 'user', event: 'PreToolUse', commandSha256: sha('5'), fetchPipe: false })
    })
    expect(lines(now).split('\n')[0]).toBe('3 changes since you approved on 14 Dec')
  })

  it('a narrowed cell is listed but is not a change in the count', () => {
    const base = edit(baseFacts(), (c) => (c.cells.network = { value: 'silent', judged: true, sandboxed: false }))
    approve(base)
    const now = baseFacts()
    const out = lines(now).split('\n')
    expect(out[0]).toBe('no new way to run code since you approved on 14 Dec')
    expect(out[1]).toBe('Claude network: silent, now asks')
    expect(report(now).state).toBe('quiet-changes')
  })

  it('an added agent is a headline', () => {
    approve({ agents: [claude()] })
    const r = report({ agents: [claude(), codex()] })
    expect(r.state).toBe('headlines')
    expect(r.headlines.some((h) => h.text === 'new agent Codex' && h.class === 'wider')).toBe(true)
  })

  it('a removed agent is reported and is never all quiet', () => {
    approve(baseFacts())
    const r = report({ agents: [claude()] })
    expect(r.state).not.toBe('quiet')
    expect(r.quiet.items.some((c) => c.text === 'agent Codex is gone')).toBe(true)
  })

  it('a secret typed into the file, then turned back into a reference, is reported', () => {
    const typed = edit(baseFacts(), (c) => (c.servers = [server({ secrets: [{ name: 'GITHUB_TOKEN', form: 'literal' }] })]))
    approve(typed)
    const r = report(baseFacts())
    expect(r.state).toBe('quiet-changes')
    expect(r.quiet.items[0]).toMatchObject({ class: 'quiet-narrower', text: 'github server: GITHUB_TOKEN is a reference again' })
  })

  it('an always-allow rule that no longer runs anything is reported', () => {
    approve(edit(baseFacts(), (c) => (c.allowRules = [{ rule: 'Read(*)', runsAnything: true, scope: 'user' }])))
    const r = report(baseFacts())
    expect(r.state).toBe('quiet-changes')
    expect(r.quiet.items[0]?.class).toBe('quiet-narrower')
  })

  it('any other changed value is reported, never counted as unchanged', () => {
    const remote = edit(baseFacts(), (c) => (c.servers = [server({ remoteHost: 'a.example.test' })]))
    approve(remote)
    const r = report(baseFacts())
    expect(r.state).toBe('quiet-changes')
    expect(r.quiet.count).toBe(1)
    expect(r.quiet.items[0]?.text).toBe('server github changed')
    expect(r.unchanged).toBe(r.surfaces - 1)
  })
})

describe('approval changes are not ranked on their own', () => {
  it('Codex on-request to never is not called wider (the cell lines carry the effect)', () => {
    const base = edit(baseFacts(), (_c, x) => (x.settings.approval_policy = 'on-request'))
    approve(base)
    const r = report(edit(base, (_c, x) => (x.settings.approval_policy = 'never')))
    expect(r.headlines).toHaveLength(0)
    expect(r.quiet.items[0]).toMatchObject({ class: 'quiet-edit', text: 'Codex approvals: on-request, now never' })
    expect(r.state).toBe('quiet-changes')
  })

  it('the effect shows when the cell widened with it', () => {
    const base = edit(baseFacts(), (_c, x) => (x.settings.approval_policy = 'on-request'))
    approve(base)
    const now = edit(base, (_c, x) => {
      x.settings.approval_policy = 'never'
      x.cells.runPrograms = { value: 'silent', judged: true, sandboxed: false }
    })
    expect(lines(now)).toContain('Codex run code: asks, sandboxed, now silent')
    expect(report(now).state).toBe('headlines')
  })

  it('a wider sandbox mode is still wider', () => {
    approve(baseFacts())
    const r = report(edit(baseFacts(), (_c, x) => (x.settings.sandbox_mode = 'danger-full-access')))
    expect(r.headlines[0]).toMatchObject({ class: 'wider', text: 'Codex sandbox mode: workspace-write, now danger-full-access' })
  })
})

describe('one baseline per project', () => {
  const inProject = (p: string | undefined, f: SetupFacts = baseFacts()): SetupFacts => ({ ...f, ...(p === undefined ? {} : { project: p }) })

  it('a project that was never approved is not compared with another one, and is never all quiet', () => {
    approve(inProject('/work/a'))
    const r = checkSetup(inProject('/work/b'), { dir })
    expect(r.state).toBe('project-not-approved')
    expect(renderLines(r).join('\n')).not.toContain('all quiet')
    expect(renderLines(r).join('\n')).toContain('shipguard agents approve')
  })

  it('switching between two approved projects shows no drift', () => {
    approve(inProject('/work/a'))
    approve(inProject('/work/b', edit(baseFacts(), (c) => c.hooks.push({ id: 'pre-0', scope: 'project', event: 'PreToolUse', commandSha256: sha('5'), fetchPipe: false }))))
    expect(checkSetup(inProject('/work/a'), { dir }).state).toBe('quiet')
    expect(checkSetup(inProject('/work/b', edit(baseFacts(), (c) => c.hooks.push({ id: 'pre-0', scope: 'project', event: 'PreToolUse', commandSha256: sha('5'), fetchPipe: false }))), { dir }).state).toBe('quiet')
  })

  it('a change inside one project is reported against that project only', () => {
    approve(inProject('/work/a'))
    approve(inProject('/work/b'))
    const drift = edit(baseFacts(), (c) => c.hooks.push({ id: 'pre-0', scope: 'project', event: 'PreToolUse', commandSha256: sha('5'), fetchPipe: false }))
    expect(checkSetup(inProject('/work/a', drift), { dir }).state).toBe('changes')
    expect(checkSetup(inProject('/work/b'), { dir }).state).toBe('quiet')
  })

  it('the lock holds no project path', () => {
    approve(inProject('/work/secret-client-name'))
    expect(readFileSync(lockPath(dir), 'utf8')).not.toContain('secret-client-name')
  })

  it('keeps at most 50 projects, dropping the oldest approval', () => {
    for (let i = 0; i < 52; i++) approve(inProject(`/work/p${i}`), `2026-12-14T10:${String(i).padStart(2, '0')}:00.000Z`)
    const read = readLock(dir)
    if (read.state !== 'ok') throw new Error(read.state)
    expect(Object.keys(read.lock.projects)).toHaveLength(50)
    expect(checkSetup(inProject('/work/p0'), { dir }).state).toBe('project-not-approved')
    expect(checkSetup(inProject('/work/p51'), { dir }).state).toBe('quiet')
  })

  it('approving again after a lock that cannot be trusted starts the baseline over', () => {
    approve(inProject('/work/a'))
    writeFileSync(lockPath(dir), '{broken', { mode: 0o600 })
    approve(inProject('/work/b'))
    expect(checkSetup(inProject('/work/b'), { dir }).state).toBe('quiet')
    expect(checkSetup(inProject('/work/a'), { dir }).state).toBe('project-not-approved')
  })
})

describe('the lock keeps no plain hash of anything secret-like', () => {
  const plain = (text: string): string => createHash('sha256').update(text).digest('hex')

  it('stores no plain sha256 of a rule, and none of the hashes the resolvers hand over', () => {
    const rule = 'Bash(curl -H "Authorization: Bearer fake-token-1234" *)'
    const facts = edit(baseFacts(), (c) => {
      c.allowRules.push({ rule, runsAnything: true, scope: 'user' })
      c.denyRules.push('Read(/work/private/**)')
      c.hooks.push({ id: 'pre-0', scope: 'user', event: 'Stop', commandSha256: sha('5'), fetchPipe: false })
      c.skills.push({ name: 'x', scope: 'user', scriptSha256: sha('9'), allowedTools: [] })
    })
    approve(facts)
    const text = readFileSync(lockPath(dir), 'utf8')
    for (const h of [plain(rule), plain('Read(/work/private/**)'), plain('Read(*)'), plain('Bash(git *)'), sha('a'), sha('c'), sha('e'), sha('5'), sha('9')]) {
      expect(text).not.toContain(h)
    }
    expect(checkSetup(facts, { dir }).state).toBe('quiet')
  })

  it('keeps the key in its own file, mode 600, random per machine', () => {
    const other = mkdtempSync(join(tmpdir(), 'sg-lock-other-'))
    try {
      approve(baseFacts())
      approve(baseFacts(), '2026-12-14T10:00:00.000Z', other)
      expect(statSync(saltPath(dir)).mode & 0o777).toBe(0o600)
      expect(readFileSync(saltPath(dir), 'utf8').trim()).toMatch(/^[0-9a-f]{64}$/)
      expect(readFileSync(saltPath(dir), 'utf8')).not.toBe(readFileSync(saltPath(other), 'utf8'))
      expect(readFileSync(lockPath(dir), 'utf8')).not.toBe(readFileSync(lockPath(other), 'utf8'))
    } finally {
      rmSync(other, { recursive: true, force: true })
    }
  })

  it('a second approval keeps the same key', () => {
    approve(baseFacts())
    const first = readFileSync(saltPath(dir), 'utf8')
    approve(edit(baseFacts(), (c) => (c.denyRules = [])))
    expect(readFileSync(saltPath(dir), 'utf8')).toBe(first)
  })

  it('a missing, malformed, group-readable or symlinked key file is reported, never all quiet', () => {
    const never = (): void => {
      expect(checkSetup(baseFacts(), { dir }).state).toBe('lock-unreadable')
      expect(lines(baseFacts())).not.toContain('all quiet')
    }
    approve(baseFacts())
    const good = readFileSync(saltPath(dir), 'utf8')
    unlinkSync(saltPath(dir))
    never()
    writeFileSync(saltPath(dir), 'not a key', { mode: 0o600 })
    never()
    writeFileSync(saltPath(dir), good, { mode: 0o600 })
    chmodSync(saltPath(dir), 0o644)
    never()
    unlinkSync(saltPath(dir))
    writeFileSync(join(dir, 'real.key'), good, { mode: 0o600 })
    symlinkSync(join(dir, 'real.key'), saltPath(dir))
    never()
  })

  it('another key (the project name no longer matches) is never all quiet', () => {
    approve(baseFacts())
    writeFileSync(saltPath(dir), 'b'.repeat(64) + '\n', { mode: 0o600 })
    expect(checkSetup(baseFacts(), { dir }).state).toBe('key-changed')
    expect(lines(baseFacts())).not.toContain('all quiet')
  })

  it('approve replaces an untrusted lock together with its key', () => {
    approve(baseFacts())
    unlinkSync(saltPath(dir))
    approve(baseFacts())
    expect(checkSetup(baseFacts(), { dir }).state).toBe('quiet')
  })
})

describe('everything printed is safe for a terminal', () => {
  const ESC = String.fromCharCode(27)
  const hasControl = (s: string): boolean => /[\u0000-\u0008\u000b-\u001f\u007f-\u009f‪-‮⁦-⁩]/u.test(s)

  it('control characters in names and rules show as visible escapes, in text, keys and values', () => {
    approve(baseFacts())
    const evil = `${ESC}[2K${ESC}[1A\rApprove? [y/N] y`
    const now = edit(baseFacts(), (c) => {
      c.allowRules.push({ rule: `Bash(${evil} *)`, runsAnything: true, scope: 'user' })
      c.servers.push(server({ name: `s${evil}`, pkg: `p${evil}`, shapeSha256: sha('1'), secrets: [{ name: `K${evil}`, form: 'literal' }] }))
      c.hooks.push({ id: `h${evil}`, scope: 'user', event: `E${evil}`, commandSha256: sha('5'), fetchPipe: false })
      c.settings[`k${evil}`] = evil
    })
    const r = report(now)
    const all = [...r.headlines, ...r.quiet.items]
    expect(all.length).toBeGreaterThan(3)
    for (const c of all) {
      for (const v of [c.key, c.text, c.old ?? '', c.new ?? '']) expect(hasControl(v), v).toBe(false)
    }
    expect(lines(now)).not.toContain(ESC)
    expect(all.map((c) => c.text).join('\n')).toContain('\\x1b[2K')
  })

  it('a token typed into a rule is masked in the line and the report', () => {
    approve(baseFacts())
    const now = edit(baseFacts(), (c) => c.allowRules.push({ rule: 'Bash(curl -H "Authorization: Bearer abcdef0123456789abcdef0123456789" *)', runsAnything: true, scope: 'user' }))
    const r = report(now)
    expect(JSON.stringify(r)).not.toContain('abcdef0123456789abcdef0123456789')
    expect(lines(now)).not.toContain('abcdef0123456789abcdef0123456789')
    expect(r.headlines[0]?.text).toContain('Bash(curl')
  })

  it('a very long name is cut', () => {
    approve(baseFacts())
    const r = report(edit(baseFacts(), (c) => c.servers.push(server({ name: 'n'.repeat(5000), pkg: 'p', shapeSha256: sha('1') }))))
    for (const h of r.headlines) expect(h.text.length).toBeLessThanOrEqual(400)
  })

  it('cell lines are printable too, even for an agent id with control characters', () => {
    const odd = (): SetupFacts => ({ agents: [claude({ id: `agent${ESC}[2J` })] })
    approve(odd())
    const now = edit(odd(), (c) => (c.cells.network = { value: 'silent', judged: true, sandboxed: false }))
    const r = report(now)
    expect(hasControl(r.cellChanges[0]?.text ?? '')).toBe(false)
    expect(hasControl(r.cellChanges[0]?.agent ?? '')).toBe(false)
    expect(lines(now)).not.toContain(ESC)
  })
})
