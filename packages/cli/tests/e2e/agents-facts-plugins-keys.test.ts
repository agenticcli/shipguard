/**
 * `shipguard agents` with broken or secret-bearing plugin record files in the home folder (the files the plugin facts read):
 * the run still exits 0, says nothing wrong, and no value from those files reaches the output. Everything here is made up.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { ensureBuilt, makeSandbox, removeSandboxes, runAgents, saveConsent, type Sandbox } from './helpers/agents-harness.js'

vi.setConfig({ testTimeout: 60_000 })

beforeAll(() => ensureBuilt(), 120_000)
afterAll(() => removeSandboxes())

const CANARY = 'zz-canary-plugin-record-value-7f3a91'

function plant(sb: Sandbox, name: string, text: string): void {
  mkdirSync(`${sb.home}/.claude/plugins`, { recursive: true })
  writeFileSync(`${sb.home}/.claude/plugins/${name}`, text)
}

describe('plugin record files', () => {
  it('a file that is not JSON: the scan still exits 0 and prints no part of it', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    plant(sb, 'installed_plugins.json', `{not json ${CANARY}`)
    plant(sb, 'known_marketplaces.json', `[${CANARY}`)
    for (const args of [[], ['--json']]) {
      const r = await runAgents(sb, args)
      expect(r.code).toBe(0)
      expect(r.stdout + r.stderr).not.toContain(CANARY)
    }
  })

  it('records that carry made-up secrets and addresses: exit 0, none of it is printed', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    plant(sb, 'installed_plugins.json', JSON.stringify({ version: 2, plugins: { 'zz-plug@zz-market': [{ installPath: `${sb.home}/.claude/plugins/cache/zz`, gitCommitSha: CANARY, token: CANARY }] } }))
    plant(sb, 'known_marketplaces.json', JSON.stringify({ 'zz-market': { source: { source: 'git', url: `https://example.com/${CANARY}.git` }, autoUpdate: true } }))
    const r = await runAgents(sb, ['--json'])
    expect(r.code).toBe(0)
    expect(r.stdout + r.stderr).not.toContain(CANARY)
  })
})
