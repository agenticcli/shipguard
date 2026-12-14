import { describe, it, expect } from 'vitest'
import { compareVersion, atLeast, parseVersion, versionFromInstallLink, CUT_POINTS } from '../../../src/modules/agent-card/version.js'
import { HOME, memoryReader } from './fixtures.js'

const LINK = `${HOME}/.local/bin/claude`

describe('version comparison', () => {
  it('parses only strict x.y.z', () => {
    expect(parseVersion('2.1.300')).toEqual([2, 1, 300])
    expect(parseVersion('v2.1.300')).toBeNull()
    expect(parseVersion('2.1')).toBeNull()
    expect(parseVersion('2.1.300-beta')).toBeNull()
  })
  it('compares numerically, not as text', () => {
    expect(compareVersion('2.1.9', '2.1.10')).toBeLessThan(0)
    expect(compareVersion('2.1.283', '2.1.283')).toBe(0)
    expect(atLeast('2.1.300', CUT_POINTS.autoBuiltIn)).toBe(true)
    expect(atLeast('2.1.282', CUT_POINTS.autoBuiltIn)).toBe(false)
    expect(atLeast(null, CUT_POINTS.autoBuiltIn)).toBeNull()
  })
  it('keeps the vendor cut points', () => {
    expect(CUT_POINTS.autoAvailable).toBe('2.1.228')
    expect(CUT_POINTS.projectBypassIgnored).toBe('2.1.257')
    expect(CUT_POINTS.autoBuiltIn).toBe('2.1.283')
    expect(CUT_POINTS.printDefault).toBe('2.1.302')
  })
})

describe('versionFromInstallLink', () => {
  it('reads the version from the versions folder an install link points into', () => {
    const r = memoryReader({}, { [LINK]: `${HOME}/.local/share/claude/versions/2.1.339` })
    expect(versionFromInstallLink(r, HOME)).toEqual({ value: '2.1.339', source: 'install-link' })
  })
  it('accepts the claude-code package folder form', () => {
    const r = memoryReader({}, { [LINK]: `${HOME}/.local/lib/claude-code/versions/2.1.100/bin/claude` })
    expect(versionFromInstallLink(r, HOME).value).toBe('2.1.100')
  })
  it('is unknown when there is no link, or the target carries no version', () => {
    expect(versionFromInstallLink(memoryReader(), HOME)).toEqual({ value: null, source: 'unknown' })
    const r = memoryReader({}, { [LINK]: '../lib/node_modules/@anthropic-ai/claude-code/cli.js' })
    expect(versionFromInstallLink(r, HOME)).toEqual({ value: null, source: 'unknown' })
  })
  it('does not take an unrelated version number in the path', () => {
    const r = memoryReader({}, { [LINK]: `${HOME}/.nvm/versions/node/v22.1.0/bin/claude` })
    expect(versionFromInstallLink(r, HOME).value).toBeNull()
  })
})

describe('versionFromInstallLink: other install places', () => {
  const PKG = (dir: string): string => `${dir}/node_modules/@anthropic-ai/claude-code/package.json`
  const pkg = (v: string, name = '@anthropic-ai/claude-code'): string => JSON.stringify({ name, version: v })

  it('npm global with a prefix in the home folder: the link points into the package, the package file has the version', () => {
    const r = memoryReader({ [PKG(`${HOME}/.npm-global/lib`)]: pkg('2.1.200') }, { [`${HOME}/.npm-global/bin/claude`]: '../lib/node_modules/@anthropic-ai/claude-code/cli.js' })
    expect(versionFromInstallLink(r, HOME)).toEqual({ value: '2.1.200', source: 'package-file' })
  })
  it('npm global in the system folders, with no link to follow', () => {
    for (const dir of ['/usr/local/lib', '/opt/homebrew/lib', '/usr/lib']) {
      expect(versionFromInstallLink(memoryReader({ [PKG(dir)]: pkg('2.1.201') }), HOME), dir).toEqual({ value: '2.1.201', source: 'package-file' })
    }
  })
  it('the older local install folder', () => {
    const r = memoryReader({ [PKG(`${HOME}/.claude/local`)]: pkg('2.1.150') })
    expect(versionFromInstallLink(r, HOME).value).toBe('2.1.150')
  })
  it('Homebrew: the folder name in the link target is the version', () => {
    for (const [link, target] of [
      ['/opt/homebrew/bin/claude', '../Caskroom/claude-code/2.1.339/claude'],
      ['/usr/local/bin/claude', '../Caskroom/claude-code/2.1.340/claude'],
      ['/home/linuxbrew/.linuxbrew/bin/claude', '../Cellar/claude-code/2.1.341/bin/claude'],
    ] as const) {
      expect(versionFromInstallLink(memoryReader({}, { [link]: target }), HOME), link).toMatchObject({ source: 'install-link' })
    }
    expect(versionFromInstallLink(memoryReader({}, { '/opt/homebrew/bin/claude': '../Caskroom/claude-code/2.1.339/claude' }), HOME).value).toBe('2.1.339')
  })
  it('Windows: the npm folder in the roaming profile', () => {
    const win = 'C:/Users/me'
    const r = memoryReader({ [PKG(`${win}/AppData/Roaming/npm`)]: pkg('2.1.222') })
    expect(versionFromInstallLink(r, win, 'win32')).toEqual({ value: '2.1.222', source: 'package-file' })
    expect(versionFromInstallLink(r, win, 'linux').value).toBeNull()
  })
  it('a package file of another package, or without a strict version, is not a version', () => {
    expect(versionFromInstallLink(memoryReader({ [PKG('/usr/local/lib')]: pkg('2.1.201', 'something-else') }), HOME).value).toBeNull()
    expect(versionFromInstallLink(memoryReader({ [PKG('/usr/local/lib')]: pkg('latest') }), HOME).value).toBeNull()
    expect(versionFromInstallLink(memoryReader({ [PKG('/usr/local/lib')]: 'not json' }), HOME).value).toBeNull()
  })
})

describe('versionFromInstallLink: several installs', () => {
  const PKG = (dir: string): string => `${dir}/node_modules/@anthropic-ai/claude-code/package.json`
  const pkg = (v: string): string => JSON.stringify({ name: '@anthropic-ai/claude-code', version: v })

  it('two installs with different versions: the version is unknown, never the first one found', () => {
    const r = memoryReader({}, {
      [LINK]: `${HOME}/.local/share/claude/versions/2.1.339`,
      [`${HOME}/.bun/bin/claude`]: `${HOME}/.bun/install/claude/versions/2.1.200`,
    })
    expect(versionFromInstallLink(r, HOME)).toEqual({ value: null, source: 'unknown' })
  })
  it('a link and a package folder that disagree: unknown', () => {
    const r = memoryReader({ [PKG('/usr/local/lib')]: pkg('2.1.200') }, { [LINK]: `${HOME}/.local/share/claude/versions/2.1.339` })
    expect(versionFromInstallLink(r, HOME)).toEqual({ value: null, source: 'unknown' })
  })
  it('two installs with the same version: that version', () => {
    const r = memoryReader({ [PKG('/usr/local/lib')]: pkg('2.1.339') }, { [LINK]: `${HOME}/.local/share/claude/versions/2.1.339` })
    expect(versionFromInstallLink(r, HOME)).toEqual({ value: '2.1.339', source: 'install-link' })
  })
})
