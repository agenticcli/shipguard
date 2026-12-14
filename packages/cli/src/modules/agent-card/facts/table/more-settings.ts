/**
 * Fact table lines: single settings the agents document and a setup either sets or leaves at the vendor default.
 * Managed-file lines read the managed layer only: with no managed file there is no answer (never "false"). Neutral facts only;
 * which value is a gap is left to the served rows. See ../table.ts for the line shape.
 */
import type { ItemTest, TableLine } from '../table.js'

const truthy = (v: unknown): boolean => v === true || v === 1 || v === '1' || (typeof v === 'string' && v.toLowerCase() === 'true')
const word = (v: unknown): string => (truthy(v) ? 'true' : 'false')

const OTEL_CONTENT = new Set(['OTEL_LOG_USER_PROMPTS', 'OTEL_LOG_TOOL_CONTENT', 'OTEL_LOG_TOOL_DETAILS', 'OTEL_LOG_ASSISTANT_RESPONSES', 'OTEL_LOG_RAW_API_BODIES'])
const PROXY_NAMES = /^(?:https?|all)_proxy$/i

/** An exporter content switch of the agent that is turned on. */
const contentSwitchOn: ItemTest = (v, ctx) => ctx.key !== undefined && OTEL_CONTENT.has(ctx.key) && truthy(v)

/** A proxy address with a user and a password inside it (`scheme://user:pass@host`). Never kept. */
const proxyWithLogin: ItemTest = (v, ctx) => typeof v === 'string' && ctx.key !== undefined && PROXY_NAMES.test(ctx.key) && /^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^/@\s:]+:[^/@\s]+@/.test(v.trim())

/** A deny rule that closes reading the agent's saved sessions folder. */
const deniesTranscripts: ItemTest = (v) => typeof v === 'string' && /^Read\(.*\.claude\/projects\b/.test(v.trim())

const hookEvent = (event: string): ItemTest => (v) => v === event

const setText: ItemTest = (v) => typeof v === 'string' && v.trim() !== ''

export const MORE_SETTINGS_LINES: readonly TableLine[] = [
  // Hooks
  { fact: 'hook.claude-disable-all-hooks', source: 'claude', layers: ['user'], path: ['disableAllHooks'], op: 'value', unset: 'false', map: word },
  { fact: 'hook.managed-hooks-only', source: 'claude', layers: ['managed'], path: ['allowManagedHooksOnly'], op: 'value', unset: 'false', map: word, expect: 'false' },
  { fact: 'hook.config-change-present', source: 'hooks', path: ['event'], op: 'anyItem', test: hookEvent('ConfigChange'), expect: 'false' },
  { fact: 'hook.elicitation-present', source: 'hooks', path: ['event'], op: 'anyItem', test: hookEvent('Elicitation'), expect: 'false' },
  // Managed locks (managed file only)
  { fact: 'perm.managed-rules-only', source: 'claude', layers: ['managed'], path: ['allowManagedPermissionRulesOnly'], op: 'value', unset: 'false', map: word, expect: 'false' },
  { fact: 'net.managed-domains-only', source: 'claude', layers: ['managed'], path: ['sandbox', 'network', 'allowManagedDomainsOnly'], op: 'value', unset: 'false', map: word, expect: 'false' },
  { fact: 'sandbox.managed-excluded-commands-only', source: 'claude', layers: ['managed'], path: ['sandbox', 'allowManagedExcludedCommandsOnly'], op: 'value', unset: 'false', map: word, expect: 'false' },
  { fact: 'key.force-login-method', source: 'claude', layers: ['managed'], path: ['forceLoginMethod'], op: 'value', unset: 'unset', expect: 'unset' },
  // Data the agent sends out, and what it keeps
  { fact: 'key.telemetry-content-on', source: 'claude', path: ['env'], op: 'anyItem', test: contentSwitchOn },
  { fact: 'key.feedback-command-disabled', source: 'claude', path: ['env', 'DISABLE_FEEDBACK_COMMAND'], op: 'value', unset: 'false', map: word, expect: 'false' },
  { fact: 'key.telemetry-disabled', source: 'claude', path: ['env', 'DISABLE_TELEMETRY'], op: 'value', unset: 'false', map: word, expect: 'false' },
  { fact: 'key.webfetch-preflight-skipped', source: 'claude', path: ['skipWebFetchPreflight'], op: 'value', unset: 'false', map: word },
  { fact: 'key.proxy-url-has-credentials', source: 'claude', path: ['env'], op: 'anyItem', test: proxyWithLogin },
  { fact: 'key.claude-transcripts-denied', source: 'claude', path: ['permissions', 'deny'], op: 'anyItem', test: deniesTranscripts, expect: 'false' },
  // Codex
  { fact: 'perm.codex-login-shell-allowed', source: 'codex', path: ['allow_login_shell'], op: 'value', unset: 'true', map: word, expect: 'true' },
  { fact: 'net.codex-web-search-mode', source: 'codex', path: ['web_search'], op: 'value', unset: 'cached', expect: 'live' },
  {
    fact: 'sub.codex-agent-max-threads', source: 'codex', path: ['agents', 'max_threads'], altPaths: [['agents', 'max_concurrent_threads_per_session']],
    op: 'value', unset: 'unset', expect: '64',
  },
  {
    fact: 'mcp.codex-enabled-tools-set', source: 'servers', agent: 'codex', path: ['enabled_tools'], op: 'anyItem',
    test: (v) => Array.isArray(v) && v.length > 0,
  },
  // Plugins, skills, sub-agents
  { fact: 'plugin.command-sources-disabled', source: 'claude', path: ['disableCommandPluginSources'], op: 'value', unset: 'false', map: word, expect: 'false' },
  { fact: 'skill.overrides-model', source: 'markdown', mdKind: 'skill', path: ['model'], op: 'anyItem', test: setText },
  { fact: 'skill.overrides-effort', source: 'markdown', mdKind: 'skill', path: ['effort'], op: 'anyItem', test: setText },
  { fact: 'sub.agent-memory-set', source: 'markdown', mdKind: 'agent', path: ['memory'], op: 'anyItem', test: setText },
]
