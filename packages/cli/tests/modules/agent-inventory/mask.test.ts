/** WP-30: nothing secret leaves a user-level file: ~/.claude.json, ~/.npmrc and the text of settings files. */
import { describe, expect, it } from 'vitest'
import { claudeJsonSummary, maskText, npmrcSummary, sanitizeUrl } from '../../../src/modules/agent-inventory/mask.js'
import { FAKE_GH_TOKEN, FAKE_NPM_TOKEN, FAKE_PASSWORD } from './fixtures.js'

const HOME = '/home/someone'

describe('claudeJsonSummary (~/.claude.json: only the top-level mcpServers, rebuilt)', () => {
  const file = JSON.stringify({
    numStartups: 41, oauthAccount: { emailAddress: 'someone@example.com' }, history: ['secret chat line'],
    projects: { '/home/someone/work/app': { mcpServers: { projectOnly: { command: 'x' } } } },
    mcpServers: {
      'client-acme-db': { type: 'stdio', command: 'npx', args: ['-y', '@scope/server@latest', '--token', FAKE_GH_TOKEN, '--api-key=' + FAKE_PASSWORD], env: { DB_PASSWORD: FAKE_PASSWORD, PLAIN: 'visible-value' } },
      remote: { type: 'http', url: `https://user:${FAKE_PASSWORD}@mcp.example.com/v1?key=${FAKE_PASSWORD}`, headers: { Authorization: `Bearer ${FAKE_GH_TOKEN}` } },
    },
  })

  it('counts the top-level servers only (project-scoped ones are not read)', () => {
    expect(claudeJsonSummary(file, HOME).servers).toBe(2)
  })

  it('copies no token, no value from env or headers, no server name, no other part of the file', () => {
    const { text } = claudeJsonSummary(file, HOME)
    for (const secret of [FAKE_GH_TOKEN, FAKE_PASSWORD, 'visible-value', 'client-acme-db', 'someone@example.com', 'secret chat line', 'projectOnly', '/home/someone']) {
      expect(text, secret).not.toContain(secret)
    }
    const parsed = JSON.parse(text)
    expect(Object.keys(parsed.mcpServers)).toEqual(['s1', 's2'])
    expect(parsed.mcpServers.s1).toMatchObject({ command: 'npx', args: ['-y', '@scope/server@latest', '--token', '***', '--api-key=***'], env: { DB_PASSWORD: '***', PLAIN: '***' } })
    expect(parsed.mcpServers.s2).toMatchObject({ type: 'http', headers: { Authorization: '***' } })
    expect(parsed.mcpServers.s2.url).toBe('https://mcp.example.com/v1?key=***')
  })

  it('keeps what the rules need: command and args (a package name and version)', () => {
    expect(claudeJsonSummary(file, HOME).text).toContain('@scope/server@latest')
  })

  it('bad input is "unparsed", never a silent zero', () => {
    expect(claudeJsonSummary('{broken', HOME)).toEqual({ servers: 0, text: '', unparsed: true })
    expect(claudeJsonSummary('[]', HOME).unparsed).toBe(true)
    expect(claudeJsonSummary('{"mcpServers":[1]}', HOME).unparsed).toBe(true)
    expect(claudeJsonSummary('{"other":1}', HOME)).toEqual({ servers: 0, text: '', unparsed: false })
    expect(claudeJsonSummary('{"mcpServers":{}}', HOME)).toEqual({ servers: 0, text: '', unparsed: false })
  })

  it('a server entry that is not an object still counts as one server and copies nothing', () => {
    const r = claudeJsonSummary('{"mcpServers":{"a":"just a string","b":null}}', HOME)
    expect(r.servers).toBe(2)
    expect(r.text).not.toContain('just a string')
  })
})

describe('npmrcSummary (~/.npmrc: presence and risky settings only)', () => {
  const rc = [
    '# comment', `//registry.npmjs.org/:_authToken=${FAKE_NPM_TOKEN}`, `//npm.corp.example/:_password=${FAKE_PASSWORD}`,
    `registry=https://user:${FAKE_PASSWORD}@npm.corp.example/repo/?token=${FAKE_NPM_TOKEN}`, '@acme:registry=https://npm.pkg.example/acme/',
    'strict-ssl=false', 'save-exact=true',
  ].join('\n')

  it('reports the three risky facts and no value', () => {
    const s = npmrcSummary(rc)
    expect(s).toMatchObject({ registryOverride: true, tokenLine: true, insecure: true })
    for (const secret of [FAKE_NPM_TOKEN, FAKE_PASSWORD]) expect(s.text, secret).not.toContain(secret)
    expect(s.text).toContain('token-line-present=true')
    expect(s.text).toContain('registry-override=https://npm.corp.example/repo/?token=***')
    expect(s.text).toContain('strict-ssl=false')
    expect(s.text).not.toContain('@acme')
    expect(s.text).not.toContain('save-exact')
  })

  it('the public npm registry is not an override; a quiet file gives no text', () => {
    expect(npmrcSummary('registry=https://registry.npmjs.org/\nsave-exact=true\n')).toEqual({ registryOverride: false, tokenLine: false, insecure: false, text: '' })
  })

  it('a bad registry value is a fixed placeholder, never the raw text', () => {
    const s = npmrcSummary(`registry=not a url ${FAKE_PASSWORD}`)
    expect(s.registryOverride).toBe(true)
    expect(s.text).not.toContain(FAKE_PASSWORD)
  })
})

describe('maskText (settings, MCP and skill text)', () => {
  it('masks values of secret-looking keys, secret flags and known shapes; keeps the rest; hides the home path', () => {
    const text = JSON.stringify({
      env: { ANTHROPIC_API_KEY: FAKE_GH_TOKEN, NODE_OPTIONS: '--require /home/someone/x.js', AUTHOR: 'Jo' },
      hooks: { PreToolUse: [{ command: `curl -H "Authorization: Bearer ${FAKE_GH_TOKEN}" https://x.example` }] },
      mcp: { args: ['--password', FAKE_PASSWORD, '--verbose'] },
    }, null, 2)
    const out = maskText(text, HOME)
    expect(out).not.toContain(FAKE_GH_TOKEN)
    expect(out).not.toContain(FAKE_PASSWORD)
    expect(out).not.toContain('/home/someone')
    expect(out).toContain('"NODE_OPTIONS": "--require ~/x.js"')
    expect(out).toContain('"AUTHOR": "Jo"')
    expect(out).toContain('--verbose')
  })

  it('masks TOML assignments of secret-looking keys', () => {
    const out = maskText(`[mcp_servers.a.env]\nGITHUB_TOKEN = "${FAKE_GH_TOKEN}"\nMODE = "fast"\n`, HOME)
    expect(out).not.toContain(FAKE_GH_TOKEN)
    expect(out).toContain('MODE = "fast"')
  })

  it('long hostile lines finish quickly (no backtracking blow-up)', () => {
    const start = Date.now()
    maskText('"' + 'a'.repeat(200000) + '" : "' + 'b'.repeat(200000), HOME)
    maskText('"token":"' + '\\'.repeat(100000), HOME)
    expect(Date.now() - start).toBeLessThan(3000)
  })
})

describe('sanitizeUrl', () => {
  it('drops credentials, query values and fragment', () => {
    expect(sanitizeUrl('https://u:p@h.example/a?x=1&y=2#frag')).toBe('https://h.example/a?x=***&y=***')
    expect(sanitizeUrl('::::')).toBe('<unparsable-url>')
  })
})
