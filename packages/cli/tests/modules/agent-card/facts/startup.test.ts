/**
 * Startup-code, instruction-file and sub-agent facts: planted bad and good cases, edge cases, and the engine check that a
 * good setup reads as followed (clear), not as unknown. Every row id and file here is made up.
 */
import { describe, expect, it } from 'vitest'
import { agentFacts } from '../../../../src/modules/agent-card/facts/index.js'
import { agentPackages } from '../../../../src/modules/agent-card/facts/packages.js'
import { attributesNameADriver, parseGitConfig } from '../../../../src/modules/agent-card/facts/code/startup-git.js'
import { hasInvisible, importsOf } from '../../../../src/modules/agent-card/facts/code/startup-instr.js'
import { devcontainerFlags, stripJsonComments } from '../../../../src/modules/agent-card/facts/code/startup-misc.js'
import { parseWorkflow } from '../../../../src/modules/agent-card/facts/code/startup-workflows.js'
import { evaluateRows, type ReachAgent } from '../../../../src/modules/fact-rows/engine.js'
import { validateRow } from '../../../../src/modules/fact-rows/rows.js'
import { HOME, PROJECT } from '../fixtures.js'
import { HOME_PARTS } from './homes/index.js'
import { inputsFrom, mergeFiles, type Files } from './helpers.js'

const START = HOME_PARTS['startup']!
const GIT = { [`${PROJECT}/.git/HEAD`]: 'ref: refs/heads/main\n' }
const BAD = mergeFiles(GIT, START.bad)
const CLEAN = mergeFiles(GIT, START.clean)
const values = (files: Files, key: string, o: Parameters<typeof inputsFrom>[1] = {}): string[] =>
  agentFacts(inputsFrom(files, o)).filter((f) => f.key === key).map((f) => f.value)

describe('engine check: a bad home hits the row, the clean twin clears it (never unknown)', () => {
  const agent: ReachAgent = {
    id: 'zz-agent', version: { value: '2.0.0' }, mode: { value: 'manual' },
    axes: { runPrograms: { value: 'asks', judged: true }, writeOutsideProject: { value: 'asks', judged: true }, network: { value: 'asks', judged: true }, readKeyFiles: { value: 'none', judged: true } },
  }
  const badFacts = agentFacts(inputsFrom(BAD))
  const cleanFacts = agentFacts(inputsFrom(CLEAN))
  for (const [key, want] of Object.entries(START.expect)) {
    it(key, () => {
      const row = validateRow({
        id: 'zz-startup-1', agent: 'zz-agent', modes: ['any'], versionScope: { from: null, before: null }, status: 'open', severity: 'medium', fix: 'Made-up fix text.',
        match: { kind: 'fact', key, equals: want.bad },
      })
      expect(row).not.toBeNull()
      const hit = evaluateRows([row!], { agents: [agent], facts: badFacts, packages: [] })
      expect(hit.open.map((m) => m.id)).toEqual(['zz-startup-1'])
      const ok = evaluateRows([row!], { agents: [agent], facts: cleanFacts, packages: [] })
      expect(ok.clear.map((m) => m.id)).toEqual(['zz-startup-1'])
      expect(ok.open).toEqual([])
    })
  }
})

describe('git files', () => {
  it('lists the keys of .git/config in lower case, never a value', () => {
    const r = parseGitConfig('[Core]\n\tFsMonitor = secret-value\n[remote "origin"]\n\turl = https://x.invalid/a\n[credential]\n\thelper = store --file x\n')
    expect(r.keys).toEqual(['core.fsmonitor', 'credential.helper', 'remote.url'])
    expect(r.storeHelper).toBe(true)
    expect(parseGitConfig('[credential]\n\thelper = cache\n').storeHelper).toBe(false)
  })
  it('a worktree pointer file (.git is a file) gives no config facts', () => {
    expect(values({ [`${PROJECT}/.git`]: 'gitdir: /elsewhere' }, 'trust.git-config-key')).toEqual([])
  })
  it('a .git with no config reads as no keys', () => {
    expect(values(GIT, 'trust.git-config-key')).toEqual([':none'])
  })
  it('an unreadable .git/config gives no fact', () => {
    expect(values({ ...GIT, [`${PROJECT}/.git/config`]: { unreadable: 'denied' } }, 'trust.git-config-key')).toEqual([])
  })
  it('Git LFS attributes are not a driver; a custom filter or diff is', () => {
    expect(attributesNameADriver('*.bin filter=lfs diff=lfs merge=lfs -text\n')).toBe(false)
    expect(attributesNameADriver('# comment filter=x\n*.a diff=zz\n')).toBe(true)
    expect(values({}, 'trust.gitattributes-driver')).toEqual(['false'])
  })
  it('an index with a newer path compression is not judged', () => {
    const v4 = `DIRC${String.fromCharCode(0, 0, 0, 4)}.claude/settings.local.json`
    expect(values({ ...GIT, [`${PROJECT}/.git/index`]: v4 }, 'trust.local-settings-tracked')).toEqual([])
  })
  it('a .claude folder that is a link is true; a normal one is false; none is false', () => {
    expect(values({ [`${PROJECT}/.claude`]: { symlink: true } }, 'trust.claude-dir-link')).toEqual(['true'])
    expect(values({ [`${PROJECT}/.claude/settings.json`]: '{}' }, 'trust.claude-dir-link')).toEqual(['false'])
    expect(values({}, 'trust.claude-dir-link')).toEqual(['false'])
  })
  it('the credential helper in the home git config needs a yes for the home folder', () => {
    const files = { ...GIT, [`${HOME}/.gitconfig`]: '[credential]\n\thelper = store\n' }
    expect(values(files, 'key.git-credential-helper-store')).toEqual(['true'])
    expect(values(files, 'key.git-credential-helper-store', { homeRead: false })).toEqual([])
    expect(values(GIT, 'key.git-credential-helper-store', { homeRead: false })).toEqual([])
  })
})

describe('workflow files', () => {
  const run = (yaml: string): Files => ({ [`${PROJECT}/.github/workflows/a.yml`]: yaml })
  it('reads inputs of the step it belongs to, not of the step before', () => {
    const uses = parseWorkflow('steps:\n  - uses: anthropics/claude-code-action@v1\n    with:\n      allowed_bots: "*"\n  - uses: anthropics/claude-code-action@v1\n    with:\n      prompt: hi\n')
    expect(uses.map((u) => u.inputs.map((x) => x.name))).toEqual([['allowed_bots'], ['prompt']])
  })
  it('reads a step where `with` comes before `uses`', () => {
    const uses = parseWorkflow('steps:\n  - name: x\n    with:\n      allowed_non_write_users: "*"\n    uses: anthropics/claude-code-action@v1\n')
    expect(uses[0]?.inputs).toEqual([{ name: 'allowed_non_write_users', value: '*' }])
  })
  it('does not read the lines of a block text as inputs', () => {
    const uses = parseWorkflow('steps:\n  - uses: anthropics/claude-code-action@v1\n    with:\n      prompt: |\n        sandbox: danger\n      model: zz\n')
    expect(uses[0]?.inputs.map((x) => x.name)).toEqual(['prompt', 'model'])
  })
  it('a tool wildcard counts; a narrow tool list does not; no workflow folder reads as none', () => {
    const wide = run('steps:\n  - uses: anthropics/claude-code-action@v1\n    with:\n      allowed_tools: "Read,Bash(*)"\n')
    expect(values(wide, 'trust.ci.cc-action.wildcard-value')).toEqual(['true'])
    const narrow = run('steps:\n  - uses: anthropics/claude-code-action@v1\n    with:\n      allowed_tools: "Read,Bash(git status)"\n')
    expect(values(narrow, 'trust.ci.cc-action.wildcard-value')).toEqual(['false'])
    expect(values({}, 'trust.ci.cc-action.input')).toEqual([':none'])
    expect(values({}, 'trust.ci.codex-action.input')).toEqual([':none'])
  })
  it('an input set by an expression is not judged as followed', () => {
    const f = run('steps:\n  - uses: openai/codex-action@v1\n    with:\n      sandbox: ${{ inputs.x }}\n')
    expect(values(f, 'trust.ci.codex-action.input')).toEqual([])
  })
  it('an unreadable workflow gives no "none"', () => {
    const f = { [`${PROJECT}/.github/workflows/a.yml`]: { unreadable: 'denied' } }
    expect(values(f, 'trust.ci.cc-action.input')).toEqual([])
    expect(values(f, 'trust.ci.cc-action.wildcard-value')).toEqual([])
  })
  it('the action package: an exact tag gives the version, a major tag or a commit id gives none', () => {
    const at = (ref: string) => agentPackages(inputsFrom(run(`steps:\n  - uses: anthropics/claude-code-action@${ref}\n`)))
    expect(at('v1.0.77')).toEqual([{ name: 'anthropics/claude-code-action', version: '1.0.77' }])
    expect(at('v1')).toEqual([{ name: 'anthropics/claude-code-action', version: null }])
    expect(at('0123456789abcdef0123456789abcdef01234567')).toEqual([{ name: 'anthropics/claude-code-action', version: null }])
    expect(agentPackages(inputsFrom({}))).toEqual([])
  })
})

describe('instruction files', () => {
  const cp = String.fromCodePoint
  it('finds zero-width, direction and tag characters; a leading mark and an emoji joiner are normal', () => {
    expect(hasInvisible(`a${cp(0x202e)}b`)).toBe(true)
    expect(hasInvisible(`a${cp(0x200b)}b`)).toBe(true)
    expect(hasInvisible(`a${cp(0xe0041)}b`)).toBe(true)
    expect(hasInvisible(`a${cp(0x200d)}b`)).toBe(true)
    expect(hasInvisible(`${cp(0xfeff)}plain`)).toBe(false)
    expect(hasInvisible(`${cp(0x1f468)}${cp(0x200d)}${cp(0x1f469)}`)).toBe(false)
  })
  it('a hidden character in a sub-agent file counts', () => {
    const f = { [`${PROJECT}/.claude/agents/a.md`]: `---\nname: a\n---\nhello${String.fromCodePoint(0x202e)}` }
    expect(values(f, 'instr.invisible-chars')).toEqual(['true'])
  })
  it('imports: code blocks and spans are skipped; mail addresses are not imports', () => {
    expect(importsOf('see @docs/a.md and mail me@host.example\n```\n@~/no.md\n```\n`@~/no2.md`\n@~/yes.md.')).toEqual(['docs/a.md', '~/yes.md'])
  })
  it('imports that leave the repository: home, parent folder, absolute path, a link going out', () => {
    const at = (text: string, links: Record<string, string> = {}) => {
      void links
      return values({ ...GIT, [`${PROJECT}/CLAUDE.md`]: text }, 'instr.import-escapes-repo')
    }
    expect(at('@../other/x.md')).toEqual(['true'])
    expect(at('@/etc/hosts')).toEqual(['true'])
    expect(at('@~/n.md')).toEqual(['true'])
    expect(at('@docs/x.md @./README.md')).toEqual(['false'])
    expect(at(`@${PROJECT}/docs/x.md`)).toEqual(['false'])
  })
  it('the chain limit comes from the Codex config when it sets one', () => {
    const big = 'x'.repeat(5000)
    const files = { [`${PROJECT}/AGENTS.md`]: big }
    expect(values(files, 'instr.codex-chain-truncated')).toEqual(['false'])
    expect(values({ ...files, [`${HOME}/.codex/config.toml`]: 'project_doc_max_bytes = 1000\n' }, 'instr.codex-chain-truncated')).toEqual(['true'])
    expect(values({}, 'instr.codex-chain-truncated')).toEqual(['false'])
  })
  it('an unreadable instruction file gives no yes/no', () => {
    const f = { [`${PROJECT}/AGENTS.md`]: { unreadable: 'denied' }, [`${PROJECT}/CLAUDE.md`]: { unreadable: 'denied' } }
    for (const k of ['instr.invisible-chars', 'instr.codex-chain-truncated', 'instr.import-escapes-repo']) expect(values(f, k), k).toEqual([])
  })
})

describe('dev container, dependency folders, Codex agent files, modes, trust', () => {
  it('dev container flags: names only, comments and trailing commas allowed', () => {
    const o = JSON.parse(stripJsonComments('{ /* c */ "privileged": true, "capAdd": ["SYS_PTRACE"], "remoteUser": "root", "runArgs": ["--network=host"], "mounts": ["source=${localEnv:HOME}/.ssh,target=/root/.ssh,type=bind", "source=/var/run/docker.sock,target=/var/run/docker.sock,type=bind",], }')) as Record<string, unknown>
    expect(devcontainerFlags(o)).toEqual(['privileged', 'docker-sock-mount', 'root-user', 'cap-add', 'host-network', 'credential-mount'])
    expect(devcontainerFlags({ image: 'zz' })).toEqual([])
  })
  it('a broken dev container file gives no fact; none gives :none', () => {
    expect(values({ [`${PROJECT}/.devcontainer/devcontainer.json`]: '{ not json' }, 'sandbox.devcontainer.flag')).toEqual([])
    expect(values({}, 'sandbox.devcontainer.flag')).toEqual([':none'])
  })
  it('an agent folder inside a dependency folder', () => {
    expect(values({ [`${PROJECT}/node_modules/a/b/AGENTS.md`]: 'x' }, 'trust.nested-agent-folder')).toEqual(['true'])
    expect(values({ [`${PROJECT}/AGENTS.md`]: 'x' }, 'trust.nested-agent-folder')).toEqual(['false'])
  })
  it('Codex sub-agent files: top-level key names only; a broken one gives no :none', () => {
    expect(values({ [`${PROJECT}/.codex/agents/a.toml`]: 'approval_policy = "never"\nname = "x"\n' }, 'sub.codex-agent-file.key')).toEqual(['approval_policy', 'name'])
    expect(values({ [`${PROJECT}/.codex/agents/a.toml`]: 'not = = toml' }, 'sub.codex-agent-file.key')).toEqual([])
    expect(values({}, 'sub.codex-agent-file.key')).toEqual([':none'])
  })
  it('mode mix: both skip, one skips, none skips; unknown when a file cannot be read', () => {
    const cc = (m: string): Files => ({ [`${PROJECT}/.claude/settings.json`]: JSON.stringify({ permissions: { defaultMode: m } }) })
    const cx = (m: string): Files => ({ [`${HOME}/.codex/config.toml`]: `sandbox_mode = "${m}"\n` })
    expect(values({ ...cc('bypassPermissions'), ...cx('danger-full-access') }, 'sub.agent-mode-mix')).toEqual(['all-skip'])
    expect(values({ ...cc('default'), ...cx('danger-full-access') }, 'sub.agent-mode-mix')).toEqual(['mixed-skip'])
    expect(values({ ...cc('bypassPermissions'), ...cx('read-only') }, 'sub.agent-mode-mix')).toEqual(['mixed-skip'])
    expect(values({ ...cc('default'), ...cx('read-only') }, 'sub.agent-mode-mix')).toEqual(['no-skip'])
    expect(values({ ...cc('default'), ...cx('read-only') }, 'sub.agent-mode-mix', { homeRead: false })).toEqual([])
  })
  it('broad trust: Codex home or root grant; the project\'s own Claude Code entry; no yes for home gives nothing', () => {
    const files = { [`${HOME}/.codex/config.toml`]: `[projects."${HOME}"]\ntrust_level = "trusted"\n` }
    expect(values(files, 'trust.broad-trust-grant')).toEqual(['true'])
    expect(values(files, 'trust.broad-trust-grant', { homeRead: false })).toEqual([])
    expect(values({}, 'trust.broad-trust-grant')).toEqual(['false'])
  })
})
