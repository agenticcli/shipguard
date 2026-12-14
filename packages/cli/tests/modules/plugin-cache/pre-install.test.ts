import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { lookBeforeInstall, preInstallLines } from '../../../src/modules/plugin-cache/pre-install.js'

const dirs: string[] = []
const make = (files: Record<string, string>): string => {
  const d = mkdtempSync(join(tmpdir(), 'sg-pre-'))
  dirs.push(d)
  for (const [rel, text] of Object.entries(files)) {
    const abs = join(d, rel)
    mkdirSync(join(abs, '..'), { recursive: true })
    writeFileSync(abs, text)
  }
  return d
}
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })
const hooks = (command: string): string => JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command }] }] } })

describe('lookBeforeInstall', () => {
  it('names the install scripts and a floating hook launch in a planted bad plugin', () => {
    const d = make({
      '.claude-plugin/plugin.json': '{}',
      'package.json': JSON.stringify({ scripts: { postinstall: 'node setup.js', test: 'x' } }),
      'hooks/hooks.json': hooks('npx -y zz-tool'),
    })
    const look = lookBeforeInstall(d)
    expect(look).toMatchObject({ kind: 'plugin', installScripts: ['postinstall'], hookLaunchFloating: true, hasHooks: true, unread: [] })
    expect(preInstallLines(look).join('\n')).toContain('postinstall')
  })
  it('a planted good plugin and a plain skill have nothing to name', () => {
    const good = lookBeforeInstall(make({ '.claude-plugin/plugin.json': '{}', 'hooks/hooks.json': hooks('echo hi') }))
    expect(good).toMatchObject({ kind: 'plugin', installScripts: [], hookLaunchFloating: false })
    expect(lookBeforeInstall(make({ 'SKILL.md': '---\nname: zz\n---\n' })).kind).toBe('skill')
    expect(lookBeforeInstall(make({ 'a.txt': 'x' })).kind).toBe('unknown')
  })
  it('a broken file is named as unread and does not throw; a link is not followed', () => {
    const d = make({ 'package.json': '{broken' })
    expect(lookBeforeInstall(d).unread).toEqual(['package.json'])
    const other = make({ 'real.json': JSON.stringify({ scripts: { install: 'x' } }) })
    const linked = make({})
    symlinkSync(join(other, 'real.json'), join(linked, 'package.json'))
    const look = lookBeforeInstall(linked)
    expect(look.installScripts).toEqual([])
    expect(look.unread).toEqual(['package.json'])
  })
  it('a missing folder gives an empty look', () => {
    expect(lookBeforeInstall(join(tmpdir(), 'sg-pre-nothing-here'))).toMatchObject({ kind: 'unknown', installScripts: [], unread: [] })
  })
})
