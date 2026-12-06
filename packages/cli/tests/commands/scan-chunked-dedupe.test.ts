/**
 * F2 review fix: a look-alike key earlier on a line must never swallow a real key of the same rule later on
 * that line, in a small file and in a big file read in chunks (several readings of one path), in both orders.
 *
 * Fail-before: dedupeAcrossReadings keyed on rule + file + line, so the second key of a chunked line was dropped.
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import { cleanupTrees, mkTree, scanJson } from '../helpers/cli-fixture.js'

vi.setConfig({ testTimeout: 90_000 })
afterAll(cleanupTrees)

const DOC = 'AKIA' + 'IOSFODNN7EXAMPLE' // the AWS documentation key: a look-alike
const REAL = 'AKIA' + 'Q7XK23MVLP2ZRT7W' // random real-format key id
const FILLER = 'const filler = "lorem ipsum dolor sit amet consectetur";\n'
const BIG = FILLER.repeat(11_000) // about 600 KB, over the 512 KB cap: read in chunks

describe('two keys of one rule on one line', () => {
  for (const [size, filler] of [['small', ''], ['chunked', BIG]] as const) {
    for (const [order, line] of [['look-alike first', `const a = "${DOC}", b = "${REAL}"\n`], ['real first', `const b = "${REAL}", a = "${DOC}"\n`]] as const) {
      it(`${size} file, ${order}: the real key still stops the push`, async () => {
        const dir = mkTree({ 'app.ts': filler + line + FILLER.repeat(5) })
        const r = await scanJson(dir)
        expect(r.json!.recommendation).toBe('DO_NOT_SHIP')
        const secrets = (r.json!.findings as Array<{ id: string; blocking: boolean }>).filter((f) => f.id.includes('secret'))
        expect(secrets.some((f) => f.blocking), 'a blocking secret finding').toBe(true)
      })
    }
  }

  it('the same key seen in the overlap of two chunks is still one finding', async () => {
    const dir = mkTree({ 'app.ts': FILLER.repeat(9_400) + `const b = "${REAL}"\n` + FILLER.repeat(9_400) })
    const r = await scanJson(dir)
    const hits = (r.json!.findings as Array<{ id: string; file?: string; line?: number }>).filter((f) => f.id.includes('secret') && f.file === 'app.ts')
    expect(new Set(hits.map((f) => f.line)).size).toBe(1)
    expect(hits).toHaveLength(1)
  })

  it('two different real keys of one rule on one line are two findings, small file and chunked', async () => {
    const k1 = 'AIza' + 'SyXk93mQ7vLp2ZrT8wNc4YbH6sJd1FgA5eB'
    const k2 = 'AIza' + 'SyQm8Zr3Lp7Xv2Tw9Nc5Yb1Hs6Jd4FgA5eC'
    for (const filler of ['', BIG]) {
      const dir = mkTree({ 'app.ts': filler + `const a = "${k1}", b = "${k2}"\n` + FILLER.repeat(5) })
      const r = await scanJson(dir)
      const hits = (r.json!.findings as Array<{ id: string; file?: string }>).filter((f) => f.id === 'hardcoded_secret' && f.file === 'app.ts')
      expect(hits, filler === '' ? 'small' : 'chunked').toHaveLength(2)
    }
  })
})
