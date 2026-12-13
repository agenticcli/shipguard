/**
 * Without the person's yes, the reach reader may look inside the project only. Paths outside it read as "unreadable" (text,
 * folder listing) or "other" (path kind), never as missing, empty or "none"; the home folder is not touched at all.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReachReader } from '../../../src/modules/agent-card/axes.js'
import { gatherReach } from '../../../src/modules/agent-card/reach-input.js'
import { claudeResolver } from '../../../src/modules/agent-card/resolve-claude.js'
import { fsReader } from '../../../src/modules/agent-card/reader.js'

let root: string
let home: string
let proj: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'noconsent-'))
  home = join(root, 'home')
  proj = join(root, 'proj')
  mkdirSync(join(proj, '.claude'), { recursive: true })
  mkdirSync(join(home, '.claude', 'skills'), { recursive: true })
  mkdirSync(join(home, '.ssh'), { recursive: true })
  writeFileSync(join(proj, '.claude', 'settings.json'), JSON.stringify({ permissions: { allow: ['Bash(*)'] } }))
  writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ permissions: { deny: ['Bash(*)'] } }))
  writeFileSync(join(home, '.ssh', 'id_ed25519'), 'not a real key')
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

/** A reader that records every path the code under test asks about. */
function spyReader(): { reader: ReachReader; asked: string[] } {
  const asked: string[] = []
  const reader: ReachReader = {
    readText: (p) => (asked.push(p), fsReader.readText(p)),
    readLink: (p) => (asked.push(p), fsReader.readLink(p)),
    pathKind: (p) => (asked.push(p), fsReader.pathKind(p)),
    listDir: (p) => (asked.push(p), fsReader.listDir!(p)),
  }
  return { reader, asked }
}

describe('the reader used without a yes', () => {
  it('answers "other" and "unreadable" outside the project, and reads inside it', async () => {
    const seen: ReachReader[] = []
    const real = claudeResolver.resolve.bind(claudeResolver)
    vi.spyOn(claudeResolver, 'resolve').mockImplementation((reader, ctx) => {
      seen.push(reader)
      return real(reader, ctx)
    })
    await gatherReach({ projectDir: proj, homeDir: home, consent: async () => false, reader: spyReader().reader })
    const r = seen[0]!
    expect(r).toBeDefined()

    for (const outside of [join(home, '.claude', 'settings.json'), join(home, '.claude', 'skills'), join(home, '.ssh', 'id_ed25519'), join(root, 'elsewhere'), `${proj}-other/x`]) {
      expect(r.pathKind(outside), outside).toBe('other')
      expect(r.listDir!(outside), outside).toMatchObject({ state: 'unreadable' })
      expect(r.readText(outside), outside).toMatchObject({ state: 'unreadable' })
      expect(r.readLink(outside), outside).toBeNull()
    }
    // Never "missing" or "none": a path that does not exist outside the project reads the same as one that does.
    expect(r.readText(join(home, 'no-such-file')).state).toBe('unreadable')
    expect(r.pathKind(join(home, 'no-such-file'))).toBe('other')

    // Inside the project the real answers come through.
    expect(r.readText(join(proj, '.claude', 'settings.json')).state).toBe('ok')
    expect(r.pathKind(join(proj, '.claude'))).toBe('dir')
    expect(r.readText(join(proj, '.claude', 'no-such-file')).state).toBe('missing')
  })

  it('never asks the real reader about the home folder, and counts nothing from it', async () => {
    const { reader, asked } = spyReader()
    const g = await gatherReach({ projectDir: proj, homeDir: home, consent: async () => false, reader })
    expect(g.homeStatus).toBe('no-consent')
    expect(asked.length).toBeGreaterThan(0)
    // Inside the project, or the existence check of a `.git` entry on a folder above it (to find the project root).
    for (const p of asked) expect(p === proj || p.startsWith(`${proj}/`) || (p.endsWith('/.git') && `${proj}/`.startsWith(p.slice(0, -4))), p).toBe(true)
    // The home deny rule and the home key file are not in the answer.
    expect(g.facts.keyFiles.names).toEqual([])
    expect(g.facts.keyFiles.looked).toBe('project')
    expect(g.setup.agents.every((a) => a.denyRules.every((r) => r !== 'Bash(*)'))).toBe(true)
  })

  it('a yes reads the home folder (the same setup, so the difference is the consent)', async () => {
    const { reader, asked } = spyReader()
    const g = await gatherReach({ projectDir: proj, homeDir: home, consent: async () => true, reader })
    expect(g.homeStatus).toBe('read')
    expect(asked.some((p) => p.startsWith(`${home}/`))).toBe(true)
    expect(g.facts.keyFiles.names).toContain('~/.ssh/id_ed25519')
  })

  it('no agent cell is judged and none reads as "none" without a yes', async () => {
    const g = await gatherReach({ projectDir: proj, homeDir: home, consent: async () => false })
    expect(g.reach.agents.length).toBeGreaterThan(0)
    for (const a of g.reach.agents) {
      for (const [axis, cell] of Object.entries(a.axes)) {
        expect(cell.judged, axis).toBe(false)
        expect(cell.value, axis).toBeNull()
      }
    }
  })
})
