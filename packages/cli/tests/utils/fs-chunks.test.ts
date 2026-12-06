/**
 * Big text files are scanned in chunks, not skipped (plan v9 WP-10; study: 31 of 150 scans skipped a large file
 * and were degraded for it).
 *
 * Fail-before / pass-after: on 0.13.x a text file over the 512 KB cap was FILE_TOO_LARGE (degraded) and a key
 * inside it was never seen.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Policy } from '@agenticcli/shared'
import { secretsCheck } from '../../src/checks/secrets.js'
import { chunkText, readFiles } from '../../src/utils/fs.js'

// A 750 KB file is scanned by 17 patterns in several pieces: seconds on a busy machine.
vi.setConfig({ testTimeout: 60_000 })

const dirs: string[] = []
const mk = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'sg-chunks-'))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const POLICY = {
  version: 1,
  project: { name: 't', framework: 'next', risk_profile: 'standard' },
  scan: { changed_files_only: false, generate_report: false },
  block: ['hardcoded_secret', 'exposed_env'],
  report: {},
} as unknown as Policy

const KEY = 'sk_live_' + 'Xk93mQ7vLp2ZrT8wNc4YbH6s' // random-looking, never issued
const LINE = 'const filler = "lorem ipsum dolor sit amet consectetur";\n'

describe('chunkText', () => {
  it('a text that fits is one piece, unchanged', () => {
    expect(chunkText('abc\ndef\n', 100)).toEqual(['abc\ndef\n'])
  })

  it('every line of the text is whole in some piece, and the line numbers stay true', () => {
    const lines = Array.from({ length: 500 }, (_, i) => `line ${i + 1} ${'x'.repeat(30)}`)
    const text = lines.join('\n') + '\n'
    const pieces = chunkText(text, 2000, 400)
    expect(pieces.length).toBeGreaterThan(5)
    for (const [i, l] of lines.entries()) {
      const found = pieces.some((p) => p.split('\n')[i] === l)
      expect(found, `line ${i + 1}`).toBe(true)
    }
  })

  it('a key on a cut is whole in at least one piece', () => {
    const key = KEY
    for (let at = 1900; at < 2100; at++) {
      const text = 'a'.repeat(at) + key + 'b'.repeat(4000) // one huge line: a hard cut, no line end to use
      expect(chunkText(text, 2000, 100).some((p) => p.includes(key)), `cut at ${at}`).toBe(true)
    }
  })

  it('a text made of one huge line is still cut and every piece is at most the size plus padding', () => {
    const pieces = chunkText('z'.repeat(10_000), 1000, 50)
    expect(pieces.length).toBeGreaterThan(9)
    for (const p of pieces) expect(p.length).toBeLessThanOrEqual(1000)
  })

  it('pieces never cut a surrogate pair in half', () => {
    const text = '😀'.repeat(3000)
    for (const p of chunkText(text, 1001, 50)) {
      expect(p.charCodeAt(0) >= 0xdc00 && p.charCodeAt(0) <= 0xdfff).toBe(false)
      const last = p.charCodeAt(p.length - 1)
      expect(last >= 0xd800 && last <= 0xdbff).toBe(false)
    }
  })

  it('always moves forward (no endless loop) on tiny sizes', () => {
    expect(chunkText('a\n'.repeat(500), 8, 100).length).toBeGreaterThan(10)
  })
})

describe('readFiles: a text file over the size cap', () => {
  it('is read in chunks, counted, not skipped and not degraded; a key at the end is found on its real line', async () => {
    const dir = mk()
    const filler = LINE.repeat(15_000) // about 750 KB, over the 512 KB default cap
    writeFileSync(join(dir, 'big.ts'), filler + `const k = "${KEY}"\n` + LINE.repeat(10))
    const r = await readFiles(dir, ['**/*'])
    expect(r.skippedTooLarge).toBe(0)
    expect(r.skippedTooLargeFiles).toEqual([])
    expect(r.chunkedFiles).toBe(1)
    expect(r.chunkedFileNames).toEqual(['big.ts'])
    expect(r.acceptedPaths).toBe(1)
    const pieces = r.files.filter((f) => f.relativePath === 'big.ts')
    expect(pieces.length).toBeGreaterThan(1)
    const hits = secretsCheck.run(pieces, POLICY).filter((f) => f.id === 'hardcoded_secret')
    expect(hits.length).toBeGreaterThan(0)
    for (const h of hits) expect(h.line).toBe(15_001)
  })

  it('a key in the middle of a one-line bundle (no line ends) is found', async () => {
    const dir = mk()
    writeFileSync(join(dir, 'bundle.js'), 'x'.repeat(900_000) + `;var k="${KEY}";` + 'y'.repeat(900_000))
    const r = await readFiles(dir, ['**/*'])
    expect(r.skippedTooLarge).toBe(0)
    const hits = secretsCheck.run(r.files, POLICY).filter((f) => f.id === 'hardcoded_secret')
    expect(hits.length).toBeGreaterThan(0)
    expect(hits[0].line).toBe(1)
  })

  it('a private key block that sits on a chunk edge is still judged whole', async () => {
    const dir = mk()
    const { generateKeyPairSync } = await import('node:crypto')
    const pem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' }).toString()
    const head = LINE.repeat(Math.floor((512 * 1024 - 400) / LINE.length)) // the block starts 400 bytes before the first cut
    writeFileSync(join(dir, 'keys.txt'), head + pem + LINE.repeat(2000))
    const r = await readFiles(dir, ['**/*'])
    const pk = secretsCheck.run(r.files, POLICY).filter((f) => f.title === 'Private key block in source')
    expect(pk.length).toBeGreaterThan(0)
    expect(pk.some((f) => f.blocking && f.confidence === 'HIGH')).toBe(true)
  })

  it('past the chunk ceiling it is still FILE_TOO_LARGE (degraded), as before', async () => {
    const dir = mk()
    writeFileSync(join(dir, 'huge.txt'), LINE.repeat(2000)) // ~100 KB
    const r = await readFiles(dir, ['**/*'], [], { maxFileSizeBytes: 10_000, maxChunkedFileBytes: 50_000 })
    expect(r.skippedTooLarge).toBe(1)
    expect(r.skippedTooLargeFiles).toEqual(['huge.txt'])
    expect(r.chunkedFiles).toBe(0)
  })

  it('a file under the cap is untouched: one reading, not chunked', async () => {
    const dir = mk()
    writeFileSync(join(dir, 'small.ts'), LINE.repeat(10))
    const r = await readFiles(dir, ['**/*'])
    expect(r.files).toHaveLength(1)
    expect(r.chunkedFiles).toBe(0)
  })

  it('a large real binary is still skipped as a binary, not read', async () => {
    const dir = mk()
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(700_000, 0xff)])
    writeFileSync(join(dir, 'pic.png'), png)
    const r = await readFiles(dir, ['**/*'])
    expect(r.skippedBinary).toBe(1)
    expect(r.chunkedFiles).toBe(0)
    expect(r.skippedTooLarge).toBe(0)
  })

  it('no false stop: a big file of ordinary code and a long data table yields no finding', async () => {
    const dir = mk()
    const row = (i: number): string => `  { id: ${i}, name: "item-${i}", hash: "${(i * 2654435761 >>> 0).toString(16).padStart(8, '0')}", tags: ["a", "b"] },\n`
    writeFileSync(join(dir, 'data.ts'), 'export const rows = [\n' + Array.from({ length: 12_000 }, (_, i) => row(i)).join('') + ']\n')
    const r = await readFiles(dir, ['**/*'])
    expect(r.chunkedFiles).toBe(1)
    expect(secretsCheck.run(r.files, POLICY).filter((f) => f.blocking)).toEqual([])
  })
})
