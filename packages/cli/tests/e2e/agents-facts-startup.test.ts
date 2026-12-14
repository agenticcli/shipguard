/**
 * Whole-command checks of the startup-code readers on the built binary in a made-up home: a broken or unreadable file gives
 * no fact for it, and the scan still ends with exit 0.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { agentFacts } from '../../src/modules/agent-card/facts/index.js'
import { ensureBuilt, makeSandbox, removeSandboxes, runAgents, saveConsent, type Sandbox } from './helpers/agents-harness.js'
import { inputsFrom } from '../modules/agent-card/facts/helpers.js'
import { PROJECT } from '../modules/agent-card/fixtures.js'

vi.setConfig({ testTimeout: 60_000 })

beforeAll(() => ensureBuilt(), 120_000)
afterAll(() => removeSandboxes())

const BROKEN = Buffer.from([0xff, 0xfe, 0x00, 0x80, 0xc3, 0x28, 0x7b])

async function brokenSandbox(): Promise<Sandbox> {
  const sb = makeSandbox('demo')
  await saveConsent(sb)
  const p = sb.project
  for (const d of ['.github/workflows', '.devcontainer', '.codex/agents', '.git', '.claude/agents']) mkdirSync(`${p}/${d}`, { recursive: true })
  writeFileSync(`${p}/.github/workflows/zz.yml`, BROKEN)
  writeFileSync(`${p}/.devcontainer/devcontainer.json`, BROKEN)
  writeFileSync(`${p}/.codex/agents/zz.toml`, BROKEN)
  writeFileSync(`${p}/.git/config`, BROKEN)
  writeFileSync(`${p}/.gitattributes`, BROKEN)
  writeFileSync(`${p}/AGENTS.md`, BROKEN)
  writeFileSync(`${p}/CLAUDE.md`, BROKEN)
  writeFileSync(`${p}/.claude/agents/zz.md`, BROKEN)
  return sb
}

describe('broken startup files', () => {
  it('the scan still exits 0, as text and as JSON', async () => {
    const sb = await brokenSandbox()
    expect((await runAgents(sb, [])).code).toBe(0)
    expect((await runAgents(sb, ['--json'])).code).toBe(0)
  })

  const KEYS = [
    'trust.ci.cc-action.input', 'trust.ci.cc-action.wildcard-value', 'trust.ci.codex-action.input',
    'sandbox.devcontainer.flag', 'sub.codex-agent-file.key', 'trust.git-config-key', 'trust.gitattributes-driver',
    'instr.invisible-chars', 'instr.codex-chain-truncated', 'instr.import-escapes-repo',
  ]
  const unreadable = { unreadable: 'denied' }
  const files = {
    [`${PROJECT}/.git/HEAD`]: 'ref: refs/heads/main\n',
    [`${PROJECT}/.github/workflows/zz.yml`]: unreadable,
    [`${PROJECT}/.devcontainer/devcontainer.json`]: unreadable,
    [`${PROJECT}/.codex/agents/zz.toml`]: unreadable,
    [`${PROJECT}/.git/config`]: unreadable,
    [`${PROJECT}/.gitattributes`]: unreadable,
    [`${PROJECT}/AGENTS.md`]: unreadable,
    [`${PROJECT}/CLAUDE.md`]: unreadable,
  }
  for (const key of KEYS) {
    it(`${key}: an unreadable file gives no fact`, () => {
      expect(agentFacts(inputsFrom(files)).filter((f) => f.key === key)).toEqual([])
    })
  }
})
