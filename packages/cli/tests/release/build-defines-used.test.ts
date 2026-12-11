// Every compile-time define in tsup.config.ts is read somewhere in src/: a define nothing reads is dead build config.
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const walk = (d: string): string[] =>
  readdirSync(d).flatMap((n) => {
    const p = join(d, n)
    return statSync(p).isDirectory() ? walk(p) : p.endsWith('.ts') ? [p] : []
  })

describe('build defines', () => {
  it('each __NAME__ define in tsup.config.ts is used in src/', () => {
    const cfg = readFileSync(join(__dirname, '..', '..', 'tsup.config.ts'), 'utf-8')
    const names = [...cfg.matchAll(/^\s*(__[A-Z0-9_]+__):/gm)].map((m) => m[1]!)
    expect(names.length).toBeGreaterThan(0)
    const src = walk(join(__dirname, '..', '..', 'src')).map((f) => readFileSync(f, 'utf-8')).join('\n')
    expect(names.filter((n) => !src.includes(n))).toEqual([])
  })
})
