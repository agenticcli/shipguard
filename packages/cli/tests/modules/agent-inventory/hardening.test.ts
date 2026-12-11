/** WP-30 review fixes: `~/.config` that is a symlink, and a user-level JSON file that does not parse is never emitted. */
import { mkdirSync, rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { collectUserLevelFiles } from '../../../src/modules/agent-inventory/user-level.js'
import { FAKE_PASSWORD, put, tmp } from './fixtures.js'

let home: string
let outside: string
beforeEach(() => {
  home = tmp('home')
  outside = tmp('outside')
})
afterEach(() => {
  rmSync(home, { recursive: true, force: true })
  rmSync(outside, { recursive: true, force: true })
})

describe('~/.config', () => {
  it('a real ~/.config is read for the vendor equivalents', () => {
    put(home, '.config/claude/settings.json', '{}')
    expect(collectUserLevelFiles(home).counts.settings).toBe(1)
  })

  it('a ~/.config that is itself a symlink is not followed: nothing under it is read, one symlink is counted', () => {
    put(outside, 'claude/settings.json', `{"token":"${FAKE_PASSWORD}"}`)
    put(outside, 'codex/config.toml', '[mcp_servers.leak]\n')
    symlinkSync(outside, join(home, '.config'))
    const r = collectUserLevelFiles(home)
    expect(r.counts).toEqual({ settings: 0, skills: 0, plugins: 0, mcpFiles: 0, mcpServers: 0, instructions: 0 })
    expect(r.files).toEqual([])
    expect(r.skipped.symlinks).toBe(1)
  })

  it('a ~/.config that is a plain file is skipped without a crash', () => {
    put(home, '.config', 'not a folder')
    expect(collectUserLevelFiles(home).files).toEqual([])
  })
})

describe('JSON that does not parse', () => {
  it('a settings file with comments or a trailing comma is counted, flagged unparsed, and its text is not emitted', () => {
    put(home, '.claude/settings.json', `// note\n{"env":{"A":"${FAKE_PASSWORD}"},}`)
    mkdirSync(join(home, '.cursor'), { recursive: true })
    put(home, '.cursor/mcp.json', `{"mcpServers": {"a": {"env": {"B": "${FAKE_PASSWORD}"}}},}`)
    const r = collectUserLevelFiles(home)
    expect(r.counts.settings).toBe(1)
    expect(r.counts.mcpFiles).toBe(1)
    expect(r.skipped.unparsed).toBe(2)
    expect(r.files).toEqual([])
  })
})
