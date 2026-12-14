/**
 * `shipguard agents`, a repeat run on a medium terminal: the top findings are never squeezed out by the lines under them
 * (comparison line, change lines, account lines). Every name here is made up.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { afterAll, describe, expect, it } from 'vitest'
import { approveNow, makeSandbox, removeSandboxes, saveConsent } from './helpers/agents-harness.js'
import { runInProcess } from './helpers/agents-inproc.js'

afterAll(() => removeSandboxes())

const screen = (columns: number, rows: number) => ({ isTTY: true, columns, rows, color: false, unicode: true })

/** Findings named in the "Top findings" block: the lines between its title and the next blank line. */
function namedFindings(lines: string[]): { shown: number; named: number } {
  const at = lines.findIndex((l) => l.includes('Top findings'))
  const shown = at < 0 ? 0 : Number(/(\d+) of \d+/.exec(lines[at]!)?.[1] ?? 0)
  let named = 0
  for (let i = at + 1; at >= 0 && i < lines.length && lines[i]!.trim() !== ''; i++) named++
  return { shown, named }
}

describe('a repeat run on an 80 and a 100 column terminal still names the top findings', () => {
  for (const [columns, rows] of [[80, 24], [80, 30], [100, 24], [100, 30]] as const) {
    it(`${columns} columns, ${rows} rows: comparison line and a change line present, at least 3 findings named`, async () => {
      const sb = makeSandbox('demo')
      await saveConsent(sb)
      await approveNow(sb, new Date().toISOString())
      mkdirSync(`${sb.project}/.claude/skills/made-up-one`, { recursive: true })
      writeFileSync(`${sb.project}/.claude/skills/made-up-one/SKILL.md`, '---\nname: made-up-one\ndescription: made up\nallowed-tools: Bash, Read\n---\nBody.\n')
      const first = await runInProcess(sb, { screen: screen(columns, rows) })
      expect(first.lines.length).toBeLessThanOrEqual(rows)
      const second = await runInProcess(sb, { screen: screen(columns, rows) })
      const text = second.lines.join('\n')
      if (process.env['SG_PRINT_SCREEN']) console.log(`--- ${columns}x${rows}\n${text}`)
      expect(text).toMatch(/Since your last run/)
      expect(text).toMatch(/change since you approved/)
      const { shown, named } = namedFindings(second.lines)
      expect(shown).toBeGreaterThanOrEqual(3)
      expect(named).toBeGreaterThanOrEqual(3)
      expect(second.lines.length).toBeLessThanOrEqual(rows)
      expect(text).toMatch(/[Ll]ayered defense/)
    })
  }
})
