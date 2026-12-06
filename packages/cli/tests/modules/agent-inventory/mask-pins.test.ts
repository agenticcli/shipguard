/**
 * WP-30 follow-up (review of sg#85): padded base64 is masked whole, and the version-pin shapes the MCP advisory rules match
 * (`pkg==ver`, `pkg@ver`, `pkg>=ver`) survive masking in JSON and TOML args.
 */
import { describe, expect, it } from 'vitest'
import { looksLikeEncodedSecret, maskArgs } from '../../../src/modules/agent-inventory/mask-core.js'
import { maskFile } from '../../../src/modules/agent-inventory/mask-file.js'

const HOME = '/home/someone'

describe('padded base64 positional arguments', () => {
  const one = 'YWJjZGVmZ2hpamtsbW5vcHFyc3R1dnd4eXo=' // 1 pad
  const two = 'YWJjZGVmZ2hpamtsbW5vcHFyc3R1dnd4eQ==' // 2 pad
  it('are masked whole: no part of the value survives (1 and 2 `=`)', () => {
    for (const v of [one, two]) {
      expect(looksLikeEncodedSecret(v)).toBe(true)
      const out = maskArgs(['-y', v], HOME)
      expect(out).toEqual(['-y', '***'])
      expect(out.join(' ')).not.toContain(v.slice(0, 6))
      expect(out.join(' ')).not.toContain(v.slice(-4))
    }
  })

  it('also inside JSON and TOML args, and as the value of a K=V entry', () => {
    expect(maskFile(JSON.stringify({ args: [one, two] }), 'json', HOME)).not.toMatch(/YWJj|eXo|eQ/)
    expect(maskFile(`args = ["${one}", "${two}"]\n`, 'toml', HOME)).not.toMatch(/YWJj|eXo|eQ/)
    expect(maskArgs([`--blob=${one}`], HOME)).toEqual(['--blob=***'])
  })
})

describe('version pins the MCP advisory rules match', () => {
  const pins = [
    'mcp-server-fetch==2024.11.5', 'mcp-server-fetch>=2024.11.5', 'mcp-server-fetch<=2024.11.5', 'mcp-server-fetch~=2024.11', 'mcp-server-fetch!=2024.11.5',
    'mcp-server-fetch@2024.11.5', '@modelcontextprotocol/server-filesystem@2025.1.14', 'mcp-server-sequential-thinking==2024.11.5000', 'mcp-server-git@latest',
  ]

  it('survive maskArgs unchanged', () => {
    expect(maskArgs(pins, HOME)).toEqual(pins)
  })

  it('survive in JSON args (with uvx/npx flags around them) and in TOML args', () => {
    const args = ['--from', 'mcp-server-fetch==2024.11.5', 'mcp-server-fetch', '-y', 'pkg@1.2.3']
    expect(JSON.parse(maskFile(JSON.stringify({ command: 'uvx', args }), 'json', HOME)!).args).toEqual(args)
    const t = maskFile(`command = "uvx"\nargs = ["--from", "mcp-server-fetch==2024.11.5", "x>=1.0", "y@2.0"]\n`, 'toml', HOME)!
    expect(t).toContain('"mcp-server-fetch==2024.11.5"')
    expect(t).toContain('"x>=1.0"')
    expect(t).toContain('"y@2.0"')
  })

  it('a `==` entry is not "encoded", even when long', () => {
    expect(looksLikeEncodedSecret('mcp-server-sequential-thinking==2024')).toBe(false)
  })

  it('K=V still loses V when K names a secret', () => {
    expect(maskArgs(['DB_PASS=hunter22', 'API_KEY=abc', '--password=x', 'TOKEN=t'], HOME)).toEqual(['DB_PASS=***', 'API_KEY=***', '--password=***', 'TOKEN=***'])
  })
})

describe('flags that name a place, not a secret', () => {
  it('--key-file and --token-path keep their value (separate or after =); --key still masks', () => {
    expect(maskArgs(['--key-file', '/etc/ssh/id', '--token-path=/run/t', '--api-key-file', '/x', '--key', 'abc123'], HOME)).toEqual(['--key-file', '/etc/ssh/id', '--token-path=/run/t', '--api-key-file', '/x', '--key', '***'])
  })
})
