// lowerFakeKeyConfidence judges the REPO's paths. A virtual path (`@pkg/docs/...`) carries a name chosen by a package
// or an MCP server, so a `docs` or `test` segment in it must never make a secret non-blocking.
import { describe, expect, it } from 'vitest'
import type { Finding } from '@agenticcli/shared'
import { lowerFakeKeyConfidence } from '../../src/core/tidy-findings.js'

// A stand-in value (repeated characters), assembled at runtime so no key-shaped literal sits in the source.
const standIn = ['sk', 'live', 'a'.repeat(24)].join('_')

const secret = (file: string): Finding => ({
  id: 'generic.secrets.test', title: 't', severity: 'high', category: 'secrets', file, line: 1, column: 1,
  evidence: standIn, explanation: 'e', recommendation: 'r', blocking: true, confidence: 'HIGH',
})

describe('lowerFakeKeyConfidence and virtual paths', () => {
  it('control: a stand-in key in a REAL docs file goes LOW and non-blocking', () => {
    const f = secret('docs/keys.md')
    expect(lowerFakeKeyConfidence([f])).toBe(1)
    expect(f.confidence).toBe('LOW')
    expect(f.blocking).toBe(false)
  })

  it('a stand-in key under a VIRTUAL docs/test path goes LOW but stays blocking', () => {
    for (const file of ['@pkg/docs/keys.md', '@mcp-desc/test/tool', '@change/examples/a.md']) {
      const f = secret(file)
      lowerFakeKeyConfidence([f])
      expect(f.confidence, file).toBe('LOW')
      expect(f.blocking, file).toBe(true)
    }
  })

  it('a REAL file under a reserved folder, given as /@pkg/..., is judged like any real file', () => {
    const f = secret('/@pkg/docs/keys.md')
    lowerFakeKeyConfidence([f])
    expect(f.blocking).toBe(false)
  })
})
