import { describe, it, expect } from 'vitest'
import { runProRules } from '../../src/core/pro-scanner.js'
import type { QualityGateRule, FileInfo, Policy } from '@agenticcli/shared'

const makeRule = (fileGlob: string): QualityGateRule => ({
  id: 'test-dot-folder-rule',
  framework: ['generic'],
  category: 'secrets',
  tier: 'pro',
  severity: 'high',
  matcher: {
    type: 'pattern',
    fileGlob,
    patterns: ['MARKER_TEXT'],
    antiPatterns: [],
  },
  explanation: 'Marker text found.',
  recommendation: 'Remove the marker text.',
})

const makeFile = (relativePath: string): FileInfo => ({
  path: `/project/${relativePath}`,
  content: 'MARKER_TEXT\n',
  relativePath,
})

const POLICY: Policy = { maxHighFindings: 0 } as unknown as Policy

const run = (fileGlob: string, relativePath: string) =>
  runProRules([makeRule(fileGlob)], [makeFile(relativePath)], POLICY)

describe('rule fileGlob matching reaches files inside dot-folders', () => {
  it.each([
    ['**/SKILL.md', '.claude/skills/demo/SKILL.md'],
    ['**/SKILL.md', '.agents/skills/demo/SKILL.md'],
    ['**/*.md', '.codex/notes/readme.md'],
    ['**/*.json', '.claude/nested/deep/settings.local.json'],
    ['**/*.yml', '.github/workflows/ci.yml'],
  ])('glob %s matches %s', (glob, path) => {
    expect(run(glob, path)).toHaveLength(1)
  })

  it('explicit dot-folder globs still match', () => {
    expect(run('.claude/settings.json', '.claude/settings.json')).toHaveLength(1)
    expect(run('**/.claude/skills/**/SKILL.md', 'pkg/.claude/skills/x/SKILL.md')).toHaveLength(1)
  })

  it('plain (non-dot) paths still match as before', () => {
    expect(run('**/SKILL.md', 'skills/demo/SKILL.md')).toHaveLength(1)
    expect(run('**/*.ts', 'src/app.ts')).toHaveLength(1)
  })

  it('does not match files whose extension or name differs', () => {
    expect(run('**/SKILL.md', '.claude/skills/demo/OTHER.md')).toHaveLength(0)
    expect(run('**/*.json', '.claude/skills/demo/SKILL.md')).toHaveLength(0)
  })
})

describe('file collection still skips ignored folders while reaching dot-folders', () => {
  it('collects .claude/ files, never node_modules/ or .git/ files', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { readFiles } = await import('../../src/utils/fs.js')
    const dir = mkdtempSync(join(tmpdir(), 'sg-dotfolder-'))
    try {
      for (const rel of ['.claude/skills/demo/SKILL.md', 'node_modules/pkg/.claude/SKILL.md', '.git/info/SKILL.md']) {
        mkdirSync(join(dir, rel, '..'), { recursive: true })
        writeFileSync(join(dir, rel), 'MARKER_TEXT\n')
      }
      const res = await readFiles(dir, ['**/*'], [])
      const seen = res.files.map((f) => f.relativePath).sort()
      expect(seen).toEqual(['.claude/skills/demo/SKILL.md'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
