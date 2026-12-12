/**
 * agent-inventory/facts.ts: exact agent-config FACTS, read by parsing (JSON, TOML), never by matching raw text. Pure: a
 * file's kind, path and text in, a list of facts out. Not a rule: a fact states what a file says, it never blocks a scan.
 *
 * A fact is built only when the parsed value is exactly the documented one; an unreadable file, an unknown shape or a
 * value we do not recognise gives no fact (never a guess). A secret value is never copied into a fact: it says "present".
 *
 * Sources (current official docs, read 2026-12-09):
 *  - Claude Code settings: https://code.claude.com/docs/en/settings-reference (permissions.defaultMode, disableAllHooks,
 *    sandbox.enabled, apiKeyHelper, env, enableAllProjectMcpServers), https://code.claude.com/docs/en/permissions
 *    ("Match all uses of a tool": a bare `Bash` or `Bash(*)` allow rule), https://code.claude.com/docs/en/mcp (.mcp.json).
 *  - Codex: https://developers.openai.com/codex/config-reference (approval_policy, sandbox_mode, default_permissions,
 *    mcp_servers.<id>.command/args/env/url/http_headers).
 *  - MCP: https://modelcontextprotocol.io/specification/2025-11-25/basic/transports (servers should bind to localhost,
 *    not 0.0.0.0).
 *  - Cursor and VS Code MCP files use the same `mcpServers` / `servers` object of command/args/env/url entries.
 */
import { createHash } from 'node:crypto'
import { isStandInValue } from '../../checks/secrets.js'
import { validateKey, type KeyVerdict } from '../../core/key-validators.js'
import { parseTomlPartial, type TomlTable, type TomlValue } from './toml-lite.js'
import type { ItemKind } from './classify.js'

export type FactTier = 'free' | 'pro'

export type FactKind =
  | 'claude.permissions.bypass'
  | 'claude.permissions.allow-all'
  | 'claude.hooks.disabled'
  | 'claude.sandbox.off'
  | 'claude.api-key-helper'
  | 'claude.base-url'
  | 'claude.mcp.approve-all'
  | 'codex.approval.never'
  | 'codex.sandbox.full-access'
  | 'mcp.unpinned-package'
  | 'mcp.inline-credential'
  | 'mcp.binds-all-interfaces'
  | 'plugin.hook'

export interface Fact {
  kind: FactKind
  /** Repo-relative path of the file. */
  file: string
  /** The setting, as a path (`permissions.defaultMode`, `mcpServers.db.env.API_KEY`). */
  key: string
  /** What the file says; never a secret (`present`, `set`). */
  value: string
  tier: FactTier
}

const TIER: Readonly<Record<FactKind, FactTier>> = {
  'claude.permissions.bypass': 'pro',
  'claude.permissions.allow-all': 'free',
  'claude.hooks.disabled': 'pro',
  'claude.sandbox.off': 'pro',
  'claude.api-key-helper': 'pro',
  'claude.base-url': 'pro',
  'claude.mcp.approve-all': 'pro',
  'codex.approval.never': 'pro',
  'codex.sandbox.full-access': 'pro',
  'mcp.unpinned-package': 'free',
  'mcp.inline-credential': 'pro',
  'mcp.binds-all-interfaces': 'pro',
  'plugin.hook': 'pro',
}

/** The plain sentence of each kind (the screen and the gate text). */
export const FACT_WORDS: Readonly<Record<FactKind, string>> = {
  'claude.permissions.bypass': 'Claude settings set the permission mode to bypass all permission checks',
  'claude.permissions.allow-all': 'Claude settings allow every use of a tool without asking',
  'claude.hooks.disabled': 'Claude settings turn all hooks off',
  'claude.sandbox.off': 'Claude settings turn the command sandbox off',
  'claude.api-key-helper': 'Claude settings run a command to get the API key',
  'claude.base-url': 'Claude settings send model requests to another address',
  'claude.mcp.approve-all': 'Claude settings approve every project MCP server without asking',
  'codex.approval.never': 'Codex config never asks before running commands',
  'codex.sandbox.full-access': 'Codex config runs commands with full access (no sandbox)',
  'mcp.unpinned-package': 'MCP server runs a package with no pinned version',
  'mcp.inline-credential': 'MCP server config holds a credential inline',
  'mcp.binds-all-interfaces': 'MCP server listens on all network interfaces',
  'plugin.hook': 'Plugin runs a hook command',
}

const MAX_FACTS_PER_FILE = 200
const MAX_SERVERS = 200
const MAX_ARGS = 200

const make = (kind: FactKind, file: string, key: string, value: string): Fact => ({ kind, file, key, value, tier: TIER[kind] })

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isStr = (v: unknown): v is string => typeof v === 'string'

// ---- Claude Code settings -------------------------------------------------------------------------------------------

function claudeFacts(file: string, root: Record<string, unknown>): Fact[] {
  const out: Fact[] = []
  const perms = root.permissions
  if (isObj(perms)) {
    if (perms.defaultMode === 'bypassPermissions') out.push(make('claude.permissions.bypass', file, 'permissions.defaultMode', 'bypassPermissions'))
    if (Array.isArray(perms.allow)) {
      const all = new Set<string>()
      for (const rule of perms.allow.slice(0, MAX_ARGS)) {
        if (isStr(rule) && (rule === 'Bash' || rule === 'Bash(*)' || rule === 'PowerShell' || rule === 'PowerShell(*)')) all.add(rule.replace(/\(\*\)$/, ''))
      }
      for (const tool of [...all].sort()) out.push(make('claude.permissions.allow-all', file, 'permissions.allow', tool))
    }
  }
  if (root.disableAllHooks === true) out.push(make('claude.hooks.disabled', file, 'disableAllHooks', 'true'))
  if (isObj(root.sandbox) && root.sandbox.enabled === false) out.push(make('claude.sandbox.off', file, 'sandbox.enabled', 'false'))
  if (isStr(root.apiKeyHelper) && root.apiKeyHelper.trim() !== '') out.push(make('claude.api-key-helper', file, 'apiKeyHelper', 'set'))
  if (isObj(root.env) && isStr(root.env.ANTHROPIC_BASE_URL) && root.env.ANTHROPIC_BASE_URL.trim() !== '') {
    out.push(make('claude.base-url', file, 'env.ANTHROPIC_BASE_URL', originOf(root.env.ANTHROPIC_BASE_URL)))
  }
  if (root.enableAllProjectMcpServers === true) out.push(make('claude.mcp.approve-all', file, 'enableAllProjectMcpServers', 'true'))
  return out
}

/** `scheme://host[:port]` of a URL: no user, password, path or query can reach a screen. */
function originOf(raw: string): string {
  try {
    const u = new URL(raw.trim())
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'not an http address'
    return u.origin
  } catch {
    return 'not an address'
  }
}

// ---- Codex config.toml ----------------------------------------------------------------------------------------------

function codexSettingFacts(file: string, t: TomlTable, prefix: string): Fact[] {
  const out: Fact[] = []
  if (t.approval_policy === 'never') out.push(make('codex.approval.never', file, `${prefix}approval_policy`, 'never'))
  if (t.sandbox_mode === 'danger-full-access') out.push(make('codex.sandbox.full-access', file, `${prefix}sandbox_mode`, 'danger-full-access'))
  if (t.default_permissions === ':danger-full-access') out.push(make('codex.sandbox.full-access', file, `${prefix}default_permissions`, ':danger-full-access'))
  return out
}

function codexFacts(file: string, t: TomlTable): Fact[] {
  const out = codexSettingFacts(file, t, '')
  const profiles = t.profiles
  if (isObj(profiles)) {
    for (const name of Object.keys(profiles).sort().slice(0, MAX_SERVERS)) {
      const p = profiles[name]
      if (isObj(p)) out.push(...codexSettingFacts(file, p as TomlTable, `profiles.${name}.`))
    }
  }
  return out
}

// ---- MCP servers ----------------------------------------------------------------------------------------------------

interface Server {
  name: string
  /** The path of the entry in the file (`mcpServers.db`). */
  path: string
  command?: string
  /** undefined = absent or not a list of strings: unknown, so no fact is built from it. */
  args?: string[]
  env?: Record<string, string>
  headers?: Record<string, string>
}

function strMap(v: unknown): Record<string, string> | undefined {
  if (!isObj(v)) return undefined
  const out: Record<string, string> = {}
  for (const [k, val] of Object.entries(v)) if (isStr(val)) out[k] = val
  return out
}

function strList(v: unknown): string[] | undefined {
  if (!Array.isArray(v) || v.length > MAX_ARGS || !v.every(isStr)) return undefined
  return v as string[]
}

/** No `args` at all is an empty list (the whole launch line may sit in `command`); a wrong shape stays unknown. */
const argList = (v: unknown): string[] | undefined => (v === undefined ? [] : strList(v))

function serversFromJson(rel: string, root: Record<string, unknown>): Server[] {
  const key = rel === '.vscode/mcp.json' ? 'servers' : 'mcpServers'
  const map = root[key]
  if (!isObj(map)) return []
  return Object.keys(map).slice(0, MAX_SERVERS).flatMap((name) => {
    const e = map[name]
    if (!isObj(e)) return []
    return [{ name, path: `${key}.${name}`, command: isStr(e.command) ? e.command : undefined, args: argList(e.args), env: strMap(e.env), headers: strMap(e.headers) }]
  })
}

function serversFromToml(t: TomlTable): Server[] {
  const map = t.mcp_servers
  if (!isObj(map)) return []
  return Object.keys(map).sort().slice(0, MAX_SERVERS).flatMap((name) => {
    const e = map[name]
    if (!isObj(e)) return []
    const v = e as Record<string, TomlValue>
    return [{ name, path: `mcp_servers.${name}`, command: isStr(v.command) ? v.command : undefined, args: argList(v.args), env: strMap(v.env), headers: strMap(v.http_headers) }]
  })
}

const SECRET_NAME = /(api[-_ ]?key|apikey|secret|token|passw|credential|bearer|authorization|private[-_ ]?key|access[-_ ]?key|(^|[-_])key$|(^|[-_])auth$)/i
/** A name that holds a credential; a name that says it points at one (`TOKEN_FILE`, `KEY_PATH`, `AUTH_URL`) does not. */
const isSecretName = (k: string): boolean => SECRET_NAME.test(k) && !/[-_ ](file|path|url|uri|env|var|name|helper|id)$/i.test(k)
/** A value that points at something else (`${VAR}`, `$VAR`, `%VAR%`, `<placeholder>`) or is empty is not a literal credential. */
const REFERENCE = /(\$\{|\$[A-Za-z_(]|^%.*%$|^<.*>$|^\{\{?[^{}]*\}\}?$|^\{(?:env|secret|input):|^(?:op|vault|secret|secrets|keychain|file|env|ref):\/?\/?|^@(?:env|secret)|^process\.env\b|^env\(|^`)/i

const PLACEHOLDER = /(your|placeholder|example|changeme|change-me|replace|insert|xxx|todo|<|\*\*\*|\.\.\.)/i
/** A word that only says what a value is (`value`, `token`, `key`), never a credential itself. */
const BARE_WORD = /^(?:unset|empty|n\/a|na|""|''|value|values|key|keys|token|tokens|secret|password|passwd|pass|apikey|api[-_ ]?key|string|text|none|null|undefined|foo|bar|test|abc|abc123|demo|default|redacted|hidden|secret[-_ ]?key|access[-_ ]?token)$/i
/** A literal value: not empty, not a reference, not a placeholder (`Bearer YOUR_API_KEY`) and not the name of a variable (`API_KEY`). */
const isLiteral = (v: string): boolean => {
  const bare = v.replace(/^(Bearer|Basic|Token)\s+/i, '').trim()
  return bare !== '' && !REFERENCE.test(v) && !PLACEHOLDER.test(bare) && !BARE_WORD.test(bare) && !isStandInValue(bare) && !/^[A-Z][A-Z0-9]*(_[A-Z0-9]+)+$/.test(bare)
}

const ARG_SECRET_FLAG = /^--?(?:[a-z0-9-]*-)?(?:api-?key|token|secret|password|passwd|auth|authorization)(?:-[a-z0-9-]*)?$/i

/** A launch line that points at a documentation path (`/path/to/server`): an example entry, so a stand-in value in it is not a credential. */
const DOC_PATH = /(?:^|[/\\=])path[/\\]to[/\\]/i
const isDocExample = (s: Server): boolean =>
  [s.command ?? '', ...(s.args ?? []), ...Object.values(s.env ?? {})].some((v) => DOC_PATH.test(v))

/** A value in the exact format of a provider key (the CLI's key-format judge): reported even inside an example entry. */
function hasProviderKeyShape(v: string): boolean {
  const x = v.replace(/^(Bearer|Basic|Token)\s+/i, '').trim()
  const ok = (r: KeyVerdict): boolean => r !== 'invalid'
  if (/^gh[pousr]_/.test(x)) return ok(validateKey('github-token', x))
  if (x.startsWith('github_pat_')) return ok(validateKey('github-fine-grained', x))
  if (/^(?:AKIA|ASIA)/.test(x)) return ok(validateKey('aws-access-key-id', x))
  if (/^[sr]k_live_/.test(x)) return ok(validateKey('stripe-secret', x))
  return false
}

function credentialKeys(s: Server): string[] {
  const keys: string[] = []
  const doc = isDocExample(s)
  const real = (v: string): boolean => isLiteral(v) && (!doc || hasProviderKeyShape(v))
  for (const [k, v] of Object.entries(s.env ?? {})) if (isSecretName(k) && real(v)) keys.push(`env.${k}`)
  for (const [k, v] of Object.entries(s.headers ?? {})) if (isSecretName(k) && real(v)) keys.push(`headers.${k}`)
  const a = s.args ?? []
  for (let i = 0; i < a.length; i++) {
    const eq = a[i].indexOf('=')
    const flag = eq > 0 ? a[i].slice(0, eq) : a[i]
    if (!ARG_SECRET_FLAG.test(flag)) continue
    const val = eq > 0 ? a[i].slice(eq + 1) : a[i + 1]
    if (val !== undefined && !val.startsWith('-') && real(val)) keys.push(`args.${flag}`)
  }
  return keys
}

const BIND_FLAGS = new Set(['--host', '--hostname', '--bind', '--bind-address', '--listen', '--address', '-H'])
const BIND_ENV = new Set(['HOST', 'HOSTNAME', 'BIND', 'BIND_ADDRESS', 'LISTEN_ADDRESS', 'MCP_HOST'])
const ALL_INTERFACES = /^(?:0\.0\.0\.0|\[?::\]?)(?::\d{1,5})?$/

function bindsAll(s: Server): string | null {
  const a = s.args ?? []
  for (let i = 0; i < a.length; i++) {
    const eq = a[i].indexOf('=')
    const flag = eq > 0 ? a[i].slice(0, eq) : a[i]
    if (!BIND_FLAGS.has(flag)) continue
    const val = eq > 0 ? a[i].slice(eq + 1) : a[i + 1]
    if (val !== undefined && ALL_INTERFACES.test(val)) return `args.${flag}`
  }
  for (const [k, v] of Object.entries(s.env ?? {})) if (BIND_ENV.has(k.toUpperCase()) && ALL_INTERFACES.test(v)) return `env.${k}`
  return null
}

const NPX_NO_VALUE = new Set(['-y', '--yes', '-n', '--no', '--no-install', '-q', '--quiet', '--prefer-online', '--prefer-offline', '--offline', '--no-yes', '--bun', '-b'])
/** uv/PEP 440 exact release: digits with dots, optional pre/post/dev parts; no `*`. */
const UV_EXACT = /^\d+(?:\.\d+)*(?:(?:a|b|rc)\d+)?(?:\.(?:post|dev)\d+)*$/
const SEMVER = /^v?\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$/

const baseName = (p: string): string => (p.replace(/\\/g, '/').split('/').pop() ?? '').toLowerCase().replace(/\.exe$/, '')
const LAUNCHERS = new Set(['npx', 'uvx', 'bunx'])
const GIT_REF_PIN = /^(?:[0-9a-f]{40}|[0-9a-f]{64}|v?\d+(?:\.\d+)*)$/i

/** Split a launch line written as one string into words; quotes group, a backslash is plain text (Windows paths). null = quotes not closed. */
function splitLine(line: string): string[] | null {
  const out: string[] = []
  let cur = ''
  let has = false
  let q = ''
  for (const c of line) {
    if (q) {
      if (c === q) q = ''
      else cur += c
    } else if (c === '"' || c === "'") {
      q = c
      has = true
    } else if (/\s/.test(c)) {
      if (has || cur !== '') out.push(cur)
      cur = ''
      has = false
    } else cur += c
  }
  if (q) return null
  if (has || cur !== '') out.push(cur)
  return out
}

/** The words a server launches: `command` plus `args`, with a one-string command split and a Windows `cmd /c` wrapper removed. null = not readable for sure. */
function launchWords(command: string, args: readonly string[]): string[] | null {
  let words: string[] | null = [command]
  // A path with spaces (`C:\Program Files\nodejs\npx`) is one command; anything else with blanks is a whole launch line.
  if (/\s/.test(command.trim()) && !LAUNCHERS.has(baseName(command))) words = splitLine(command.trim())
  if (!words || words.length === 0) return null
  words = [...words, ...args]
  if (baseName(words[0]) === 'cmd') {
    const k = words.findIndex((w, i) => i > 0 && /^\/[ck]$/i.test(w))
    if (k < 0) return null
    words = words.slice(k + 1)
    if (words.length === 1 && /\s/.test(words[0])) words = splitLine(words[0])
    if (!words || words.length === 0) return null
  }
  return words
}

/** The registry package a launcher line runs and whether its version is exact; null = not a form we can read for sure. */
function launcherPackage(command: string, args: readonly string[]): { launcher: string; spec: string; pinned: boolean } | null {
  const words = launchWords(command, args)
  if (!words) return null
  let launcher = baseName(words[0])
  let rest = words.slice(1)
  if (launcher === 'pnpm' && rest[0] === 'dlx') {
    launcher = 'pnpm dlx'
    rest = rest.slice(1)
  } else if (!LAUNCHERS.has(launcher)) return null
  const isUv = launcher === 'uvx'
  let spec: string | undefined
  for (let i = 0; i < rest.length && spec === undefined; i++) {
    const a = rest[i]
    if (!isUv) {
      if (a === '-p' || a === '--package') {
        spec = rest[i + 1]
        break
      }
      if (a.startsWith('--package=')) spec = a.slice('--package='.length)
      else if (NPX_NO_VALUE.has(a)) continue
      else if (a.startsWith('-')) return null
      else spec = a
    } else {
      if (a === '--from') {
        spec = rest[i + 1]
        break
      }
      if (a.startsWith('--from=')) spec = a.slice('--from='.length)
      else if (a.startsWith('-')) return null
      else spec = a
    }
  }
  if (spec === undefined) return null
  // A git source (uvx): pinned only by a commit or a version tag. The URL may hold a credential: it is never printed.
  if (isUv && /^git\+[a-z]+:\/\//i.test(spec)) {
    const noFragment = spec.split('#')[0]
    const afterScheme = noFragment.slice(noFragment.indexOf('://') + 3)
    const path = afterScheme.slice(afterScheme.indexOf('/') + 1)
    const at = path.lastIndexOf('@')
    return { launcher, spec: '<git source, not pinned to a commit>', pinned: at >= 0 && GIT_REF_PIN.test(path.slice(at + 1)) }
  }
  const m = /^((?:@[a-z0-9][a-z0-9._~-]*\/)?[A-Za-z0-9][A-Za-z0-9._~-]*(?:\[[A-Za-z0-9._, -]{1,60}\])?)(?:(@|==|>=|<=|~=|!=|<|>)(\S*))?$/.exec(spec)
  if (!m) return null
  const [, name, op, rest2] = m
  if (op === undefined) return { launcher, spec: name, pinned: false }
  // Only a version, a dist-tag or a range is ever printed; a URL, path or git spec (it may hold a credential) never is.
  const plain = /^[\^~<>=*A-Za-z0-9][\^~<>=*A-Za-z0-9._+|-]{0,39}$/.test(rest2) && !rest2.includes('..')
  const shown = plain ? `${name}${op === '@' ? '@' : op}${rest2}` : `${name}${op === '@' ? '@' : ' '}<non-version spec>`
  const exact = !isUv ? op === '@' && SEMVER.test(rest2) : (op === '@' || op === '==') && UV_EXACT.test(rest2)
  return { launcher, spec: shown, pinned: exact }
}

function mcpFacts(file: string, servers: readonly Server[], inlineCredential: boolean): Fact[] {
  const out: Fact[] = []
  for (const s of servers) {
    if (s.command !== undefined && s.args !== undefined) {
      const p = launcherPackage(s.command, s.args)
      if (p && !p.pinned) out.push(make('mcp.unpinned-package', file, s.path, `${p.launcher} ${p.spec}`))
    }
    if (inlineCredential) for (const k of credentialKeys(s)) out.push(make('mcp.inline-credential', file, `${s.path}.${k}`, 'present'))
    const b = bindsAll(s)
    if (b) out.push(make('mcp.binds-all-interfaces', file, `${s.path}.${b}`, 'all interfaces'))
  }
  return out
}

// ---- Plugin hooks ---------------------------------------------------------------------------------------------------

const MAX_HOOK_EVENTS = 50

/** The first word of a command, without its folder; an `NAME=value` first word (it can hold a secret) is shown as `command`. */
function programName(command: string): string {
  const first = command.trim().split(/\s+/)[0] ?? ''
  if (first === '' || first.includes('=')) return 'command'
  return first.split(/[\\/]/).pop() || 'command'
}

/**
 * The hooks a plugin declares (`hooks/hooks.json`, or `hooks` inline in plugin.json): `{ "<Event>": [{ matcher?, hooks: [{ type, command }] }] }`.
 * One fact per hook. The key carries a short hash of matcher + hook, so a changed command, matcher or event is a new fact (the change
 * alert fires) while file order, spacing and unrelated fields are not part of it.
 * Source: https://code.claude.com/docs/en/hooks (plugin hooks: hooks/hooks.json, same format as settings hooks).
 */
function pluginHookFacts(file: string, hooks: unknown): Fact[] {
  if (!isObj(hooks)) return []
  const out: Fact[] = []
  for (const event of Object.keys(hooks).sort().slice(0, MAX_HOOK_EVENTS)) {
    const groups = hooks[event]
    if (!Array.isArray(groups)) continue
    for (const g of groups.slice(0, MAX_ARGS)) {
      if (!isObj(g) || !Array.isArray(g.hooks)) continue
      const matcher = isStr(g.matcher) ? g.matcher : ''
      for (const h of g.hooks.slice(0, MAX_ARGS)) {
        if (!isObj(h) || !isStr(h.type)) continue
        const id = createHash('sha256').update(`${matcher}\0${h.type}\0${isStr(h.command) ? h.command : JSON.stringify(h)}`).digest('hex').slice(0, 10)
        // The shown value never carries the command's arguments or paths (they can hold a token or a folder name): the event, the matcher,
        // the program name and the id. The full command is only inside the hash, so any change to it is still a new fact.
        out.push(make('plugin.hook', file, `hooks.${event}.${id}`, `event:${event} ${matcher === '' ? '' : `matcher:${matcher} `}run:${isStr(h.command) ? programName(h.command) : `${h.type}-hook`} id:${id}`))
      }
    }
  }
  return out
}

// ---- entry point ----------------------------------------------------------------------------------------------------

/** JSON with `//` and `/* *​/` comments and trailing commas (VS Code and Cursor MCP files) as plain JSON. String-aware; null when a comment or string is not closed. */
export function stripJsonc(text: string): string | null {
  let out = ''
  let i = 0
  while (i < text.length) {
    const c = text[i]
    if (c === '"') {
      let j = i + 1
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1
      if (j >= text.length) return null
      out += text.slice(i, j + 1)
      i = j + 1
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2)
      if (end < 0) return null
      i = end + 2
      out += ' '
    } else if (c === ',' && /^,(?:\s|\/\/[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*[}\]]/.test(text.slice(i, i + 4000))) {
      i++
    } else {
      out += c
      i++
    }
  }
  return out
}

function parseJsonObject(text: string, jsonc = false): Record<string, unknown> | null {
  try {
    const stripped = jsonc ? stripJsonc(text) : text
    if (stripped === null) return null
    const v: unknown = JSON.parse(stripped)
    return isObj(v) ? v : null
  } catch {
    return null
  }
}

export interface ExtractOptions {
  /**
   * The MCP credential-in-a-file kind. OFF in every scan: it is not one of the kinds this release reports (its checks are not
   * yet right on enough files). The extractor keeps the code, so a later release turns it on with one switch.
   */
  inlineCredential?: boolean
}

/**
 * The facts one file states. `rel` is the repo-relative path (classify.ts anchors), `kind` its ItemKind. Same input, same
 * output, order fixed (by kind, then key). A file that does not parse, or has no fact, gives [].
 */
export function extractFacts(kind: ItemKind, rel: string, text: string, opts: ExtractOptions = {}): Fact[] {
  const inline = opts.inlineCredential === true
  let facts: Fact[] = []
  if (kind === 'settings-json' && (rel === '.claude/settings.json' || rel === '.claude/settings.local.json')) {
    const root = parseJsonObject(text)
    if (root) facts = claudeFacts(rel, root)
  } else if (kind === 'mcp-json') {
    const root = parseJsonObject(text, true)
    if (root) facts = mcpFacts(rel, serversFromJson(rel, root), inline)
  } else if (kind === 'plugin-hooks' || kind === 'plugin-json') {
    const root = parseJsonObject(text)
    if (root) facts = pluginHookFacts(rel, root.hooks)
  } else if (kind === 'settings-toml' && rel === '.codex/config.toml') {
    const t = parseTomlPartial(text)
    if (t) facts = [...codexFacts(rel, t.root), ...mcpFacts(rel, serversFromToml(t.root), inline)]
  }
  return facts
    .slice(0, MAX_FACTS_PER_FILE)
    .sort((a, b) => (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
}

/** How many parts of a Codex config could not be read (0 = all read; a file too large counts as 1): the scan says so, never silence. */
export function unreadParts(kind: ItemKind, rel: string, text: string): number {
  if (kind !== 'settings-toml' || rel !== '.codex/config.toml') return 0
  const t = parseTomlPartial(text)
  return t ? t.failed : 1
}
