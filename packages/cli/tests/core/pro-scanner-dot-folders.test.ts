/**
 * Purpose: a rule's `**` fileGlob must reach agent setup files in dot-folders (.claude, .codex, .devcontainer, and the
 * root .mcp.json), where setup files live, WITHOUT changing what any rule matches anywhere else. Dot matching is on
 * only under those places; elsewhere (.github, .vscode, .eslintrc.js, nested .next/.venv/.cache/.turbo) the match must
 * equal the plain no-dot match, which the bundled Free rules are checked against here (expected set computed from the
 * no-dot matcher, not hand-written). A file inside an ignored folder (node_modules, .git, .next ...) never matches,
 * also under the listed places.
 */
import { describe, it, expect } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { minimatch } from 'minimatch'
import { runProRules, fileGlobMatches } from '../../src/core/pro-scanner.js'
import { loadBundledRules } from '../../src/core/bundled-rules.js'
import { readFiles } from '../../src/utils/fs.js'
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

/** Files outside the agent-setup places that must keep the old (no dot) match. */
const OUTSIDE = [
  '.github/workflows/ci.yml',
  '.vscode/settings.json',
  '.eslintrc.js',
  'pkg/.next/server/a.js',
  'pkg/.venv/lib/a.js',
  'pkg/.cache/a.js',
  'pkg/.turbo/a.js',
]

describe('rule fileGlob matching reaches files inside the agent-setup places', () => {
  it.each([
    ['**/SKILL.md', '.claude/skills/demo/SKILL.md'],
    ['**/*.md', '.codex/notes/readme.md'],
    ['**/*.json', '.claude/nested/deep/settings.local.json'],
    ['**/*.yml', '.devcontainer/docker-compose.yml'],
    ['**/*.json', '.devcontainer/devcontainer.json'],
    ['**/*.json', 'pkg/.claude/settings.json'],
    ['**/*.toml', 'a/b/.codex/config.toml'],
    ['**/*.json', 'pkg/.devcontainer/devcontainer.json'],
    ['**/*.json', '.mcp.json'],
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

describe('dot matching is limited to the agent-setup places', () => {
  it('other dot-folders behave as before: a `**` glob does not cross them', () => {
    for (const path of OUTSIDE.filter((p) => p !== '.eslintrc.js')) {
      expect(run('**/*', path)).toHaveLength(0)
    }
    expect(run('**/*.js', '.eslintrc.js')).toHaveLength(0)
    expect(run('**/*.json', 'pkg/.mcp.json')).toHaveLength(0) // .mcp.json counts only at the root
  })

  it('explicit globs for other dot-folders still match, as before', () => {
    expect(run('.github/workflows/*.yml', '.github/workflows/ci.yml')).toHaveLength(1)
  })

  it('bundled Free rules: (rule, file) matches equal the plain no-dot matcher on the regression fixture files', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sg-dotscope-'))
    try {
      const made = [...OUTSIDE, 'src/app.ts', 'package.json', 'docker-compose.yml']
      for (const rel of made) {
        mkdirSync(dirname(join(dir, rel)), { recursive: true })
        writeFileSync(join(dir, rel), 'x\n')
      }
      const collected = (await readFiles(dir, ['**/*'], [])).files.map((f) => f.relativePath)
      // Test the files the walk really collects, plus the fixture list itself, so the result does not depend on the walk alone.
      const fixture = [...new Set([...collected, ...made])].sort()
      const rules = loadBundledRules()
      expect(rules.length).toBeGreaterThan(0)
      const pairs = (match: (file: string, glob: string) => boolean): string[] =>
        rules.flatMap((r) => fixture.filter((f) => match(f, r.matcher.fileGlob)).map((f) => `${r.id} ${f}`)).sort()
      const expected = pairs((f, g) => minimatch(f, g)) // base-branch behavior, computed
      expect(pairs(fileGlobMatches)).toEqual(expected)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('nothing under an ignored folder matches, also under the listed places', () => {
    for (const path of [
      '.claude/node_modules/pkg/a.json',
      'pkg/.claude/node_modules/a.json',
      '.devcontainer/.git/config.json',
      '.codex/.venv/lib/a.json',
      '.claude/.next/server/a.json',
      'pkg/.devcontainer/vendor/a.json',
    ]) {
      expect(run('**/*.json', path)).toHaveLength(0)
      expect(run('**/*', path)).toHaveLength(0)
    }
  })
})

describe('file collection still skips ignored folders while reaching dot-folders', () => {
  it('collects .claude/ files, never node_modules/ or .git/ files', async () => {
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
