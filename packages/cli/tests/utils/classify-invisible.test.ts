/**
 * Invisible characters (zero-width evasion): one extra, stripped reading; the raw reading stays.
 * Fixture characters are written as escapes so the file shows what is tested.
 */
import { describe, it, expect } from 'vitest'
import { classifyFile, stripInvisible, type ClassifyResult } from '../../src/utils/classify.js'

const KEY = 'AKIAIOSFODNN7EXAMPLE'
const buf = (s: string): Buffer => Buffer.from(s, 'utf8')
const texts = (r: ClassifyResult): string[] => {
  if (r.kind !== 'text') throw new Error(`expected text, got ${r.kind}`)
  return r.texts.map((t) => t.text)
}

describe('stripInvisible', () => {
  it.each([
    ['ZWSP', '\u200B'], ['ZWNJ', '\u200C'], ['ZWJ', '\u200D'], ['LRM', '\u200E'], ['RLM', '\u200F'],
    ['word joiner', '\u2060'], ['invisible times', '\u2062'], ['soft hyphen', '\u00AD'], ['BOM mid-text', '\uFEFF'],
    ['variation selector', '\uFE0F'], ['bidi override', '\u202E'], ['isolate', '\u2066'], ['Hangul filler', '\u3164'],
    ['combining grapheme joiner', '\u034F'], ['tag character', '\u{E0041}'], ['variation selector supplement', '\u{E0100}'],
  ])('removes %s', (_n, ch) => {
    expect(stripInvisible(`AK${ch}IA${ch}${ch}XYZ`)).toBe('AKIAXYZ')
  })

  it('keeps newlines, tabs, spaces and ordinary non-ASCII text', () => {
    const s = 'a\tb c\nd\r\ne café 中文 \u{1F600}'
    expect(stripInvisible(s)).toBe(s)
  })
})

describe('classifyFile adds a stripped reading only when needed', () => {
  it('a plain file gets exactly one reading', () => {
    expect(texts(classifyFile(buf(`AWS_ACCESS_KEY_ID=${KEY}\n`)))).toEqual([`AWS_ACCESS_KEY_ID=${KEY}\n`])
  })

  it('a key split by ZWSP: raw reading kept, stripped reading holds the key, same line count', () => {
    const raw = `AWS_ACCESS_KEY_ID=AKIA\u200BIOSFODNN7\u200BEXAMPLE\nline2\n`
    const t = texts(classifyFile(buf(raw)))
    expect(t).toHaveLength(2)
    expect(t[0]).toBe(raw)
    expect(t[1]).toBe(`AWS_ACCESS_KEY_ID=${KEY}\nline2\n`)
    expect(t[1].split('\n')).toHaveLength(raw.split('\n').length)
  })

  it('works for a UTF-16 file too', () => {
    const raw = `KEY=AKIA\u200BIOSFODNN7EXAMPLE\n`
    const r = classifyFile(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(raw, 'utf16le')]))
    expect(texts(r).some((x) => x.includes(KEY))).toBe(true)
  })

  it('marks the extra reading and does not duplicate it', () => {
    const r = classifyFile(buf('a\u200Bb\u200Bc'))
    if (r.kind !== 'text') throw new Error('text expected')
    expect(r.texts.map((t) => t.invisibleStripped ?? false)).toEqual([false, true])
  })

  it('false-alarm guard: emoji joiners, Persian ZWNJ and a leading BOM add no secret-shaped text', () => {
    const legit = '\uFEFF\u{1F468}\u200D\u{1F469}\u200D\u{1F467} \u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645 \u2764\uFE0F ok\n'
    const t = texts(classifyFile(buf(legit)))
    for (const x of t) expect(x).not.toMatch(/AKIA|sk_live|eval\(/)
    expect(t[0]).not.toContain('\uFEFF')
  })
})
