/**
 * agent-inventory/mask.ts: the rebuilt summaries of `~/.claude.json` and `~/.npmrc`. Pure. (The text of every other user-level
 * file is masked by mask-file.ts; the shared pieces are in mask-core.ts.)
 *
 * A user-level file can hold tokens (`env`, `headers`, `--token abc`, `https://user:pw@host`, `_authToken=`). Findings, JSON and
 * reports must never carry one, so the text a collector hands the seam is masked HERE, before it becomes a virtual file:
 *  - the home folder path becomes `~`
 *  - values of keys that look secret (`token`, `secret`, `password`, `api_key`, `auth...`, `credential`, `cookie`...) become `***`
 *  - the value after a secret-looking flag (`--token`, `--api-key`) becomes `***`
 *  - known secret shapes (core/redact.ts `scrubSecretShapes`) become `***`
 * `~/.claude.json` and `~/.npmrc` never go in as text: only a rebuilt summary does (`claudeJsonSummary`, `npmrcSummary`).
 * Server names and scopes are not copied (servers become `s1`, `s2`, ...), so no user-level item name rides into a finding.
 */
import { maskArgs, maskString, sanitizeUrl } from './mask-core.js'
import { maskFile } from './mask-file.js'

export { sanitizeUrl, maskFile }

const MAX_STR = 2000
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v.slice(0, MAX_STR) : undefined)

export interface ClaudeJsonSummary {
  /** Number of servers under the top-level `mcpServers` (project-scoped ones are not read). */
  servers: number
  /** The rebuilt file for the Pro rules; empty when there is no server. */
  text: string
  /** `mcpServers` is present but is not an object. */
  unparsed: boolean
}

/**
 * Only `mcpServers` of `~/.claude.json` is used. Per server: `type`, `command`, `args` (secret flag values masked), `url`
 * (credentials and query values removed), and the KEYS of `env` and `headers` with every value `***`.
 */
export function claudeJsonSummary(text: string, home: string): ClaudeJsonSummary {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { servers: 0, text: '', unparsed: true }
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return { servers: 0, text: '', unparsed: true }
  const top = parsed as Record<string, unknown>
  if (!Object.prototype.hasOwnProperty.call(top, 'mcpServers')) return { servers: 0, text: '', unparsed: false }
  const servers = top.mcpServers
  if (typeof servers !== 'object' || servers === null || Array.isArray(servers)) return { servers: 0, text: '', unparsed: true }
  const entries = Object.entries(servers as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  const rebuilt: Record<string, Record<string, unknown>> = {}
  entries.forEach(([, value], i) => {
    const v = typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
    const one: Record<string, unknown> = {}
    const type = str(v.type)
    const command = str(v.command)
    const url = str(v.url)
    if (type !== undefined) one.type = type
    if (command !== undefined) one.command = command
    if (Array.isArray(v.args)) one.args = maskArgs(v.args, home)
    if (url !== undefined) one.url = maskString(sanitizeUrl(url), home)
    for (const field of ['env', 'headers'] as const) {
      const bag = v[field]
      if (typeof bag === 'object' && bag !== null && !Array.isArray(bag)) {
        one[field] = Object.fromEntries(Object.keys(bag as object).slice(0, 100).map((k) => [k.slice(0, 100), '***']))
      }
    }
    rebuilt[`s${i + 1}`] = one
  })
  const body = JSON.stringify({ mcpServers: rebuilt }, null, 2)
  return { servers: entries.length, text: entries.length === 0 ? '' : (maskFile(body, 'json', home) ?? ''), unparsed: false }
}

export interface NpmrcSummary {
  /** A line sets a registry other than the public npm one. */
  registryOverride: boolean
  /** A line holds an auth token or password (value never copied). */
  tokenLine: boolean
  /** `strict-ssl=false`. */
  insecure: boolean
  /** Rebuilt facts for the Pro rules, no values except sanitised registry URLs. Empty when there is nothing risky. */
  text: string
}

const PUBLIC_REGISTRY_HOST = 'registry.npmjs.org'

/** Presence and risky settings only. A token VALUE is never copied; a registry URL loses credentials and query values. */
export function npmrcSummary(text: string): NpmrcSummary {
  const lines: string[] = []
  let registryOverride = false
  let tokenLine = false
  let insecure = false
  for (const raw of text.split(/\r?\n/).slice(0, 2000)) {
    const line = raw.trim()
    if (line === '' || line.startsWith('#') || line.startsWith(';')) continue
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const key = line.slice(0, eq).trim()
    const value = line.slice(eq + 1).trim().replace(/^["']|["']$/g, '')
    if (/(^|:)_(authToken|auth|password)$/i.test(key)) {
      tokenLine = true
    } else if (/^(@[^:\s]{1,100}:)?registry$/i.test(key)) {
      const clean = sanitizeUrl(value)
      let host = ''
      try {
        host = new URL(value).hostname.toLowerCase()
      } catch {
        host = ''
      }
      if (host !== PUBLIC_REGISTRY_HOST) {
        registryOverride = true
        lines.push(`${key.startsWith('@') ? 'scoped-registry' : 'registry'}-override=${clean}`)
      }
    } else if (/^strict-ssl$/i.test(key) && /^false$/i.test(value)) {
      insecure = true
      lines.push('strict-ssl=false')
    }
  }
  if (tokenLine) lines.push('token-line-present=true')
  return { registryOverride, tokenLine, insecure, text: lines.length === 0 ? '' : [...new Set(lines)].join('\n') + '\n' }
}
