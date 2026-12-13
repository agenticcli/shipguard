/** Fact table lines: tool servers. See ../table.ts for the line shape. */
import { asObject } from '../../mode.js'
import { hasKeyNamed, isRemote, keyNames, plainHttpUrl, plainHttpValue } from '../code/mcp-url.js'
import type { ItemTest, TableLine } from '../table.js'

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)
const present = (v: unknown): boolean => (typeof v === 'string' ? v !== '' : Array.isArray(v) ? v.length > 0 : v !== undefined && v !== null)

/** Codex: a server (or one of its tools) approves every tool call without asking. */
const codexApprovesAll: ItemTest = (v) => {
  const e = asObject(v)
  if (e['default_tools_approval_mode'] === 'approve') return true
  return Object.values(asObject(e['tools'])).some((t) => asObject(t)['approval_mode'] === 'approve')
}

/** A remote server with no way to present a credential: no Authorization header name, token variable, header-from-env or sign-in block. */
const remoteWithoutAuth: ItemTest = (v) => {
  const e = asObject(v)
  if (e['url'] === undefined) return false
  if (!isRemote(e)) return null
  const hasAuth =
    hasKeyNamed(e['headers'], 'authorization') ||
    hasKeyNamed(e['http_headers'], 'authorization') ||
    keyNames(e['env_http_headers']).length > 0 ||
    present(e['bearer_token_env_var']) ||
    isObj(e['oauth'])
  return !hasAuth
}

/** A sign-in block (Claude Code `oauth`) or an explicit sign-in resource (Codex `oauth_resource`) with no scopes named. */
const oauthWithoutScopes: ItemTest = (v) => {
  const e = asObject(v)
  if (isObj(e['oauth'])) return !present(asObject(e['oauth'])['scopes'])
  if (present(e['oauth_resource'])) return !present(e['scopes'])
  return false
}

/** A sign-in address (any text in the `oauth` block, or `oauth_resource`) that is plain http to a non-loopback host. */
const oauthPlainHttp: ItemTest = (v) => {
  const e = asObject(v)
  let unknown = false
  const texts: unknown[] = [...Object.values(asObject(e['oauth'])), e['oauth_resource']]
  for (const t of texts) {
    if (typeof t !== 'string') continue
    const r = plainHttpUrl(t)
    if (r === true) return true
    if (r === null) unknown = true
  }
  return unknown ? null : false
}

/** An Authorization header written by hand (the name only: a literal or a reference). */
const staticAuthHeader: ItemTest = (v) => {
  const e = asObject(v)
  return ['headers', 'http_headers', 'env_http_headers'].some((k) => hasKeyNamed(e[k], 'authorization'))
}

/** A launch argument that is an http:// address to a non-loopback host. */
const argPlainHttp: ItemTest = (v) => {
  if (v === undefined) return false
  if (!Array.isArray(v)) return null
  let unknown = false
  for (const a of v) {
    if (typeof a !== 'string') continue
    const m = /(?:^|=)(http:\/\/.*)$/i.exec(a)
    if (m === null) continue
    const r = plainHttpUrl(m[1] ?? '')
    if (r === true) return true
    if (r === null) unknown = true
  }
  return unknown ? null : false
}

export const MCP_LINES: readonly TableLine[] = [
  // Always-approve for every tool server: Claude Code allow rule, Codex approval mode.
  {
    fact: 'mcp.tools.wildcard-approval', source: 'claude', path: ['permissions', 'allow'], op: 'anyItem',
    test: (v) => typeof v === 'string' && v.trim() === 'mcp__*',
    bad: { settings: { permissions: { allow: ['mcp__*'] } } },
    good: { settings: { permissions: { allow: ['mcp__github__get_issue'] } } },
  },
  {
    fact: 'mcp.tools.wildcard-approval', source: 'servers', agent: 'codex', path: [], op: 'anyItem', test: codexApprovesAll,
    bad: { servers: { zz: { command: 'zz', default_tools_approval_mode: 'approve' } }, agent: 'codex' },
    good: { servers: { zz: { command: 'zz', default_tools_approval_mode: 'prompt' } }, agent: 'codex' },
  },
  {
    fact: 'mcp.remote.plain-http', source: 'servers', path: ['url'], op: 'anyItem', test: plainHttpValue,
    bad: { servers: { zz: { type: 'http', url: 'http://mcp.example.com/mcp' } } },
    good: { servers: { zz: { type: 'http', url: 'http://127.0.0.1:8080/mcp' } } },
  },
  {
    fact: 'mcp.remote.auth-config-absent', source: 'servers', path: [], op: 'anyItem', test: remoteWithoutAuth,
    bad: { servers: { zz: { type: 'http', url: 'https://mcp.example.com/mcp' } } },
    good: { servers: { zz: { type: 'http', url: 'https://mcp.example.com/mcp', headers: { Authorization: 'Bearer ${ZZ_TOKEN}' } } } },
  },
  {
    fact: 'mcp.launch.arg-url-plain-http', source: 'servers', path: ['args'], op: 'anyItem', test: argPlainHttp,
    bad: { servers: { zz: { command: 'npx', args: ['zz-bridge@1.0.0', 'http://api.example.com/mcp'] } } },
    good: { servers: { zz: { command: 'npx', args: ['zz-bridge@1.0.0', 'https://api.example.com/mcp'] } } },
  },
  {
    fact: 'mcp.remote.oauth-scopes-unset', source: 'servers', path: [], op: 'anyItem', test: oauthWithoutScopes,
    bad: { servers: { zz: { type: 'http', url: 'https://mcp.example.com/mcp', oauth: { clientId: 'zz' } } } },
    good: { servers: { zz: { type: 'http', url: 'https://mcp.example.com/mcp', oauth: { clientId: 'zz', scopes: 'read' } } } },
  },
  {
    fact: 'mcp.remote.oauth-endpoint-plain-http', source: 'servers', path: [], op: 'anyItem', test: oauthPlainHttp,
    bad: { servers: { zz: { type: 'http', url: 'https://mcp.example.com/mcp', oauth: { authServerMetadataUrl: 'http://auth.example.com/meta' } } } },
    good: { servers: { zz: { type: 'http', url: 'https://mcp.example.com/mcp', oauth: { authServerMetadataUrl: 'https://auth.example.com/meta' } } } },
  },
  {
    fact: 'mcp.remote.static-authorization-header', source: 'servers', path: [], op: 'anyItem', test: staticAuthHeader,
    bad: { servers: { zz: { type: 'http', url: 'https://mcp.example.com/mcp', headers: { Authorization: 'Bearer zz' } } } },
    good: { servers: { zz: { type: 'http', url: 'https://mcp.example.com/mcp', oauth: { scopes: 'read' } } } },
  },
]
