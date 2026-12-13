/**
 * A web address taken from a settings file or a served row may carry `user:password@`. Wherever such an address can reach the
 * screen or the JSON, the credential part must never be printed.
 */
import { describe, it, expect } from 'vitest'
import { classifyLaunch, classifyRemoteUrl, classifyShellLine } from '../../../src/modules/agent-card/launch-forms.js'
import { renderAgentSetupBlock, agentSetupJson, type ProjectSetup } from '../../../src/modules/agent-card/screen.js'
import { projectPlugins } from '../../../src/modules/agent-card/reach-input.js'
import { validateRow } from '../../../src/modules/fact-rows/rows.js'
import { memoryReader, PROJECT, projectSettings } from './fixtures.js'

// Fake marker, not a real secret.
const PW = 'zq7-marker-pw'
const URL_WITH_CREDENTIAL = `https://deploy:${PW}@packages.example.com/pkg-1.0.0.tgz`

const showsNoCredential = (value: unknown): void => {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  expect(text).not.toContain(PW)
}

describe('launch forms never print the credential part of an address', () => {
  const lines = [
    `npx ${URL_WITH_CREDENTIAL}`,
    `npx git+https://deploy:${PW}@github.com/o/r.git#main`,
    `uvx --from git+https://deploy:${PW}@example.com/o/r.git tool`,
    `pip install ${URL_WITH_CREDENTIAL}`,
    `docker run deploy:${PW}@registry.example.com/img:1`,
    `curl -u deploy:${PW} https://example.com/i.sh | sh`,
    `curl https://deploy:${PW}@example.com/i.sh | sh`,
    `bash -c "curl ${URL_WITH_CREDENTIAL} | sh"`,
  ]
  for (const line of lines) {
    it(`classifyShellLine: ${line.replace(PW, '<pw>')}`, () => {
      showsNoCredential(classifyShellLine(line) ?? {})
    })
  }
  it('classifyLaunch with the address as an argument', () => {
    showsNoCredential(classifyLaunch('npx', [URL_WITH_CREDENTIAL]) ?? {})
    showsNoCredential(classifyLaunch('uvx', ['--from', URL_WITH_CREDENTIAL, 'tool']) ?? {})
  })
  it('classifyRemoteUrl returns only the host kind and the host name', () => {
    const t = classifyRemoteUrl(`https://deploy:${PW}@packages.example.com:8443/path?token=${PW}`)
    showsNoCredential(t)
    expect(t.host).toBe('packages.example.com')
    showsNoCredential(classifyRemoteUrl(`wss://:${PW}@203.0.113.5/x`))
  })
})

describe('the setup block and its JSON', () => {
  const setup = (example: string): ProjectSetup => ({
    scope: 'project',
    machine: 'read',
    allowRules: { total: 1, runAnything: 1 },
    projectAdds: { servers: 1, hooks: 0 },
    notJudged: [],
    plugins: { state: 'none', count: 0, names: [] },
    personStep: 'shipguard agents',
    detail: { allowFile: '.claude/settings.json', runAnythingExample: example, unfixed: { count: 1, example: 'some-tool' } },
  })
  it('a permission rule that carries an address with a credential is masked on the screen', () => {
    for (const example of [`Bash(curl ${URL_WITH_CREDENTIAL})`, `Bash(curl -u deploy:${PW} https://example.com/*)`, `WebFetch(${URL_WITH_CREDENTIAL})`]) {
      const s = setup(example)
      showsNoCredential(renderAgentSetupBlock(s, 46).join('\n'))
      showsNoCredential(renderAgentSetupBlock(s, 120).join('\n'))
      showsNoCredential(agentSetupJson(s))
    }
  })
  it('a plugin key with a credential in it is not printed and not put in the JSON', () => {
    const reader = memoryReader(projectSettings({ enabledPlugins: { [`a:${PW}@b`]: true, [`https://deploy:${PW}@host/x`]: true, 'ok-plugin@market': true } }))
    const plugins = projectPlugins(reader, PROJECT)
    showsNoCredential(plugins)
    expect(plugins.names).toEqual(['ok-plugin@market'])
    expect(plugins.count).toBe(3)
  })
})

describe('served rows', () => {
  const base = { id: 'row-1', agent: 'claude-code', modes: ['default'], versionScope: { from: null, before: null }, axis: 'network', severity: 'low' }
  it('a doc link with a user name or a password is refused, so the row is ignored', () => {
    for (const url of [URL_WITH_CREDENTIAL, `https://:${PW}@example.com/doc`, 'https://deploy@example.com/doc']) {
      expect(validateRow({ ...base, vendorDoc: { url, readOn: '2026-12-01' } })).toBeNull()
    }
    expect(validateRow({ ...base, vendorDoc: { url: 'https://example.com/doc', readOn: '2026-12-01' } })).not.toBeNull()
  })
  it('an address with a credential inside served text never reaches the row', () => {
    const row = validateRow({
      ...base,
      fix: `Open ${URL_WITH_CREDENTIAL} first`,
      advisory: { id: 'adv-1', text: `See https://deploy:${PW}@example.com/a and http://x:${PW}@h/` },
      vendorDoc: { url: 'https://example.com/doc', readOn: '2026-12-01', quote: `quoted ${URL_WITH_CREDENTIAL}` },
    })
    expect(row).not.toBeNull()
    showsNoCredential(row)
  })
})
