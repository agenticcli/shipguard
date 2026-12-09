/** The tag on a masked agent-setup text is keyed with a local secret: a guessed value cannot be checked against it. */
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { fakeRealFormatKey } from '../../helpers/fake-keys.js'
import { emptyCounts, emptySkipped, type Inventory } from '../../../src/modules/agent-inventory/inventory.js'
import { resetMaskKeyCache, MASK_KEY_NAME } from '../../../src/core/agent-setup-key.js'
import { buildSetup, setupJson } from '../../../src/modules/agent-inventory/setup.js'

const inv: Inventory = { project: { ...emptyCounts(), mcpFiles: 1, mcpServers: 1, partial: false }, userState: 'not-read', user: null, skipped: emptySkipped() }
const IDS = ['demo.setup.alpha-check']
const FAKE_A = fakeRealFormatKey('github')
const textA = `npx srv --password hunter2 ${FAKE_A}`
const textB = `npx srv --password hunter3 ${fakeRealFormatKey('openai')}`
const setupText = (home: string, name: string): string => {
  process.env.HOME = home
  resetMaskKeyCache()
  return buildSetup(inv, [{ name, file: '.mcp.json' }], [], IDS).set.facts[0].text
}
const confDir = (home: string): string => join(home, '.config', 'shipguard')

let homes: string[] = []
const oldHome = process.env.HOME
const newHome = (): string => {
  const h = mkdtempSync(join(tmpdir(), 'sg-masktag-'))
  homes.push(h)
  return h
}
beforeEach(() => {
  homes = []
})
afterEach(() => {
  process.env.HOME = oldHome
  resetMaskKeyCache()
  for (const h of homes) {
    for (const p of [join(h, '.config'), confDir(h)]) {
      try {
        chmodSync(p, 0o700)
      } catch {
        /* not created */
      }
    }
    rmSync(h, { recursive: true, force: true })
  }
})

describe('masked text tag', () => {
  it('is not a plain hash of the original: a guess cannot be checked offline', () => {
    const text = setupText(newHome(), textA)
    const tag = /\+h([0-9a-f]{8})/.exec(text)?.[1]
    expect(tag).toBeDefined()
    const plain = textA.replace(/[^A-Za-z0-9 ._@/:+-]/g, '?')
    expect(createHash('sha256').update(plain).digest('hex').slice(0, 8)).not.toBe(tag)
    expect(createHash('sha256').update(textA).digest('hex').slice(0, 8)).not.toBe(tag)
  })

  it('is stable on one machine and differs across machines', () => {
    const h1 = newHome()
    const a1 = setupText(h1, textA)
    expect(setupText(h1, textA)).toBe(a1)
    expect(setupText(newHome(), textA)).not.toBe(a1)
  })

  it('differs for two secrets and leaves ordinary names alone', () => {
    const h = newHome()
    expect(setupText(h, textA)).not.toBe(setupText(h, textB))
    expect(setupText(h, 'files')).toBe('MCP server "files" (project, .mcp.json)')
  })

  it('keeps the secret file in the config folder: folder 700, file 600', () => {
    const h = newHome()
    setupText(h, textA)
    expect(statSync(confDir(h)).mode & 0o777).toBe(0o700)
    expect(statSync(join(confDir(h), MASK_KEY_NAME)).mode & 0o777).toBe(0o600)
  })

  it('an unreadable secret file gives the mask with no tag and no crash', () => {
    const h = newHome()
    setupText(h, textA)
    chmodSync(join(confDir(h), MASK_KEY_NAME), 0o000)
    const text = setupText(h, textA)
    expect(text).not.toMatch(/\+h[0-9a-f]{8}/)
    expect(text).not.toContain(FAKE_A)
  })

  it('a config folder that cannot be created gives the mask with no tag and no crash', () => {
    const h = newHome()
    mkdirSync(join(h, '.config'), { mode: 0o500 })
    const text = setupText(h, textA)
    expect(text).not.toMatch(/\+h[0-9a-f]{8}/)
    expect(text).not.toContain(FAKE_A)
  })

  it('the secret bytes are in no output of the setup', () => {
    const h = newHome()
    process.env.HOME = h
    resetMaskKeyCache()
    const setup = buildSetup(inv, [{ name: textA, file: '.mcp.json' }], [], IDS)
    const out = JSON.stringify(setupJson(setup, null, 'none')) + setup.lines.join('\n')
    const hex = readFileSync(join(confDir(h), MASK_KEY_NAME), 'utf-8').trim()
    expect(out).not.toContain(hex)
    expect(out).not.toContain(hex.slice(0, 16))
  })
})
