/**
 * Install facts: how tool servers, hooks and project packages are started or installed. Files are read as text and parsed
 * in memory; nothing is run, no package is looked up, no key file or env file is opened. Every name here is made up.
 */
import { describe, expect, it } from 'vitest'
import { agentFacts } from '../../../src/modules/agent-card/facts/index.js'
import { J, PROJECT } from '../agent-card/fixtures.js'
import { inputsFrom, type Files } from '../agent-card/facts/helpers.js'

const val = (files: Files, key: string): string[] => agentFacts(inputsFrom(files)).filter((f) => f.key === key).map((f) => f.value)
const mcp = (servers: Record<string, unknown>): Files => ({ [`${PROJECT}/.mcp.json`]: J({ mcpServers: servers }) })
const pkg = (o: Record<string, unknown>, extra: Files = {}): Files => ({ [`${PROJECT}/package.json`]: J(o), ...extra })
const hook = (command: string): Files => ({ [`${PROJECT}/.claude/settings.json`]: J({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command }] }] } }) })

describe('install.server.unpinned', () => {
  const key = 'install.server.unpinned'
  it('a package started without an exact version is true', () => {
    for (const [command, args] of [['npx', ['-y', 'zz-pkg']], ['npx', ['zz-pkg@latest']], ['uvx', ['zz-pkg']], ['uvx', ['zz-pkg>=1.0']], ['docker', ['run', 'zz-image']], ['docker', ['run', 'zz-image:1.2']], ['npx', ['github:zz/zz-tool']]] as const) {
      expect(val(mcp({ a: { command, args } }), key), `${command} ${args.join(' ')}`).toEqual(['true'])
    }
  })
  it('an exact version, a digest, a local file and a remote server are false', () => {
    for (const [command, args] of [['npx', ['zz-pkg@1.2.3']], ['uvx', ['zz-pkg==1.0.0']], ['docker', ['run', `zz-image@sha256:${'ab'.repeat(32)}`]], ['node', ['./server.js']]] as const) {
      expect(val(mcp({ a: { command, args } }), key), `${command} ${args.join(' ')}`).toEqual(['false'])
    }
    expect(val(mcp({ a: { type: 'http', url: 'https://ok.example.com/mcp' } }), key)).toEqual(['false'])
  })
  it('a line that cannot be read is not called false', () => {
    expect(val(mcp({ a: { command: 'sh', args: ['-c', 'cd x && ./run.sh | tee log'] } }), key)).toEqual([])
    expect(val(mcp({ a: { command: 'npx', args: [{ x: 1 }] } }), key)).toEqual([])
  })
  it('one unpinned server among pinned ones is true', () => {
    expect(val(mcp({ a: { command: 'npx', args: ['zz-pkg@1.2.3'] }, b: { command: 'npx', args: ['zz-other'] } }), key)).toEqual(['true'])
  })
  it('no server at all, read in full: false', () => {
    expect(val({}, key)).toEqual(['false'])
  })
})

describe('install.hook.registry-run-unpinned', () => {
  const key = 'install.hook.registry-run-unpinned'
  it('a hook that starts a package without an exact version is true', () => {
    expect(val(hook('npx zz-lint --fix'), key)).toEqual(['true'])
    expect(val(hook('uvx zz-lint'), key)).toEqual(['true'])
  })
  it('a pinned package and a script in the project are false', () => {
    expect(val(hook('npx zz-lint@1.2.3'), key)).toEqual(['false'])
    expect(val(hook('./scripts/check.sh'), key)).toEqual(['false'])
    expect(val(hook('echo done'), key)).toEqual(['false'])
  })
  it('no hooks at all is false', () => {
    expect(val({ [`${PROJECT}/.claude/settings.json`]: '{}' }, key)).toEqual(['false'])
  })
})

describe('install.script.lifecycle-in-project', () => {
  const key = 'install.script.lifecycle-in-project'
  it('preinstall, install and postinstall scripts are true', () => {
    for (const s of ['preinstall', 'install', 'postinstall']) expect(val(pkg({ scripts: { [s]: 'node setup.js' } }), key), s).toEqual(['true'])
  })
  it('other scripts (build, test, prepare) are false', () => {
    expect(val(pkg({ scripts: { build: 'tsc', test: 'vitest', prepare: 'husky' } }), key)).toEqual(['false'])
    expect(val(pkg({ name: 'zz' }), key)).toEqual(['false'])
  })
  it('no package file, or one that cannot be parsed: no answer', () => {
    expect(val({}, key)).toEqual([])
    expect(val({ [`${PROJECT}/package.json`]: '{not json' }, key)).toEqual([])
  })
})

describe('install.script.allow-all-builds', () => {
  const key = 'install.script.allow-all-builds'
  it('every dependency may run build scripts: true, in the workspace file or in package.json', () => {
    expect(val(pkg({ name: 'zz' }, { [`${PROJECT}/pnpm-workspace.yaml`]: 'packages:\n  - a\ndangerouslyAllowAllBuilds: true\n' }), key)).toEqual(['true'])
    expect(val(pkg({ pnpm: { dangerouslyAllowAllBuilds: true } }), key)).toEqual(['true'])
  })
  it('an allow list, false, or no setting is false', () => {
    expect(val(pkg({ name: 'zz' }, { [`${PROJECT}/pnpm-workspace.yaml`]: 'onlyBuiltDependencies:\n  - esbuild\n' }), key)).toEqual(['false'])
    expect(val(pkg({ name: 'zz' }, { [`${PROJECT}/pnpm-workspace.yaml`]: 'dangerouslyAllowAllBuilds: false\n' }), key)).toEqual(['false'])
    expect(val(pkg({ name: 'zz' }), key)).toEqual(['false'])
  })
  it('no package file: no answer', () => {
    expect(val({}, key)).toEqual([])
  })
})

describe('install.release-age.set', () => {
  const key = 'install.release-age.set'
  it('pnpm: set is true, not set is false', () => {
    expect(val(pkg({ name: 'zz' }, { [`${PROJECT}/pnpm-workspace.yaml`]: 'minimumReleaseAge: 1440\n' }), key)).toEqual(['true'])
    expect(val(pkg({ name: 'zz' }, { [`${PROJECT}/pnpm-lock.yaml`]: 'lockfileVersion: 9\n' }), key)).toEqual(['false'])
    expect(val(pkg({ name: 'zz' }, { [`${PROJECT}/pnpm-workspace.yaml`]: 'packages:\n  - a\n' }), key)).toEqual(['false'])
  })
  it('a bun project gives no answer: bunfig.toml can hold registry tokens, so it is never opened', () => {
    const planted = '[install]\nminimumReleaseAge = 86400\n[install.scopes]\n"@zz" = { token = "zz-canary-token-77", url = "https://registry.example.test/" }\n'
    for (const extra of [{ [`${PROJECT}/bunfig.toml`]: planted }, { [`${PROJECT}/bun.lock`]: '{}' }, { [`${PROJECT}/bunfig.toml`]: planted, [`${PROJECT}/bun.lockb`]: '' }] as Files[]) {
      const i = inputsFrom(pkg({ name: 'zz' }, extra))
      const opened: string[] = []
      const readText = i.reader.readText.bind(i.reader)
      const watched = { ...i, reader: { ...i.reader, readText: (p: string) => (opened.push(p), readText(p)) } }
      expect(agentFacts(watched).filter((f) => f.key === key)).toEqual([])
      expect(opened.some((p) => p.endsWith('bunfig.toml'))).toBe(false)
    }
  })
  it('a bun project that also sets the age in pnpm settings still answers true', () => {
    expect(val(pkg({ name: 'zz', pnpm: { minimumReleaseAge: 1440 } }, { [`${PROJECT}/bunfig.toml`]: '[install]\n' }), key)).toEqual(['true'])
  })
  it('a project that uses npm gives no answer: its setting lives in a key file that is never opened', () => {
    expect(val(pkg({ name: 'zz' }, { [`${PROJECT}/package-lock.json`]: '{}' }), key)).toEqual([])
    expect(val(pkg({ name: 'zz' }), key)).toEqual([])
  })
})

describe('install.lockfile.absent', () => {
  const key = 'install.lockfile.absent'
  it('dependencies and no lock file is true', () => {
    expect(val(pkg({ dependencies: { 'zz-dep': '^1.0.0' } }), key)).toEqual(['true'])
  })
  it('any known lock file is false', () => {
    for (const f of ['package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb']) {
      expect(val(pkg({ devDependencies: { 'zz-dep': '1.0.0' } }, { [`${PROJECT}/${f}`]: '{}' }), key), f).toEqual(['false'])
    }
  })
  it('no dependencies at all: no answer', () => {
    expect(val(pkg({ name: 'zz' }), key)).toEqual([])
    expect(val({}, key)).toEqual([])
  })
})

describe('install.dep.git-source-unpinned and install.dep.wildcard-version', () => {
  const git = 'install.dep.git-source-unpinned'
  const wild = 'install.dep.wildcard-version'
  const sha = '0123456789abcdef0123456789abcdef01234567'
  it('a git or web address without a full commit is true', () => {
    for (const spec of ['github:zz/zz-tool', 'git+https://example.com/zz/zz-tool.git', 'git+ssh://git@example.com/zz/zz-tool.git#main', 'https://example.com/zz-tool.tgz', 'zz/zz-tool', 'zz/zz-tool#v1.0.0']) {
      expect(val(pkg({ dependencies: { 'zz-dep': spec } }), git), spec).toEqual(['true'])
    }
  })
  it('a full commit, a version, a range and a local folder are false', () => {
    for (const spec of [`github:zz/zz-tool#${sha}`, `git+https://example.com/zz/zz-tool.git#${sha}`, '1.2.3', '^1.2.3', 'file:../local', 'npm:zz-other@1.0.0']) {
      expect(val(pkg({ dependencies: { 'zz-dep': spec } }), git), spec).toEqual(['false'])
    }
  })
  it('star, latest and empty versions are true; real versions are false', () => {
    for (const spec of ['*', 'latest', '', 'x']) expect(val(pkg({ devDependencies: { 'zz-dep': spec } }), wild), JSON.stringify(spec)).toEqual(['true'])
    expect(val(pkg({ dependencies: { 'zz-dep': '^1.0.0', 'zz-two': '~2.1.0' } }), wild)).toEqual(['false'])
  })
  it('no package file or no dependency list: no answer', () => {
    expect(val({}, git)).toEqual([])
    expect(val(pkg({ name: 'zz' }), wild)).toEqual([])
  })
})

describe('privacy', () => {
  it('no spec, command or script text reaches a fact', () => {
    const files = { ...mcp({ a: { command: 'npx', args: ['zz-canary-pkg-77'] } }), ...pkg({ scripts: { postinstall: 'zz-canary-script-77' }, dependencies: { 'zz-canary-dep-77': 'github:zz/zz-canary-77' } }), ...hook('npx zz-canary-hook-77') }
    expect(JSON.stringify(agentFacts(inputsFrom(files)))).not.toContain('canary')
  })
})
