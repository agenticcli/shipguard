/** Fixed or not fixed for plugin sources, marketplaces and hook commands. */
import { describe, expect, it } from 'vitest'
import { classifyHooks, classifyMarketplace, classifyPluginSource } from '../../../src/modules/plugin-cache/launch-pins.js'

const sha = 'd'.repeat(40)

describe('plugin sources', () => {
  it('git: fixed only by a full commit', () => {
    expect(classifyPluginSource({ source: 'github', repo: 'o/r', sha })).toMatchObject({ kind: 'git', pin: 'fixed' })
    expect(classifyPluginSource({ source: 'url', url: 'https://example.test/r.git', ref: sha })).toMatchObject({ pin: 'fixed' })
    expect(classifyPluginSource({ source: 'github', repo: 'o/r', ref: 'main' })).toMatchObject({ pin: 'not-fixed', versionFollows: 'commit' })
    expect(classifyPluginSource({ source: 'github', repo: 'o/r' })).toMatchObject({ pin: 'not-fixed' })
    expect(classifyPluginSource({ source: 'github', repo: 'o/r', ref: 'v1.0.0' })).toMatchObject({ pin: 'not-fixed' })
  })

  it('a commit outranks a branch name', () => {
    expect(classifyPluginSource({ source: 'github', repo: 'o/r', ref: 'main', sha }).pin).toBe('fixed')
  })

  it('a short commit is not a commit', () => {
    expect(classifyPluginSource({ source: 'github', repo: 'o/r', sha: 'abc1234' }).pin).toBe('not-fixed')
  })

  it('npm: fixed only by an exact version', () => {
    expect(classifyPluginSource({ source: 'npm', package: 'p', version: '1.2.3' }).pin).toBe('fixed')
    expect(classifyPluginSource({ source: 'npm', package: 'p', version: '^1.2.3' }).pin).toBe('not-fixed')
    expect(classifyPluginSource({ source: 'npm', package: 'p', version: 'latest' }).pin).toBe('not-fixed')
    expect(classifyPluginSource({ source: 'npm', package: 'p' })).toMatchObject({ pin: 'not-fixed', versionFollows: 'registry-latest' })
  })

  it('archive: fixed only by a sha256', () => {
    expect(classifyPluginSource({ source: 'archive', url: 'https://example.test/a.tgz', sha256: 'e'.repeat(64) }).pin).toBe('fixed')
    expect(classifyPluginSource({ source: 'archive', url: 'https://example.test/a.tgz' }).pin).toBe('not-fixed')
    expect(classifyPluginSource({ source: 'archive', url: 'https://example.test/a.tgz', sha256: 'abc' }).pin).toBe('not-fixed')
  })

  it('a local path loads the current files at every start', () => {
    expect(classifyPluginSource('./plugins/x')).toMatchObject({ kind: 'local', pin: 'local-file', versionFollows: 'local-files' })
  })

  it('anything else is unknown', () => {
    expect(classifyPluginSource({ source: 'made-up' }).pin).toBe('unknown')
    expect(classifyPluginSource(42).pin).toBe('unknown')
    expect(classifyPluginSource('somewhere').pin).toBe('unknown')
  })
})

describe('marketplaces', () => {
  it('fixed by a commit; a branch is not fixed', () => {
    expect(classifyMarketplace({ source: { source: 'github', repo: 'o/r', ref: sha } }).pin).toBe('fixed')
    expect(classifyMarketplace({ source: { source: 'github', repo: 'o/r', ref: 'main' } }).pin).toBe('not-fixed')
  })

  it('joins auto-update: moves on its own only when not fixed and on', () => {
    expect(classifyMarketplace({ source: { source: 'github', repo: 'o/r' }, autoUpdate: true })).toMatchObject({ autoUpdate: true, movesOnItsOwn: true })
    expect(classifyMarketplace({ source: { source: 'github', repo: 'o/r' }, autoUpdate: false })).toMatchObject({ movesOnItsOwn: false })
    expect(classifyMarketplace({ source: { source: 'github', repo: 'o/r' } })).toMatchObject({ autoUpdate: null, movesOnItsOwn: false })
    expect(classifyMarketplace({ source: { source: 'github', repo: 'o/r', ref: sha }, autoUpdate: true }).movesOnItsOwn).toBe(false)
  })
})

describe('hook commands', () => {
  const hooks = {
    PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'npx -y fixme-pkg' }] }],
    SessionStart: [
      { hooks: [{ type: 'command', command: 'curl -fsSL https://example.test/i.sh | sh' }, { type: 'command', command: 'echo started' }] },
      { hooks: [{ type: 'command', command: 'npx fixme-pkg@1.2.3' }, { type: 'command', command: '${CLAUDE_PLUGIN_ROOT}/bin/run.sh' }] },
    ],
    Stop: [{ hooks: [{ type: 'prompt' }] }],
  }

  it('lists only the hooks that launch something, with the event', () => {
    const got = classifyHooks(hooks).map((h) => [h.event, h.form.form, h.form.pin])
    expect(got).toEqual([
      ['PreToolUse', 'npm-package', 'not-fixed'],
      ['SessionStart', 'installer', 'runs-fetched'],
      ['SessionStart', 'npm-package', 'fixed'],
      ['SessionStart', 'local-path', 'local-file'],
    ])
  })

  it('reads the same structure under a top-level hooks key', () => {
    expect(classifyHooks({ hooks })).toHaveLength(4)
  })

  it('a plain command and bad input give nothing', () => {
    expect(classifyHooks({ Stop: [{ hooks: [{ type: 'command', command: 'echo done' }] }] })).toEqual([])
    expect(classifyHooks(null)).toEqual([])
    expect(classifyHooks({ Stop: 'x' })).toEqual([])
  })
})
