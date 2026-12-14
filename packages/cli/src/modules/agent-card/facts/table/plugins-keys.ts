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

const scrubWord = (v: unknown): string | null => {
  if (v === true || v === 1 || v === '1' || (typeof v === 'string' && v.toLowerCase() === 'true')) return 'on'
  if (v === false || v === 0 || v === '0' || v === '' || (typeof v === 'string' && v.toLowerCase() === 'false')) return 'off'
  return null
}

export const PLUGINS_KEYS_LINES: readonly TableLine[] = [
  // Does Claude Code strip secrets from the programs it starts? Unset reads as off (the vendor default).
  {
    fact: 'key.subprocess-env-scrub', source: 'claude', path: ['env', 'CLAUDE_CODE_SUBPROCESS_ENV_SCRUB'], op: 'value', unset: 'off', map: scrubWord, expect: 'off',
  },
  // Do the agents update themselves? Claude Code: the `DISABLE_AUTOUPDATER` setting and the release channel (default latest).
  // Codex: the startup update check (default on). Neutral words: which one is a gap is left to the served rows.
  {
    fact: 'plugin.claude-auto-update-disabled', source: 'claude', path: ['env', 'DISABLE_AUTOUPDATER'], op: 'value', unset: 'false',
    map: (v) => (v === true || v === 1 || v === '1' || (typeof v === 'string' && v.toLowerCase() === 'true') ? 'true' : 'false'), expect: 'false',
  },
  {
    fact: 'plugin.claude-update-channel', source: 'claude', path: ['autoUpdatesChannel'], op: 'value', unset: 'latest',
    map: (v) => (typeof v === 'string' && /^[A-Za-z0-9_.-]{1,32}$/.test(v) ? v.toLowerCase() : null), expect: 'latest',
  },
  {
    fact: 'plugin.codex-update-check', source: 'codex', path: ['check_for_update_on_startup'], op: 'value', unset: 'true',
    map: (v) => (typeof v === 'boolean' ? String(v) : null), expect: 'false',
  },
  // A Codex tool server handed every variable of the machine's environment (a wildcard). How many names count as too many is
  // left to the served rows: see the count steps in code/plugins-keys.ts.
  {
    fact: 'key.server-env-inherit-all', source: 'servers', agent: 'codex', path: ['env_vars'], op: 'anyItem',
    test: (v) => Array.isArray(v) && v.includes('*'),
  },
  // Login files open to group or others (mode only; the content is never read).
  { fact: 'key.cc-credentials-mode-open', source: 'path', path: '~/.claude/.credentials.json', op: 'stat', test: 'mode-open' },
  { fact: 'key.codex-auth-mode-open', source: 'path', path: '~/.codex/auth.json', op: 'stat', test: 'mode-open' },
  // A secret typed straight into settings or a tool server's env or headers (never kept: only yes or no).
  {
    fact: 'key.secret-literal-in-config', source: 'claude', path: ['env'], op: 'anyItem', test: typedInEntry,
  },
  {
    fact: 'key.secret-literal-in-config', source: 'servers', path: ['env'], op: 'anyItem', test: typedInTable,
  },
  {
    fact: 'key.secret-literal-in-config', source: 'servers', path: ['headers'], op: 'anyItem', test: typedInTable,
  },
  {
    fact: 'key.secret-literal-in-config', source: 'servers', agent: 'codex', path: ['http_headers'], op: 'anyItem', test: typedInTable,
  },
  // How long Claude Code keeps sessions (default 30 days) and whether Codex keeps prompt history (default save-all).
  {
    fact: 'key.session-retention-days', source: 'claude', path: ['cleanupPeriodDays'], op: 'value', unset: '30', expect: '365',
  },
  {
    fact: 'key.codex-history-persistence', source: 'codex', path: ['history', 'persistence'], op: 'value', unset: 'save-all', expect: 'save-all',
  },
  // Repo-declared plugin sources and enablement (project files only).
  {
    fact: 'plugin.marketplace-from-repo', source: 'claude', layers: ['project', 'project-local'], path: ['extraKnownMarketplaces'], op: 'anyItem', test: () => true,
  },
  {
    fact: 'plugin.enabled-from-repo', source: 'claude', layers: ['project', 'project-local'], path: ['enabledPlugins'], op: 'anyItem', test: (v) => v === true,
  },
]
