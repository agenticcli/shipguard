/**
 * A Pro finding's title is the rule's own title, whole. It used to be cut at the first "."
 * (`explanation.split('.')[0]`), so "Secret in next.config.js" became "Secret in next".
 */
import { describe, it, expect } from 'vitest'
import { runProRules } from '../../src/core/pro-scanner.js'
import type { QualityGateRule, FileInfo, Policy } from '@agenticcli/shared'

const policy: Policy = {
  version: 1,
  project: { name: 'test', framework: 'generic', risk_profile: 'standard' },
  scan: { changed_files_only: false, generate_report: false },
  block: [], warn: [], ignore: { paths: [] },
  report: { output: 'report.md', format: 'markdown' },
}

function rule(title: string): QualityGateRule {
  // The Pro path sets explanation equal to the title (see fetchProRules).
  return {
    id: 'test.generic.title',
    title,
    framework: ['generic'],
    category: 'config',
    tier: 'pro',
    severity: 'high',
    confidence: 'HIGH',
    action: 'warn',
    matcher: { type: 'pattern', fileGlob: '**/*.ts', patterns: ['BAD_THING'], antiPatterns: [], flags: 'i' },
    explanation: title,
    recommendation: '',
  } as unknown as QualityGateRule
}

const file: FileInfo = { path: '/x/a.ts', relativePath: 'a.ts', content: 'const a = BAD_THING\n' }

describe('Pro finding title', () => {
  it.each([
    'Server secret exposed in next.config.js',
    'Wildcard origin allowed, e.g. for all callers',
    'Plain title without a dot',
  ])('keeps the whole title: %s', (title) => {
    const findings = runProRules([rule(title)], [file], policy)
    expect(findings).toHaveLength(1)
    expect(findings[0].title).toBe(title)
  })

  it('falls back to the first sentence only for a rule with no title', () => {
    const r = rule('x') as unknown as Record<string, unknown>
    delete r['title']
    r['explanation'] = 'First sentence. Second sentence.'
    const findings = runProRules([r as unknown as QualityGateRule], [file], policy)
    expect(findings[0].title).toBe('First sentence')
  })
})
