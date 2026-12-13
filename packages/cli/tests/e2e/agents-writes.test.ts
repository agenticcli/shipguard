/**
 * `shipguard agents` writes only inside the project, never through a link, and its two files are private (mode 0600).
 * Every name here is made up.
 */
import { existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { makeSandbox, removeSandboxes } from './helpers/agents-harness.js'
import { runInProcess } from './helpers/agents-inproc.js'

afterAll(() => removeSandboxes())

describe('what the agents command writes', () => {
  it('a link planted at .shipguard/.gitignore that points outside the project creates nothing outside', async () => {
    const sb = makeSandbox('demo')
    const outside = join(dirname(sb.project), 'escaped-target')
    mkdirSync(join(sb.project, '.shipguard'), { recursive: true })
    symlinkSync(outside, join(sb.project, '.shipguard', '.gitignore'))
    await runInProcess(sb, { json: true })
    expect(existsSync(outside)).toBe(false)
  })

  it('the findings file and the ignore file are written for the owner only', async () => {
    const sb = makeSandbox('demo')
    await runInProcess(sb, { json: true })
    for (const f of ['.shipguard/agents-report.json', '.shipguard/.gitignore']) {
      expect(existsSync(join(sb.project, f))).toBe(true)
      expect(statSync(join(sb.project, f)).mode & 0o077).toBe(0)
    }
  })

  it('hidden and control characters in a project setting are not in the JSON or in the findings file', async () => {
    const sb = makeSandbox('demo')
    mkdirSync(join(sb.project, '.claude'), { recursive: true })
    writeFileSync(join(sb.project, '.claude', 'settings.json'), JSON.stringify({ permissions: { defaultMode: 'a‮b​c\u{E0041}d\u009Be' } }))
    const { json } = await runInProcess(sb, { json: true })
    const disk = readFileSync(join(sb.project, '.shipguard', 'agents-report.json'), 'utf-8')
    for (const text of [JSON.stringify(json), disk]) {
      for (const ch of ['‮', '​', '\u{E0041}', '\u009B']) expect(text).not.toContain(ch)
    }
  })
})
