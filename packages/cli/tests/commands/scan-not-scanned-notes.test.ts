/**
 * 0.15 (M1 a3): a file that was not scanned for a reason that is not a ShipGuard failure is a listed NOTE.
 * The verdict is REVIEW_BEFORE_SHIP (never SAFE_TO_SHIP while a file is unscanned), `degraded` stays false and
 * the exit is 0 even with --strict. A ShipGuard failure (a symlink pointing outside the folder, an unreadable or
 * invalid file, nothing scanned) is still a stop: DO_NOT_SHIP, exit 1 with --strict.
 *
 * Before 0.15 every shape below ended DO_NOT_SHIP (core/verdict.ts: any degraded scan). Shapes: a clean app starter
 * holding an unknown binary blob (three of the nine clean starters), one holding an in-folder symlink (the fourth),
 * and a file over the 8 MB ceiling.
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import { symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { cleanupTrees, degradeCodes, mkTree, noise, noteCodes, runCli, scanJson, type FileMap } from '../helpers/cli-fixture.js'

vi.setConfig({ testTimeout: 60_000 })
afterAll(cleanupTrees)

const STARTER: FileMap = {
  'package.json': '{"name":"starter","dependencies":{"next":"15.0.0","react":"19.0.0"}}',
  'app/page.tsx': 'export default function Page() { return <main>hello</main> }\n',
  'app/layout.tsx': 'export default function L({ children }: { children: React.ReactNode }) { return <html><body>{children}</body></html> }\n',
  '.gitignore': 'node_modules\n.next\n',
}

/** NUL and control bytes, no magic number: "unknown binary". */
function blob(): Buffer {
  const b = noise(400, 77)
  b[0] = 0x41
  b[1] = 0
  return b
}

const modes = [['full', ['--strict']], ['changed', ['--strict', '--changed']]] as const

describe.each(modes)('%s scan of a clean starter', (mode, args) => {
  const git = mode === 'changed'

  it('with an unknown binary blob: REVIEW_BEFORE_SHIP, not degraded, --strict exit 0, the file is named', async () => {
    const dir = mkTree({ ...STARTER, 'public/data.bin': blob() }, { git })
    const r = await scanJson(dir, args)
    expect(r.json!.recommendation).toBe('REVIEW_BEFORE_SHIP')
    expect(r.json!.degraded).toBe(false)
    expect(degradeCodes(r.json)).toEqual([])
    expect(noteCodes(r.json)).toEqual(['UNSCANNED_UNKNOWN_BINARY'])
    const entry = r.json!.coverage.notScanned.find((e: { code: string }) => e.code === 'UNSCANNED_UNKNOWN_BINARY')
    expect(entry).toMatchObject({ file: 'public/data.bin', class: 'note', counts: false })
    expect(r.json!.verdict.complete).toBe(true)
    expect(r.json!.agentAction).toBe('proceed')
    expect(r.code).toBe(0)
  })

  it('with a symlink that stays inside the folder (an ignored folder): REVIEW_BEFORE_SHIP, exit 0', async () => {
    const dir = mkTree({ ...STARTER, 'node_modules/p/i.js': 'x\n' }, { git })
    symlinkSync('node_modules/p', join(dir, 'shared'))
    const r = await scanJson(dir, args)
    expect(r.json!.recommendation).toBe('REVIEW_BEFORE_SHIP')
    expect(r.json!.degraded).toBe(false)
    expect(noteCodes(r.json)).toEqual(['SYMLINK_SKIPPED'])
    expect(r.code).toBe(0)
  })

  it('with a symlink pointing OUTSIDE the folder: still a stop, DO_NOT_SHIP, --strict exit 1', async () => {
    const outside = mkTree({ 'x.js': 'const b = 2\n' })
    const dir = mkTree({ ...STARTER }, { git })
    symlinkSync(join(outside, 'x.js'), join(dir, 'link.js'))
    const r = await scanJson(dir, args)
    expect(r.json!.recommendation).toBe('DO_NOT_SHIP')
    expect(r.json!.degraded).toBe(true)
    expect(degradeCodes(r.json)).toEqual(['SYMLINK_OUTSIDE_ROOT'])
    expect(r.json!.agentAction).not.toBe('proceed')
    expect(r.code).toBe(1)
  })

  it('a note beside a real stop: the stop decides (DO_NOT_SHIP), the note is still listed', async () => {
    const dir = mkTree({ ...STARTER, 'public/data.bin': blob(), 'lib/bad.js': Buffer.concat([Buffer.from('const s = "'), Buffer.from([0xc3, 0x28]), Buffer.from('"\n')]) }, { git })
    const r = await scanJson(dir, args)
    expect(r.json!.recommendation).toBe('DO_NOT_SHIP')
    expect(degradeCodes(r.json)).toEqual(['INVALID_UTF8'])
    expect(noteCodes(r.json)).toEqual(['UNSCANNED_UNKNOWN_BINARY'])
    expect(r.code).toBe(1)
  })

  it('a clean starter with nothing unscanned is still SAFE_TO_SHIP', async () => {
    const dir = mkTree({ ...STARTER }, { git })
    const r = await scanJson(dir, args)
    expect(r.json!.recommendation).toBe('SAFE_TO_SHIP')
    expect(r.code).toBe(0)
  })
})

describe('a file over the 8 MB ceiling', () => {
  it('is a listed note: REVIEW_BEFORE_SHIP, exit 0 with --strict', async () => {
    const dir = mkTree({ ...STARTER, 'public/huge.js': 'x'.repeat(9_000_000) })
    const r = await scanJson(dir, ['--strict'])
    expect(r.json!.recommendation).toBe('REVIEW_BEFORE_SHIP')
    expect(noteCodes(r.json)).toEqual(['FILE_TOO_LARGE'])
    expect(r.code).toBe(0)
  })
})

describe('the screen and the quiet line', () => {
  it('say REVIEW BEFORE SHIP, name the file and say nothing blocks', async () => {
    const dir = mkTree({ ...STARTER, 'public/data.bin': blob() })
    const human = await runCli(['scan', dir])
    const first = human.stdout.split('\n')[0]
    expect(first).toMatch(/^REVIEW BEFORE SHIP · 0 findings · /)
    expect(human.stdout).toContain('public/data.bin')
    expect(human.stdout).toMatch(/Nothing here blocks a push/)
    expect(human.stdout).toMatch(/Next: look at the 1 file not scanned/)
    const quiet = await runCli(['scan', dir, '--quiet'])
    expect(quiet.stdout).toContain('verdict=REVIEW_BEFORE_SHIP')
    expect(quiet.stdout).toContain('incomplete=no')
    expect(quiet.stdout).toContain('notScanned=1')
  })

  it('the next steps name the file as a non-blocking coverage step', async () => {
    const dir = mkTree({ ...STARTER, 'public/data.bin': blob() })
    const r = await scanJson(dir)
    const step = r.json!.nextSteps.find((s: { kind: string; file?: string }) => s.kind === 'coverage' && s.file === 'public/data.bin')
    expect(step).toMatchObject({ blocking: false, askUser: false })
  })
})
