/**
 * The fact key list is a contract with the served rulebook: rows may only match keys named here. The hash pins the list;
 * changing a key changes the hash, and the rulebook side must copy the new list in the same release.
 */
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { CONTRACT_AREAS, contractKeyText, FACT_CONTRACT } from '../../../../src/modules/agent-card/facts/contract.js'

describe('fact contract', () => {
  it('the key list is pinned', () => {
    expect(Object.keys(FACT_CONTRACT).length).toBe(103)
    expect(createHash('sha256').update(contractKeyText()).digest('hex')).toBe('5f510b02a4af109d926a6e3bfb3ffb4e2a565bfa346ded43d88a9060b38d05ae')
  })

  it('every key is dotted (the eight one-word keys excepted), plain and has a known area and read type', () => {
    const oneWord = new Set(['key-file-project-found', 'key-file-home-found', 'sandbox-unsandboxed-retry-open', 'sandbox-fail-open', 'hook-fetch-pipe', 'server-version-not-fixed', 'server-token-typed-in', 'skill-broad-tools'])
    for (const [key, e] of Object.entries(FACT_CONTRACT)) {
      expect(key).toMatch(oneWord.has(key) ? /^[a-z][a-z0-9-]*$/ : /^[a-z][a-z0-9-]*(\.[a-z0-9-]+)+$/)
      expect(key.length).toBeLessThanOrEqual(64)
      expect(CONTRACT_AREAS).toContain(e.area)
      expect(['direct', 'pattern']).toContain(e.read)
    }
  })

  it('the key text is sorted, one key per line, with a final newline', () => {
    const t = contractKeyText()
    expect(t.endsWith('\n')).toBe(true)
    const lines = t.slice(0, -1).split('\n')
    expect(lines).toEqual([...lines].sort())
    expect(new Set(lines).size).toBe(lines.length)
  })
})
