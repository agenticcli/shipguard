import { describe, it, expect } from 'vitest'
import { globMatches, MAX_GLOB_CHARS } from '../../../src/modules/agent-card/resolve-claude.js'
import { classifyLaunch, classifyShellLine, classifyEnvValue, classifyRemoteUrl, fetchesAndRuns, splitWords } from '../../../src/modules/agent-card/launch-forms.js'
import { classifyRule, parseRule, ruleReach } from '../../../src/modules/agent-card/run-anything.js'
import { parseFrontmatter, toolName } from '../../../src/modules/agent-card/depth-common.js'
import { parseRules } from '../../../src/modules/agent-card/depth-codex.js'
import { decodeRow, validateRow } from '../../../src/modules/fact-rows/rows.js'
import { inRange } from '../../../src/modules/fact-rows/engine.js'
import { denyCoversFile, denyCoversWrite } from '../../../src/modules/agent-card/deny-match.js'
import { trimTrailingSlashes } from '../../../src/utils/trim-slashes.js'
import { printable } from '../../../src/modules/change-guard/printable.js'

// Text taken from a person's files or from served data is not trusted: no pattern may take long on 50,000 hostile characters.
const N = 50_000
const HOSTILE: Record<string, string> = {
  stars: '*'.repeat(N),
  starsThenNewline: '*'.repeat(N) + '\nx',
  slashes: '/'.repeat(N) + 'x',
  spaces: ' '.repeat(N) + 'x',
  dirsGlob: '**/'.repeat(N / 3) + 'x',
  anyGlob: '**a'.repeat(N / 3),
  openRef: '${A:-'.repeat(N / 5),
  backticks: '`sudo '.repeat(N / 6),
  backslashes: '\\'.repeat(N),
  parens: '('.repeat(N),
  closeParens: 'Bash(' + 'a('.repeat(N / 2),
  quotes: '"'.repeat(N),
  hashes: ' #'.repeat(N / 2),
  colons: 'a:'.repeat(N / 2),
  dots: '1.'.repeat(N / 2),
  dashes: '--a'.repeat(N / 3),
  mixed: 'a/b c\td\n'.repeat(N / 8),
}
const LIMIT_MS = 1000

function slowest(fn: (s: string) => unknown): { name: string; ms: number } {
  let worst = { name: '', ms: 0 }
  for (const [name, text] of Object.entries(HOSTILE)) {
    const t = performance.now()
    fn(text)
    const ms = performance.now() - t
    if (ms > worst.ms) worst = { name, ms }
  }
  return worst
}

const FUNCTIONS: Record<string, (s: string) => unknown> = {
  globMatchesAsGlob: (s) => globMatches(s.slice(0, MAX_GLOB_CHARS), '/home/user/.ssh/id_rsa/a/b/c/d/e/f/g/h/i/j/k/l/m/n/o/p/q/r/s/t/u/v/w/x/y/z'),
  globMatchesAsFile: (s) => globMatches('/**/**/**/**/**/**/**/**/*a*a*a*a*a*a*a*b', s),
  splitWords: (s) => splitWords(s),
  classifyShellLine: (s) => classifyShellLine(s),
  classifyShellLineAfterWord: (s) => classifyShellLine(`npx -y ${s}`),
  classifyLaunch: (s) => classifyLaunch('npx', ['-y', s]),
  classifyLaunchDocker: (s) => classifyLaunch('docker', ['run', '-v', s, s]),
  fetchesAndRuns: (s) => fetchesAndRuns(s),
  classifyEnvValue: (s) => classifyEnvValue('API_TOKEN', s),
  classifyRemoteUrl: (s) => classifyRemoteUrl(`https://${s}`),
  parseRule: (s) => parseRule(s),
  classifyRule: (s) => classifyRule(`Bash(${s})`),
  classifyRuleBare: (s) => classifyRule(s),
  ruleReach: (s) => ruleReach(`Bash(${s})`),
  parseFrontmatter: (s) => parseFrontmatter(`---\n${s}\n---\nbody`),
  toolName: (s) => toolName(s),
  parseRules: (s) => parseRules(s),
  decodeRow: (s) => decodeRow(s),
  validateRow: (s) => validateRow({ id: s, agent: s, vendorDoc: [{ url: s, readOn: s }] }),
  inRange: (s) => inRange('1.2.3', s),
  printable: (s) => printable(s),
  denyCoversFileRule: (s) => denyCoversFile([{ rule: `Edit(${s})`, layer: 'user' }, { rule: `Write(${s})`, layer: 'project' }], { abs: '/work/app/.claude/settings.json', rel: '.claude/settings.json', projectRoot: '/work/app', home: '/home/u' }, 'linux'),
  denyCoversFileTarget: (s) => denyCoversFile([{ rule: 'Edit(**/*.json)', layer: 'user' }, { rule: 'Edit(/work/app/.claude/*)', layer: 'project' }], { abs: `/work/app/${s}`, projectRoot: '/work/app', home: '/home/u' }, 'linux'),
}

// A folder name or a rule made of 50,000 slashes: the trailing-slash trim and the deny matcher stay fast (the trim was a regex
// that took seconds on such a run).
describe('trailing slashes', () => {
  const run = (f: () => unknown): number => {
    const t0 = performance.now()
    f()
    return performance.now() - t0
  }
  it('trimTrailingSlashes handles 50,000 slashes at once and keeps the rest', () => {
    expect(run(() => trimTrailingSlashes('/'.repeat(N)))).toBeLessThan(100)
    expect(trimTrailingSlashes('/'.repeat(N))).toBe('')
    expect(trimTrailingSlashes('/a/b///')).toBe('/a/b')
    expect(trimTrailingSlashes('/a/b')).toBe('/a/b')
    expect(trimTrailingSlashes(`${'/'.repeat(N)}x`)).toBe(`${'/'.repeat(N)}x`)
  })
  it('the deny matcher finishes with 50,000 slashes in the project folder, the path and the rule', () => {
    const slashes = '/'.repeat(N)
    const rules = [{ rule: `Edit(${slashes}x)`, layer: 'user' }, { rule: `Edit(${slashes})`, layer: 'project' }]
    expect(run(() => denyCoversWrite(rules, `${slashes}x`, `/work/app${slashes}`, 'linux'))).toBeLessThan(1000)
    expect(run(() => denyCoversFile(rules, { abs: `/home/u/.config/shipguard${slashes}/lock`, projectRoot: `/work/app${slashes}`, home: '/home/u' }, 'linux'))).toBeLessThan(1000)
  })
})

describe('hostile input: no pattern over text from a file or a served row takes long', () => {
  for (const [name, fn] of Object.entries(FUNCTIONS)) {
    it(`${name} finishes 50,000 hostile characters in under a second`, () => {
      const w = slowest(fn)
      expect(w.ms, `${name} on "${w.name}" took ${Math.round(w.ms)} ms`).toBeLessThan(LIMIT_MS)
    }, 60_000)
  }
})

describe('globMatches (the path glob of a Read rule)', () => {
  const cases: [string, string, boolean][] = [
    ['/home/u/.ssh/**', '/home/u/.ssh/id_rsa', true],
    ['/home/u/.ssh/**', '/home/u/.ssh/a/b/id', true],
    ['/home/u/.ssh/**', '/home/u/.sshx/id', false],
    ['/w/app/**/.env', '/w/app/.env', true],
    ['/w/app/**/.env', '/w/app/a/b/.env', true],
    ['/w/app/**/.env', '/w/app/a/b/.envx', false],
    ['/w/app/*.env', '/w/app/a.env', true],
    ['/w/app/*.env', '/w/app/a/b.env', false],
    ['/w/app/.env?', '/w/app/.env1', true],
    ['/w/app/.env?', '/w/app/.env/', false],
    ['/w/app/.env.*', '/w/app/.env.local', true],
    ['/w/app/.env', '/w/app/.env', true],
    ['/w/app/a.b', '/w/app/axb', false],
    ['/w/app/(x)+[y]', '/w/app/(x)+[y]', true],
    ['/w/**x', '/w/a/b/zzx', true],
    ['/w/**x', '/w/a/b/zzy', false],
    ['**/**/x', 'x', true],
    ['**/**/x', 'a/b/x', true],
    ['**/**/x', 'a/b/y', false],
  ]
  for (const [glob, file, want] of cases) {
    it(`${glob} ${want ? 'names' : 'does not name'} ${file}`, () => {
      expect(globMatches(glob, file)).toBe(want)
    })
  }
  it('a short glob of many `**/` against a deep path that does not match finishes at once (the regex form ran for minutes)', () => {
    const t0 = performance.now()
    expect(globMatches(`/p/${'**/'.repeat(14)}z`, `/p/${'a/'.repeat(30)}q`)).toBe(false)
    expect(performance.now() - t0).toBeLessThan(1000)
  })
  it('a glob past the length cap matches nothing', () => {
    expect(globMatches('*'.repeat(MAX_GLOB_CHARS + 1), 'a')).toBe(false)
  })
})
