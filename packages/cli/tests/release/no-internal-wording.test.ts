// The source is public (and the package ships source maps), so comments must read for outside readers:
// no references to internal specs, build streams, work-package codes, review rounds or owner decisions.
// Fail-before / pass-after for the 0.13.1 wording cleanup.
import { describe, it, expect } from 'vitest'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const SRC = join(__dirname, '..', '..', 'src')
const ROOT = join(__dirname, '..', '..', '..', '..')
const SELF = __filename
const walk = (d: string, exts: string[] = ['.ts']): string[] =>
  readdirSync(d).flatMap((n) => {
    const p = join(d, n)
    return statSync(p).isDirectory() ? (n === 'node_modules' ? [] : walk(p, exts)) : exts.some((e) => p.endsWith(e)) && p !== SELF ? [p] : []
  })

const INTERNAL = [
  /\bspec \d{2}\b/i,
  /OUTPUT-SPEC/,
  /owner decision/i,
  /judge R\d/i,
  /\bplan A\d\b/,
  /\bW\d+[a-z]?\b/,
  /\bP0 STUB\b/,
  /\bWP-\d+[a-z]?\b/,
  /\(WP-\d+\)|\b\d\.\d+ item\b/,
  /plan section \d/i,
  /\bdesign \d\.\d\b/,
  /for every stream|their own streams|every stream uses/,
  /\bplan W\d/,
  /\bW\d[a-z]?[,)]/,
  /\bdecision A\d/,
  /\beval ledger/i,
  /\b(?:the|release|owner) go\b(?!-| (?:build|test|tool|module|run|vet|install|mod|get|1\.))/i,
  /release session|owner[- ]approved/i,
  /\bthe the\b/,
]

describe('public source comments carry no internal wording', () => {
  it('no comment line in src/ matches an internal-process pattern', () => {
    const hits: string[] = []
    for (const file of walk(SRC)) {
      readFileSync(file, 'utf-8').split('\n').forEach((line, i) => {
        if (!/^\s*(\/\/|\/\*|\*)/.test(line)) return
        for (const re of INTERNAL) if (re.test(line)) hits.push(`${file.slice(SRC.length + 1)}:${i + 1}: ${line.trim().slice(0, 100)}`)
      })
    }
    expect(hits).toEqual([])
  })

  // Tests, scripts, release files and the changelog are public too: here every line is read, not only comments.
  it('no line in tests/, scripts/, release/, .github/ or the changelog matches an internal-process pattern', () => {
    const files = [
      ...walk(join(__dirname, '..'), ['.ts', '.mjs']),
      ...['scripts', 'release', '.github'].flatMap((d) => (existsSync(join(ROOT, d)) ? walk(join(ROOT, d), ['.sh', '.mjs', '.ts', '.json', '.md', '.yml', '.allow']) : [])),
      join(__dirname, '..', '..', 'CHANGELOG.md'),
    ].filter((f) => existsSync(f))
    const hits: string[] = []
    for (const file of files) {
      readFileSync(file, 'utf-8').split('\n').forEach((line, i) => {
        for (const re of INTERNAL) if (re.test(line)) hits.push(`${file.slice(ROOT.length + 1)}:${i + 1}: ${line.trim().slice(0, 100)}`)
      })
    }
    expect(hits).toEqual([])
  })
  it('the widened check really catches a planted internal word in each path', () => {
    // Each sample is built from pieces at run time, so this file does not spell an internal phrase itself; every one still matches its pattern.
    const j = (...parts: string[]): string => parts.join('')
    const samples = [
      j('see the ', 'owner', ' decision', ' on this'), j('(plan ', 'W', '3)'), j('step ', 'W', '4b', ', then'), j('decision ', 'A', '6'), j('the eval', ' ledger'),
      j('waits for the ', 'go'), j('after the release ', 'go'), j('the owner ', 'go'), j('by the release', ' session'), j('an owner', '-approved command'), j('the ', 'the', ' output'),
      j('W', '12', ': after the publish'), j('decision ', 'A', '6 and ', 'W', '9b'), j('The ', 'go', ' message for a release'),
    ]
    for (const planted of samples) {
      expect(INTERNAL.some((re) => re.test(planted)), planted).toBe(true)
    }
    for (const dir of ['tests', 'scripts', 'release']) expect(existsSync(dir === 'tests' ? join(__dirname, '..') : join(ROOT, dir)), dir).toBe(true)
  })
})
