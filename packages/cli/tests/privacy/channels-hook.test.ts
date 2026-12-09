/**
 * Privacy gate, the installed hooks: the git pre-push hook that `shipguard setup --agent git` writes is run by a real
 * `git push` to a local bare remote, and the Claude Code hook script that `setup --agent claude` writes is run with the
 * hook input an agent host sends. The text the hook prints (stdout and stderr, block and pass), the files the gate leaves
 * in the repo, and the files in the home folder are checked against every seed.
 */
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { cliPath } from '../helpers/cli-fixture.js'
import { cleanupPrivacyTrees, git, mkSeededRepo, nameCarrierFiles, titleCarrierFiles } from './project.js'
import { cleanupPrivacyHomes, cliEnv, filesBelow, leaksOfFiles, leaksOfRun, mkHome, mkShimBin, runCli, runProgram, type Spawned } from './run.js'
import { formatLeaks, type Leak } from './seeds.js'

vi.setConfig({ testTimeout: 180_000, hookTimeout: 300_000 })

interface Hooked {
  repo: string
  home: string
  push: Spawned
  claudeBlock: Spawned
  files: ReturnType<typeof filesBelow>
}

async function hookRuns(repo: string): Promise<Hooked> {
  const home = mkHome()
  const bin = mkShimBin()
  const env = cliEnv(home, { PATH: `${bin}:${process.env.PATH ?? ''}` })
  const remote = mkdtempSync(join(tmpdir(), 'sg-privacy-remote-'))
  git(remote, 'init', '-q', '--bare', '-b', 'main')
  git(repo, 'remote', 'add', 'origin', remote)
  const g = await runCli(['setup', '--agent', 'git', '--yes'], { cwd: repo, home, env: { PATH: env.PATH } })
  const c = await runCli(['setup', '--agent', 'claude', '--yes'], { cwd: repo, home, env: { PATH: env.PATH } })
  expect(existsSync(join(repo, '.git', 'hooks', 'pre-push')), `git hook installed (setup said: ${g.stdout}${g.stderr})`).toBe(true)
  expect(existsSync(join(repo, '.claude', 'hooks', 'shipguard-gate.sh')), `claude hook installed (setup said: ${c.stdout}${c.stderr})`).toBe(true)
  // A real push through the installed hook.
  const push = await runProgram('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'push', 'origin', 'main'], { cwd: repo, env })
  // The Claude Code hook, run the way the host runs it: the tool input on stdin.
  const input = JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git push origin main' }, cwd: repo })
  const claudeBlock = await runProgram('sh', [join(repo, '.claude', 'hooks', 'shipguard-gate.sh')], { cwd: repo, env: { ...env, CLAUDE_PROJECT_DIR: repo }, input })
  const files = [
    ...filesBelow(join(repo, '.shipguard'), 'project'),
    ...filesBelow(join(home, '.config'), 'home-config'),
    ...filesBelow(join(home, '.shipguard'), 'home-shipguard'),
  ]
  return { repo, home, push, claudeBlock, files }
}

const leaksOfHooks = (h: Hooked): Leak[] => [
  ...leaksOfRun('git-push-hook', h.push),
  ...leaksOfRun('claude-hook', h.claudeBlock),
  ...leaksOfFiles(h.files),
]
const only = (leaks: Leak[], kind: Leak['kind']): Leak[] => leaks.filter((l) => l.kind === kind)

let content: Hooked
let names: Hooked
let titles: Hooked

beforeAll(async () => {
  cliPath()
  content = await hookRuns(mkSeededRepo())
  names = await hookRuns(mkSeededRepo(nameCarrierFiles(), { content: false }))
  titles = await hookRuns(mkSeededRepo({ ...titleCarrierFiles(), ...nameCarrierFiles() }, { content: false }))
})
afterAll(() => { cleanupPrivacyTrees(); cleanupPrivacyHomes() })

describe('the hooks ran and blocked the seeded project', () => {
  it('the push was blocked by the installed pre-push hook and the hook text names the findings', () => {
    for (const h of [content, names]) {
      expect(h.push.code, `push output: ${h.push.stdout}${h.push.stderr}`).not.toBe(0)
      expect(h.push.stderr).toMatch(/SHIPGUARD BLOCKED|DO NOT SHIP|shipguard-gate: code=/)
    }
  })

  it('the Claude Code hook blocked the push too (exit 2) with the gate text', () => {
    for (const h of [content, names]) {
      expect(h.claudeBlock.code, `${h.claudeBlock.stdout}${h.claudeBlock.stderr}`).toBe(2)
      expect(h.claudeBlock.stderr).toContain('shipguard-gate: code=')
    }
  })

  it('the gate left its report in the repo', () => {
    expect(content.files.some((f) => f.name.startsWith('project:reports/'))).toBe(true)
  })
})

describe('secrets and payloads in source, agent config and lockfiles: no seed in any hook output', () => {
  it('git push hook: stdout, stderr', () => {
    expect(formatLeaks(leaksOfRun('git-push-hook', content.push))).toBe('')
  })

  it('Claude Code hook: stdout, stderr', () => {
    expect(formatLeaks(leaksOfRun('claude-hook', content.claudeBlock))).toBe('')
  })

  it('files the gate wrote in the repo and the home folder', () => {
    expect(formatLeaks(leaksOfFiles(content.files))).toBe('')
  })
})

describe('payloads in FILE NAMES, through the hooks', () => {
  it('no seeded secret in any hook output or file', () => {
    expect(formatLeaks(only(leaksOfHooks(names), 'secret'))).toBe('')
  })

  // The gate text and the report the gate copies print a repo file name only through core/safe-text.ts `cleanPath`: a newline in
  // a name cannot start a forged `shipguard-gate:` line in the text an agent reads.
  it('no forged agent line in any hook output', () => {
    expect(formatLeaks(only(leaksOfHooks(names), 'forged-line'))).toBe('')
  })

  it('no raw hidden character in any hook output or file', () => {
    expect(formatLeaks(only(leaksOfHooks(names), 'hidden-char'))).toBe('')
  })
})

// Paths the checks repeat inside the words of a finding (a malformed package.json in a hostile folder, a wildcard origin in a
// hostile config file, an admin page): the gate text and the report the gate copies hold them with visible escapes only.
describe('payloads in FILE NAMES that the finding words repeat, through the hooks', () => {
  it('no forged agent line, no raw hidden character and no secret in any hook output or file', () => {
    expect(titles.push.code).not.toBe(0)
    expect(formatLeaks(only(leaksOfHooks(titles), 'forged-line'))).toBe('')
    expect(formatLeaks(only(leaksOfHooks(titles), 'hidden-char'))).toBe('')
    expect(formatLeaks(only(leaksOfHooks(titles), 'secret'))).toBe('')
  })
})
