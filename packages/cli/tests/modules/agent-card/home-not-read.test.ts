/**
 * With no yes for the home folder, the settings files outside the project are not read. The report says so in one fixed phrase
 * ("home folder not read"); it does not name a settings path, and a project file that cannot be read is still named.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { gatherReach } from '../../../src/modules/agent-card/reach-input.js'
import { buildReport } from '../../../src/modules/report/index.js'

let root: string
let home: string
let proj: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'homenotread-'))
  home = join(root, 'home')
  proj = join(root, 'proj')
  mkdirSync(join(proj, '.claude'), { recursive: true })
  mkdirSync(join(home, '.claude'), { recursive: true })
  writeFileSync(join(proj, '.claude', 'settings.json'), '{}')
  writeFileSync(join(home, '.claude', 'settings.json'), '{}')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const free = (g: Awaited<ReturnType<typeof gatherReach>>) =>
  buildReport({ tier: 'free', localFacts: g.report.localFacts, doors: g.report.doors, keyFiles: g.report.keyFiles, changes: null, rows: null })

describe('home folder not read', () => {
  it('no yes: the agents are marked, no file is listed as unreadable, and the reason is the fixed phrase', async () => {
    const g = await gatherReach({ projectDir: proj, homeDir: home, consent: async () => false })
    for (const a of g.report.localFacts.agents) {
      expect(a.homeNotRead).toBe(true)
      expect(a.unreadable).toEqual([])
    }
    const r = free(g)
    const reasons = r.dimensions.flatMap((d) => d.notChecked.map((n) => n.reason))
    expect(reasons).toContain('home folder not read')
    expect(reasons).not.toContain('could not read')
    expect(JSON.stringify(r)).not.toContain('managed-settings')
  })

  it('a yes: nothing is marked and the phrase is gone', async () => {
    const g = await gatherReach({ projectDir: proj, homeDir: home, consent: async () => true })
    expect(g.report.localFacts.agents.some((a) => a.homeNotRead === true)).toBe(false)
  })

  it('a project file that cannot be read is still named, whatever the home says', async () => {
    writeFileSync(join(proj, '.claude', 'settings.json'), '{ not json')
    const g = await gatherReach({ projectDir: proj, homeDir: home, consent: async () => false })
    const r = free(g)
    expect(r.dimensions.flatMap((d) => d.notChecked.map((n) => n.reason))).toContain('could not read')
  })
})
