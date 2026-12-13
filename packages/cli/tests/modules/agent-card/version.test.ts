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
