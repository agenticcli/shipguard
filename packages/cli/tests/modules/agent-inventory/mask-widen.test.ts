/** WP-30 follow-up: more secret key names, auth headers in args, and encoded positional args are masked (JSON and TOML). */
import { describe, expect, it } from 'vitest'
import { looksLikeEncodedSecret, maskArgs } from '../../../src/modules/agent-inventory/mask-core.js'
import { maskFile } from '../../../src/modules/agent-inventory/mask-file.js'

const HOME = '/home/someone'
const V = 'plain8'
const json = (o: unknown) => maskFile(JSON.stringify(o), 'json', HOME)!
const toml = (t: string) => maskFile(t, 'toml', HOME)!

describe('secret key names (whole words)', () => {
  it.each(['key', 'pat', 'pwd', 'pass', 'passphrase', 'jwt', 'signature', 'dsn', 'apiKey', 'ssh_key', 'sentryDSN', 'userPwd', 'Signature'])('JSON key %s is masked, any value type', (k) => {
    const out = json({ [k]: V, nested: { [k]: [V, { a: V }] } })
    expect(out).not.toContain(V)
    expect(JSON.parse(out)).toEqual({ [k]: '***', nested: { [k]: '***' } })
  })

  it.each(['key', 'pat', 'pwd', 'pass', 'passphrase', 'jwt', 'signature', 'dsn'])('TOML key %s = "plain8" is masked', (k) => {
    const out = toml(`other = "kept"\n${k} = "${V}"\n[mcp_servers.a]\n${k} = "${V}"\n`)
    expect(out).not.toContain(V)
    expect(out).toContain('other = "kept"')
  })

  it('words, not substrings: path, pattern, patch, bypassPermissions, monkey, compass, keyboard stay readable', () => {
    const o = { path: '/a', pattern: 'b', patch: 'c', defaultMode: 'bypassPermissions', monkey: 'd', compass: 'e', keyboard: 'f', passthrough: 'g' }
    expect(JSON.parse(json(o))).toEqual(o)
    expect(toml('path = "/a"\npattern = "b"\nmonkey = "d"\n')).toContain('monkey = "d"')
  })
})

describe('args', () => {
  it('an entry holding Authorization:, Proxy-Authorization:, Basic or Bearer is masked whole', () => {
    const out = maskArgs(['-H', 'Authorization: Token abc123', '-H', 'proxy-authorization: xyz', 'Basic dXNlcjpwdw==', 'Bearer eyJhbGciOi', '--header=Authorization: x', 'basic usage guide'], HOME)
    expect(out).toEqual(['-H', '***', '-H', '***', '***', '***', '***', '***'])
  })

  it('in JSON and TOML files the same entries are masked', () => {
    const j = json({ command: 'curl', args: ['-H', `Authorization: Bearer ${V}`, 'Basic ' + V] })
    expect(j).not.toContain(V)
    const t = toml(`command = "curl"\nargs = ["-H", "Proxy-Authorization: ${V}", "Basic ${V}"]\n`)
    expect(t).not.toContain(V)
    expect(t).toContain('command = "curl"')
  })

  it('a long base64-like positional argument is masked; package names, versions, flags and short words stay', () => {
    const b64 = 'dXNlcjpzdXBlci1zZWNyZXQtdmFsdWU9'
    const hex = '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b'
    const out = maskArgs(['-y', '@modelcontextprotocol/server-filesystem', 'mcp-server-sequential-thinking', 'pkg@1.2.3', '/home/someone/work', 'AbCdEfGhIjKlMnOpQrStUvWx', b64, hex, 'short', '--verbose'], HOME)
    expect(out).toEqual(['-y', '@modelcontextprotocol/server-filesystem', 'mcp-server-sequential-thinking', 'pkg@1.2.3', '~/work', '***', '***', '***', 'short', '--verbose'])
  })

  it('looksLikeEncodedSecret: length, alphabet and entropy', () => {
    expect(looksLikeEncodedSecret('a'.repeat(40))).toBe(false)
    expect(looksLikeEncodedSecret('abcdefghijklmnopqrstuvwxyz')).toBe(false)
    expect(looksLikeEncodedSecret('Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MA==')).toBe(true)
    expect(looksLikeEncodedSecret('Zm9v')).toBe(false)
  })

  it('a secret flag from the wider list masks its value (--key, --pwd, --jwt)', () => {
    expect(maskArgs(['--key', V, '--pwd', V, '--jwt', V, '--path', 'kept'], HOME)).toEqual(['--key', '***', '--pwd', '***', '--jwt', '***', '--path', 'kept'])
  })
})
