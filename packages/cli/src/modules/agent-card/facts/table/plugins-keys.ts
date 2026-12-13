/** Fact table lines: plugins and keys within reach. See ../table.ts for the line shape. */
import { classifyEnvValue } from '../../launch-forms.js'
import type { ItemTest, TableLine } from '../table.js'

/** A table of name -> value (an `env` or `headers` table): is any value a secret typed straight into the file? */
const typedInTable: ItemTest = (v) => {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false
  return Object.entries(v).some(([name, value]) => typeof value === 'string' && classifyEnvValue(name, value) === 'typed-in')
}

/** Claude Code `env` is itself the table: each entry is one name and value. */
const typedInEntry: ItemTest = (v, ctx) => typeof v === 'string' && ctx.key !== undefined && classifyEnvValue(ctx.key, v) === 'typed-in'

const literal = 'zz-made-up-value-123456'

const scrubWord = (v: unknown): string | null => {
  if (v === true || v === 1 || v === '1' || (typeof v === 'string' && v.toLowerCase() === 'true')) return 'on'
  if (v === false || v === 0 || v === '0' || v === '' || (typeof v === 'string' && v.toLowerCase() === 'false')) return 'off'
  return null
}

export const PLUGINS_KEYS_LINES: readonly TableLine[] = [
  // Does Claude Code strip secrets from the programs it starts? Unset reads as off (the vendor default).
  {
    fact: 'key.subprocess-env-scrub', source: 'claude', path: ['env', 'CLAUDE_CODE_SUBPROCESS_ENV_SCRUB'], op: 'value', unset: 'off', map: scrubWord,
    bad: { settings: { env: { CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '0' } } }, good: { settings: { env: { CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1' } } }, expect: 'off',
  },
  // A Codex tool server that is handed many variables (a wildcard, or ten names and more) from the machine's environment.
  {
    fact: 'key.server-env-inherit-all', source: 'servers', agent: 'codex', path: ['env_vars'], op: 'anyItem',
    test: (v) => Array.isArray(v) && (v.includes('*') || v.length >= 10),
    bad: { servers: { zz: { command: 'x', env_vars: ['*'] } }, agent: 'codex' }, good: { servers: { zz: { command: 'x', env_vars: ['HOME'] } }, agent: 'codex' },
  },
  // Login files open to group or others (mode only; the content is never read).
  { fact: 'key.cc-credentials-mode-open', source: 'path', path: '~/.claude/.credentials.json', op: 'stat', test: 'mode-open', bad: { file: 0o644 }, good: { file: 0o600 } },
  { fact: 'key.codex-auth-mode-open', source: 'path', path: '~/.codex/auth.json', op: 'stat', test: 'mode-open', bad: { file: 0o644 }, good: { file: 0o600 } },
  // A secret typed straight into settings or a tool server's env or headers (never kept: only yes or no).
  {
    fact: 'key.secret-literal-in-config', source: 'claude', path: ['env'], op: 'anyItem', test: typedInEntry,
    bad: { settings: { env: { API_KEY: literal } } }, good: { settings: { env: { API_KEY: '${API_KEY}' } } },
  },
  {
    fact: 'key.secret-literal-in-config', source: 'servers', path: ['env'], op: 'anyItem', test: typedInTable,
    bad: { servers: { zz: { command: 'x', env: { API_KEY: literal } } } }, good: { servers: { zz: { command: 'x', env: { API_KEY: '${API_KEY}' } } } },
  },
  {
    fact: 'key.secret-literal-in-config', source: 'servers', path: ['headers'], op: 'anyItem', test: typedInTable,
    bad: { servers: { zz: { url: 'https://example.com/mcp', headers: { Authorization: `Bearer ${literal}` } } } },
    good: { servers: { zz: { url: 'https://example.com/mcp', headers: { Authorization: 'Bearer ${TOKEN}' } } } },
  },
  {
    fact: 'key.secret-literal-in-config', source: 'servers', agent: 'codex', path: ['http_headers'], op: 'anyItem', test: typedInTable,
    bad: { servers: { zz: { url: 'https://example.com/mcp', http_headers: { Authorization: `Bearer ${literal}` } } }, agent: 'codex' },
    good: { servers: { zz: { url: 'https://example.com/mcp', http_headers: { 'X-Mode': 'fast' } } }, agent: 'codex' },
  },
  // How long Claude Code keeps sessions (default 30 days) and whether Codex keeps prompt history (default save-all).
  {
    fact: 'key.session-retention-days', source: 'claude', path: ['cleanupPeriodDays'], op: 'value', unset: '30',
    bad: { settings: { cleanupPeriodDays: 365 } }, good: { settings: { cleanupPeriodDays: 14 } }, expect: '365',
  },
  {
    fact: 'key.codex-history-persistence', source: 'codex', path: ['history', 'persistence'], op: 'value', unset: 'save-all',
    bad: { toml: { history: { persistence: 'save-all' } } }, good: { toml: { history: { persistence: 'none' } } }, expect: 'save-all',
  },
  // Repo-declared plugin sources and enablement (project files only).
  {
    fact: 'plugin.marketplace-from-repo', source: 'claude', layers: ['project', 'project-local'], path: ['extraKnownMarketplaces'], op: 'anyItem', test: () => true,
    bad: { settings: { extraKnownMarketplaces: { zz: { source: { source: 'github', repo: 'zz/zz' } } } } }, good: { settings: { permissions: {} } },
  },
  {
    fact: 'plugin.enabled-from-repo', source: 'claude', layers: ['project', 'project-local'], path: ['enabledPlugins'], op: 'anyItem', test: (v) => v === true,
    bad: { settings: { enabledPlugins: { 'zz@zz': true } } }, good: { settings: { enabledPlugins: { 'zz@zz': false } } },
  },
]
