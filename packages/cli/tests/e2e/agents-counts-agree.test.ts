/**
 * One setup, three views of it: the Squares screen, the `--json` report and the findings file must give the same count for
 * every area and every state (not followed, uncovered, followed, not checked). Runs the command code in this process over
 * the made-up homes, with and without served rows. Every name here is made up.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { makeSandbox, removeSandboxes, saveConsent, type Sandbox } from './helpers/agents-harness.js'
import { DEMO_ROWS, runInProcess, servedRows } from './helpers/agents-inproc.js'
import type { RowsDeps } from '../../src/commands/agents-rows.js'

vi.mock('../../src/core/auth.js', async (orig) => ({ ...(await orig<object>()), getAuthToken: () => Promise.resolve('test-credential') }))
vi.setConfig({ testTimeout: 60_000 })

afterAll(() => removeSandboxes())

const WIDE = { isTTY: true, columns: 100, rows: 30, color: false, unicode: true } as const

interface Counts { followed: number; notFollowed: number; uncovered: number; notChecked: number; rated: boolean }
interface JsonDimension { name: string; rating: number | null; followed: number; notFollowed: number; uncovered: number; notRun: number }

const countsOfDimension = (d: JsonDimension): Counts => ({ followed: d.followed, notFollowed: d.notFollowed, uncovered: d.uncovered, notChecked: d.notRun, rated: d.rating !== null })
/** The screen shows an uncovered check as "-": its notChecked is not checked plus uncovered. */
const forScreen = (c: Counts): Counts => ({ ...c, uncovered: 0, notChecked: c.notChecked + c.uncovered })

/** The area rows of the screen in screen order: the marks and the words after them. A not-followed row counts as H, M or L; ■ is followed; - is not checked or not counted. */
function screenCounts(lines: string[]): Array<{ squares: Counts; words: Counts }> {
  const out: Array<{ squares: Counts; words: Counts }> = []
  for (const line of lines) {
    const m = /^│ \S.*?\s+(\d+|-)\/10\s+(?:[●○]{3}[ *]\s+\w+\s+)?(.*?)\s*│$/.exec(line)
    if (m === null) continue
    const rated = m[1] !== '-'
    if (!rated) {
      out.push({ squares: { followed: 0, notFollowed: 0, uncovered: 0, notChecked: 0, rated }, words: { followed: 0, notFollowed: 0, uncovered: 0, notChecked: 0, rated } })
      continue
    }
    const [squareText = '', wordText = ''] = m[2]!.split(/\s{2,}/)
    const marks = squareText.replace(/\s/g, '')
    expect(marks, 'marks cut short').not.toContain('+')
    const n = (re: RegExp): number => marks.split('').filter((c) => re.test(c)).length
    const word = (re: RegExp): number => Number(re.exec(wordText)?.[1] ?? 0)
    // A check that was listed but not counted (uncovered) shows as "-" like one that did not run: the two are added.
    const squares: Counts = { followed: n(/■/), notFollowed: n(/[HML]/), uncovered: 0, notChecked: n(/-/), rated }
    const words: Counts = { followed: squares.followed, notFollowed: word(/(\d+) not followed/), uncovered: 0, notChecked: squares.notChecked, rated }
    out.push({ squares, words })
  }
  return out
}

const SETUPS: Array<{ label: string; home: string; rows: () => RowsDeps | undefined }> = [
  { label: 'demo, Free', home: 'demo', rows: () => undefined },
  { label: 'demo, served rows', home: 'demo', rows: () => servedRows(DEMO_ROWS).deps },
  { label: 'auto-mode, Free', home: 'auto-mode', rows: () => undefined },
  { label: 'auto-mode, served rows', home: 'auto-mode', rows: () => servedRows(DEMO_ROWS).deps },
  { label: 'bare, Free', home: 'bare', rows: () => undefined },
]

describe('the screen, --json and the findings file agree', () => {
  for (const setup of SETUPS) {
    it(`${setup.label}: same counts per area and per state`, async () => {
      const sb: Sandbox = makeSandbox(setup.home)
      await saveConsent(sb)
      const screen = await runInProcess(sb, { screen: WIDE, ...(setup.rows() ? { rows: setup.rows()! } : {}) })
      const fileText = readFileSync(join(sb.project, '.shipguard', 'agents-report.json'), 'utf8')
      const json = await runInProcess(sb, { json: true, ...(setup.rows() ? { rows: setup.rows()! } : {}) })
      const report = (json.json as { report: { dimensions: JsonDimension[] } }).report
      const file = (JSON.parse(fileText) as { report: { dimensions: JsonDimension[] } }).report

      expect(report.dimensions.length).toBeGreaterThan(0)
      // The findings file holds the same areas and counts as the --json report.
      expect(file.dimensions.map((d) => [d.name, countsOfDimension(d)])).toEqual(report.dimensions.map((d) => [d.name, countsOfDimension(d)]))

      // No agent setup at all: the card says so in one line instead of listing areas.
      if (setup.home === 'bare') {
        expect(screen.lines.some((l) => l.includes('No coding agent setup found in this project.'))).toBe(true)
        return
      }
      // The screen lists the report's areas in the report's order (a Free report adds Pro-only rows after them).
      const seen = screenCounts(screen.lines)
      expect(seen.length).toBeGreaterThanOrEqual(report.dimensions.length)
      report.dimensions.forEach((d, i) => {
        const row = seen[i]!
        const want = forScreen(countsOfDimension(d))
        if (!want.rated) { expect(row.squares.rated, `${d.name}: rated`).toBe(false); return }
        expect(row.squares, `${d.name}: squares`).toEqual(want)
        expect(row.words, `${d.name}: words`).toEqual(want)
      })
    })
  }
})
