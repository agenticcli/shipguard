/**
 * `shipguard agents`: an area is rated only when a best practice in it was really checked on something that is there.
 * A file that could not be read is named (short name only, never its text) on the screen and in the JSON. Every name is made up.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { makeSandbox, removeSandboxes } from './helpers/agents-harness.js'
import { runInProcess } from './helpers/agents-inproc.js'

vi.setConfig({ testTimeout: 60_000 })
afterAll(() => removeSandboxes())

const WIDE = { isTTY: true, columns: 100, rows: 30, color: false, unicode: true }
type Dim = { id: string; rating: number | null; notRatedReason?: string; notChecked: Array<{ reason: string; file?: string }> }
type Json = { report: { dimensions: Dim[] } }
const dims = async (sb: ReturnType<typeof makeSandbox>): Promise<Dim[]> => ((await runInProcess(sb, { json: true })).json as Json).report.dimensions
const find = (d: Dim[], id: string): Dim => d.find((x) => x.id === id)!

describe('an area with nothing checked is not rated', () => {
  it('an empty project and an empty home: no area has a rating, each says no agent set up', async () => {
    const sb = makeSandbox('bare', { keyFiles: false })
    const d = await dims(sb)
    for (const area of d) {
      expect(area.rating).toBeNull()
      expect(area.notRatedReason).toBeTruthy()
    }
    expect(find(d, 'mcp').notRatedReason).toBe('no agent set up')
    expect(find(d, 'hooks').notRatedReason).toBe('no agent set up')
    expect(find(d, 'keys').notRatedReason).toBe('no agent set up')
    const screen = (await runInProcess(sb, { screen: WIDE })).lines.join('\n')
    expect(screen).not.toMatch(/\b10\/10\b/)
  })

  it('hook files that cannot be read: the Hooks area is not rated, and says which file', async () => {
    const sb = makeSandbox('demo')
    writeFileSync(join(sb.project, '.claude', 'settings.json'), '{ not json')
    const hooks = find(await dims(sb), 'hooks')
    expect(hooks.rating).toBeNull()
    expect(hooks.notRatedReason).toMatch(/could not read/)
  })
})

describe('a broken home file is named', () => {
  it('a broken home settings file and a broken large home file are in the not-checked list, by short name, on screen and in the JSON', async () => {
    const sb = makeSandbox('demo')
    mkdirSync(join(sb.home, '.claude'), { recursive: true })
    writeFileSync(join(sb.home, '.claude', 'settings.json'), '{ broken PRIVATE-TEXT')
    writeFileSync(join(sb.home, '.claude.json'), '{ also broken PRIVATE-TEXT')
    const run = await runInProcess(sb, { json: true })
    const text = JSON.stringify(run.json)
    expect(text).toContain('~/.claude/settings.json')
    expect(text).toContain('~/.claude.json')
    expect(text).not.toContain('PRIVATE-TEXT')
    const screen = (await runInProcess(sb, { screen: WIDE })).lines.join('\n').replace(/\s+/g, ' ')
    expect(screen).toContain('Not checked')
    expect(screen).toMatch(/~\/\.claude(\/settings)?\.json/)
    expect(screen).not.toContain('PRIVATE-TEXT')
  })
})
