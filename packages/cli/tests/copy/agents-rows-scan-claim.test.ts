/**
 * The code says what the live service does: every Pro rulebook download, the rows-only request of `shipguard agents` included,
 * uses one monthly scan; a Free run never uses one. A comment that says the request is not counted would mislead the next reader.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const CLI = resolve(__dirname, '..', '..')

describe('agents-rows.ts: the scan claim', () => {
  const src = readFileSync(resolve(CLI, 'src/commands/agents-rows.ts'), 'utf8')
  it('no comment says the rows request is not counted against the allowance', () => {
    expect(src).not.toMatch(/does not count this request|not counted against the scan|does not use a scan/i)
  })
  it('the comment on the request says it uses one monthly scan', () => {
    const at = src.indexOf('Rows only: the token alone')
    expect(at).toBeGreaterThan(-1)
    expect(src.slice(at, at + 300)).toMatch(/uses? (one|1) (of the )?monthly scan/i)
  })
})
