/**
 * The shipped Free bundle is the one the rulebook cut produced: 33 rules, none that blocks.
 * The hash below is the contentHash of that bundle. A change to packages/cli/rules/free-bundle.json that is not a
 * deliberate re-sync fails here until the pin is updated in the same commit. The hash is recomputed from the rules
 * (the header field alone proves nothing: an edited rule with an untouched header must fail).
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const PINNED_CONTENT_HASH = 'sha256:f1877f32f9a13a291c9ecbc08aab0f1bfe42659a5d41979c9a2ea7ba5e4de843'
const PINNED_RULE_COUNT = 33

const bundle = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'rules', 'free-bundle.json'), 'utf-8'),
) as { contentHash: string; ruleCount: number; rules: Array<{ id: string; action?: string }> }

/** Object keys sorted recursively, so the hash does not depend on key order. Same algorithm the rulebook build uses. */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`
}

describe('free-bundle.json is the pinned platform bundle', () => {
  it('has the pinned contentHash and rule count', () => {
    expect(bundle.contentHash).toBe(PINNED_CONTENT_HASH)
    expect(bundle.ruleCount).toBe(PINNED_RULE_COUNT)
    expect(bundle.rules).toHaveLength(PINNED_RULE_COUNT)
  })

  it('the hash recomputed over the rules equals the header field and the pin', () => {
    const recomputed = 'sha256:' + createHash('sha256').update(stableStringify(bundle.rules)).digest('hex')
    expect(recomputed).toBe(bundle.contentHash)
    expect(recomputed).toBe(PINNED_CONTENT_HASH)
  })

  it('carries no rule with action block, and none of the three removed rules', () => {
    expect(bundle.rules.filter((r) => r.action === 'block').map((r) => r.id)).toEqual([])
    const ids = new Set(bundle.rules.map((r) => r.id))
    for (const gone of ['generic.cors.wildcard-origin', 'generic.cors.reflected-origin', 'generic.config.debug-mode-enabled']) {
      expect(ids.has(gone), gone).toBe(false)
    }
  })
})
