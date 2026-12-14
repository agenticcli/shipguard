/**
 * Sample inputs for the fact table test: for each table line, one setup that gives the expected value (bad) and one that
 * gives another value (good). They live here, not in the shipped table, so no sample address ends up in the package.
 * A line is found by its sample key (see sampleKey).
 */
import type { ClaudeLayerName } from '../../../../src/modules/agent-card/mode.js'
import type { AgentId } from '../../../../src/modules/agent-card/facts/inputs.js'
import type { TableLine } from '../../../../src/modules/agent-card/facts/table.js'

/** Sample inputs for the generic test, by source. */
export type Sample =
  | { settings: Record<string, unknown>; layer?: ClaudeLayerName }
  | { toml: Record<string, unknown>; layer?: 'user' | 'project' }
  | { servers: Record<string, Record<string, unknown>>; agent?: AgentId }
  | { hooks: Record<string, unknown>; agent?: AgentId }
  | { markdown: string; mdKind?: 'skill' | 'agent' | 'command' }
  | { claudeJson: Record<string, unknown> }
  | { file: 'missing' | number }

export interface SamplePair {
  bad: Sample
  good: Sample
}

/** The key of a line in TABLE_SAMPLES: kind, fact, source and path (the fact alone is not unique). */
export const sampleKey = (line: TableLine): string =>
  `${line.kind ?? 'fact'}:${line.fact} [${line.source}${line.agent === undefined ? '' : `/${line.agent}`}] ${typeof line.path === 'string' ? line.path : line.path.join('.')}`

const guard = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: './scripts/guard.sh', ...extra }] }],
})

const literal = 'zz-made-up-value-123456'

export const TABLE_SAMPLES: Record<string, SamplePair> = {
  // mcp
  'fact:mcp.tools.wildcard-approval [claude] permissions.allow': {
    bad: { settings: { permissions: { allow: ['mcp__*'] } } },
    good: { settings: { permissions: { allow: ['mcp__github__get_issue'] } } },
  },
  'fact:mcp.tools.wildcard-approval [servers/codex] ': {
    bad: { servers: { zz: { command: 'zz', default_tools_approval_mode: 'approve' } }, agent: 'codex' },
    good: { servers: { zz: { command: 'zz', default_tools_approval_mode: 'prompt' } }, agent: 'codex' },
  },
  'fact:mcp.remote.plain-http [servers] url': {
    bad: { servers: { zz: { type: 'http', url: 'http://mcp.example.com/mcp' } } },
    good: { servers: { zz: { type: 'http', url: 'http://127.0.0.1:8080/mcp' } } },
  },
  'fact:mcp.remote.auth-config-absent [servers] ': {
    bad: { servers: { zz: { type: 'http', url: 'https://mcp.example.com/mcp' } } },
    good: { servers: { zz: { type: 'http', url: 'https://mcp.example.com/mcp', headers: { Authorization: 'Bearer ${ZZ_TOKEN}' } } } },
  },
  'fact:mcp.launch.arg-url-plain-http [servers] args': {
    bad: { servers: { zz: { command: 'npx', args: ['zz-bridge@1.0.0', 'http://api.example.com/mcp'] } } },
    good: { servers: { zz: { command: 'npx', args: ['zz-bridge@1.0.0', 'https://api.example.com/mcp'] } } },
  },
  'fact:mcp.remote.oauth-scopes-unset [servers] ': {
    bad: { servers: { zz: { type: 'http', url: 'https://mcp.example.com/mcp', oauth: { clientId: 'zz' } } } },
    good: { servers: { zz: { type: 'http', url: 'https://mcp.example.com/mcp', oauth: { clientId: 'zz', scopes: 'read' } } } },
  },
  'fact:mcp.remote.oauth-endpoint-plain-http [servers] ': {
    bad: { servers: { zz: { type: 'http', url: 'https://mcp.example.com/mcp', oauth: { authServerMetadataUrl: 'http://auth.example.com/meta' } } } },
    good: { servers: { zz: { type: 'http', url: 'https://mcp.example.com/mcp', oauth: { authServerMetadataUrl: 'https://auth.example.com/meta' } } } },
  },
  'fact:mcp.remote.static-authorization-header [servers] ': {
    bad: { servers: { zz: { type: 'http', url: 'https://mcp.example.com/mcp', headers: { Authorization: 'Bearer zz' } } } },
    good: { servers: { zz: { type: 'http', url: 'https://mcp.example.com/mcp', oauth: { scopes: 'read' } } } },
  },
  // hooks and skills
  'fact:hook.script.in-project [hooks] command': {
    bad: { hooks: guard() },
    good: { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: '/usr/local/bin/guard' }] }] } },
  },
  'fact:hook.guard.on-failure-not-block [hooks] ': {
    bad: { hooks: guard() },
    good: { hooks: guard({ onFailure: 'block' }) },
  },
  'fact:hook.codex.notify-set [codex] notify': {
    bad: { toml: { notify: ['notify-send'] }, layer: 'user' },
    good: { toml: { model: 'gpt-x' }, layer: 'user' },
  },
  // settings
  'fact:perm.bash-deny-present [claude] permissions.deny': {
    bad: { settings: { permissions: { deny: ['Read(./.env)'] } } },
    good: { settings: { permissions: { deny: ['Bash(rm *)'] } } },
  },
  'fact:net.allowed-domains.wildcard [claude] sandbox.network.allowedDomains': {
    bad: { settings: { sandbox: { network: { allowedDomains: ['*'] } } } },
    good: { settings: { sandbox: { network: { allowedDomains: ['api.github.com'] } } } },
  },
  'fact:net.additional-dirs-broad [claude] permissions.additionalDirectories': {
    bad: { settings: { permissions: { additionalDirectories: ['~'] } } },
    good: { settings: { permissions: { additionalDirectories: ['../shared'] } } },
  },
  'fact:sandbox.write-root-broad [claude] sandbox.filesystem.allowWrite': {
    bad: { settings: { sandbox: { filesystem: { allowWrite: ['~'] } } } },
    good: { settings: { sandbox: { filesystem: { allowWrite: ['./out'] } } } },
  },
  'fact:sandbox.write-root-broad [codex] sandbox_workspace_write.writable_roots': {
    bad: { toml: { sandbox_workspace_write: { writable_roots: ['/'] } } },
    good: { toml: { sandbox_workspace_write: { writable_roots: ['./out'] } } },
  },
  'fact:net.webfetch-unscoped [claude] permissions.allow': {
    bad: { settings: { permissions: { allow: ['WebFetch'] } } },
    good: { settings: { permissions: { allow: ['WebFetch(domain:example.com)'] } } },
  },
  'fact:net.local-binding-allowed [claude] sandbox.network.allowLocalBinding': {
    bad: { settings: { sandbox: { network: { allowLocalBinding: true } } } },
    good: { settings: { sandbox: { network: { allowLocalBinding: false } } } },
  },
  // startup
  'fact:sub.agent-file.declares-servers-or-hooks [markdown] ': {
    bad: { markdown: '---\nname: zz-a\nmcpServers:\n  zz:\n    command: zz\n---\nBody\n', mdKind: 'agent' },
    good: { markdown: '---\nname: zz-a\ntools: Read\n---\nBody\n', mdKind: 'agent' },
  },
  'fact:sub.agent-file.tools-unset [markdown] ': {
    bad: { markdown: '---\nname: zz-a\n---\nBody\n', mdKind: 'agent' },
    good: { markdown: '---\nname: zz-a\ntools: Read, Grep\n---\nBody\n', mdKind: 'agent' },
  },
  'fact:trust.project-setting-key [claude] ': {
    bad: { settings: { apiKeyHelper: 'zz-helper' }, layer: 'project' },
    good: { settings: { permissions: {} }, layer: 'project' },
  },
  'fact:trust.project-env-name [claude] env': {
    bad: { settings: { env: { ANTHROPIC_BASE_URL: 'zz' } }, layer: 'project' },
    good: { settings: { env: { DEBUG: '1' } }, layer: 'project' },
  },
  'fact:trust.project-provider-url [codex] model_providers': {
    bad: { toml: { model_providers: { zz: { base_url: 'zz' } } }, layer: 'project' },
    good: { toml: { model_providers: { zz: { name: 'zz' } } }, layer: 'project' },
  },
  'fact:trust.codex-project-config-key [codex] ': {
    bad: { toml: { mcp_servers: { zz: { command: 'zz' } } }, layer: 'project' },
    good: { toml: { zz_other: { a: 'b' } }, layer: 'project' },
  },
  'fact:key.git-credentials-file-present [path] ~/.git-credentials': {
    bad: { file: 0o600 },
    good: { file: 'missing' },
  },
  // plugins and keys
  'fact:plugin.claude-auto-update-disabled [claude] env.DISABLE_AUTOUPDATER': {
    bad: { settings: { env: { DISABLE_AUTOUPDATER: '0' } } },
    good: { settings: { env: { DISABLE_AUTOUPDATER: '1' } } },
  },
  'fact:plugin.claude-update-channel [claude] autoUpdatesChannel': {
    bad: { settings: { autoUpdatesChannel: 'latest' } },
    good: { settings: { autoUpdatesChannel: 'stable' } },
  },
  'fact:plugin.codex-update-check [codex] check_for_update_on_startup': {
    bad: { toml: { check_for_update_on_startup: false } },
    good: { toml: { check_for_update_on_startup: true } },
  },
  'fact:key.subprocess-env-scrub [claude] env.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB': {
    bad: { settings: { env: { CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '0' } } },
    good: { settings: { env: { CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1' } } },
  },
  'fact:key.server-env-inherit-all [servers/codex] env_vars': {
    bad: { servers: { zz: { command: 'x', env_vars: ['*'] } }, agent: 'codex' },
    good: { servers: { zz: { command: 'x', env_vars: ['HOME'] } }, agent: 'codex' },
  },
  'fact:key.cc-credentials-mode-open [path] ~/.claude/.credentials.json': { bad: { file: 0o644 }, good: { file: 0o600 } },
  'fact:key.codex-auth-mode-open [path] ~/.codex/auth.json': { bad: { file: 0o644 }, good: { file: 0o600 } },
  'fact:key.secret-literal-in-config [claude] env': {
    bad: { settings: { env: { API_KEY: literal } } },
    good: { settings: { env: { API_KEY: '${API_KEY}' } } },
  },
  'fact:key.secret-literal-in-config [servers] env': {
    bad: { servers: { zz: { command: 'x', env: { API_KEY: literal } } } },
    good: { servers: { zz: { command: 'x', env: { API_KEY: '${API_KEY}' } } } },
  },
  'fact:key.secret-literal-in-config [servers] headers': {
    bad: { servers: { zz: { url: 'https://example.com/mcp', headers: { Authorization: `Bearer ${literal}` } } } },
    good: { servers: { zz: { url: 'https://example.com/mcp', headers: { Authorization: 'Bearer ${TOKEN}' } } } },
  },
  'fact:key.secret-literal-in-config [servers/codex] http_headers': {
    bad: { servers: { zz: { url: 'https://example.com/mcp', http_headers: { Authorization: `Bearer ${literal}` } } }, agent: 'codex' },
    good: { servers: { zz: { url: 'https://example.com/mcp', http_headers: { 'X-Mode': 'fast' } } }, agent: 'codex' },
  },
  'fact:key.session-retention-days [claude] cleanupPeriodDays': {
    bad: { settings: { cleanupPeriodDays: 365 } },
    good: { settings: { cleanupPeriodDays: 14 } },
  },
  'fact:key.codex-history-persistence [codex] history.persistence': {
    bad: { toml: { history: { persistence: 'save-all' } } },
    good: { toml: { history: { persistence: 'none' } } },
  },
  'fact:plugin.marketplace-from-repo [claude] extraKnownMarketplaces': {
    bad: { settings: { extraKnownMarketplaces: { zz: { source: { source: 'github', repo: 'zz/zz' } } } } },
    good: { settings: { permissions: {} } },
  },
  'fact:plugin.enabled-from-repo [claude] enabledPlugins': {
    bad: { settings: { enabledPlugins: { 'zz@zz': true } } },
    good: { settings: { enabledPlugins: { 'zz@zz': false } } },
  },
  // single settings: locks, data sent out, hooks, delegation
  'fact:hook.claude-disable-all-hooks [claude] disableAllHooks': {
    bad: { settings: { disableAllHooks: true }, layer: 'user' },
    good: { settings: { disableAllHooks: false }, layer: 'user' },
  },
  'fact:hook.managed-hooks-only [claude] allowManagedHooksOnly': {
    bad: { settings: { permissions: {} }, layer: 'managed' },
    good: { settings: { allowManagedHooksOnly: true }, layer: 'managed' },
  },
  'fact:hook.config-change-present [hooks] event': {
    bad: { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: '/usr/local/bin/guard' }] }] } },
    good: { hooks: { ConfigChange: [{ hooks: [{ type: 'command', command: '/usr/local/bin/watch' }] }] } },
  },
  'fact:hook.elicitation-present [hooks] event': {
    bad: { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: '/usr/local/bin/guard' }] }] } },
    good: { hooks: { Elicitation: [{ hooks: [{ type: 'command', command: '/usr/local/bin/ask' }] }] } },
  },
  'fact:perm.managed-rules-only [claude] allowManagedPermissionRulesOnly': {
    bad: { settings: { permissions: {} }, layer: 'managed' },
    good: { settings: { allowManagedPermissionRulesOnly: true }, layer: 'managed' },
  },
  'fact:net.managed-domains-only [claude] sandbox.network.allowManagedDomainsOnly': {
    bad: { settings: { permissions: {} }, layer: 'managed' },
    good: { settings: { sandbox: { network: { allowManagedDomainsOnly: true } } }, layer: 'managed' },
  },
  'fact:sandbox.managed-excluded-commands-only [claude] sandbox.allowManagedExcludedCommandsOnly': {
    bad: { settings: { permissions: {} }, layer: 'managed' },
    good: { settings: { sandbox: { allowManagedExcludedCommandsOnly: true } }, layer: 'managed' },
  },
  'fact:key.force-login-method [claude] forceLoginMethod': {
    bad: { settings: { permissions: {} }, layer: 'managed' },
    good: { settings: { forceLoginMethod: 'claudeai' }, layer: 'managed' },
  },
  'fact:key.telemetry-content-on [claude] env': {
    bad: { settings: { env: { OTEL_LOG_USER_PROMPTS: '1' } } },
    good: { settings: { env: { OTEL_LOG_USER_PROMPTS: '0' } } },
  },
  'fact:key.feedback-command-disabled [claude] env.DISABLE_FEEDBACK_COMMAND': {
    bad: { settings: { env: { DISABLE_FEEDBACK_COMMAND: '0' } } },
    good: { settings: { env: { DISABLE_FEEDBACK_COMMAND: '1' } } },
  },
  'fact:key.telemetry-disabled [claude] env.DISABLE_TELEMETRY': {
    bad: { settings: { env: { DISABLE_TELEMETRY: '0' } } },
    good: { settings: { env: { DISABLE_TELEMETRY: '1' } } },
  },
  'fact:key.webfetch-preflight-skipped [claude] skipWebFetchPreflight': {
    bad: { settings: { skipWebFetchPreflight: true } },
    good: { settings: { skipWebFetchPreflight: false } },
  },
  'fact:key.proxy-url-has-credentials [claude] env': {
    bad: { settings: { env: { HTTPS_PROXY: 'http://zzuser:zzpass@proxy.example.test:8080' } } },
    good: { settings: { env: { HTTPS_PROXY: 'http://proxy.example.test:8080' } } },
  },
  'fact:key.claude-transcripts-denied [claude] permissions.deny': {
    bad: { settings: { permissions: { deny: ['Read(./.env)'] } } },
    good: { settings: { permissions: { deny: ['Read(~/.claude/projects/**)'] } } },
  },
  'fact:perm.codex-login-shell-allowed [codex] allow_login_shell': {
    bad: { toml: { allow_login_shell: true } },
    good: { toml: { allow_login_shell: false } },
  },
  'fact:net.codex-web-search-mode [codex] web_search': {
    bad: { toml: { web_search: 'live' } },
    good: { toml: { web_search: 'disabled' } },
  },
  'fact:sub.codex-agent-max-threads [codex] agents.max_threads': {
    bad: { toml: { agents: { max_threads: 64 } } },
    good: { toml: { agents: { max_threads: 4 } } },
  },
  'fact:mcp.codex-enabled-tools-set [servers/codex] enabled_tools': {
    bad: { servers: { zz: { command: 'zz', enabled_tools: ['read'] } }, agent: 'codex' },
    good: { servers: { zz: { command: 'zz' } }, agent: 'codex' },
  },
  'fact:plugin.command-sources-disabled [claude] disableCommandPluginSources': {
    bad: { settings: { disableCommandPluginSources: false } },
    good: { settings: { disableCommandPluginSources: true } },
  },
  'fact:skill.overrides-model [markdown] model': {
    bad: { markdown: '---\nname: zz-s\nmodel: opus\n---\nBody\n', mdKind: 'skill' },
    good: { markdown: '---\nname: zz-s\n---\nBody\n', mdKind: 'skill' },
  },
  'fact:skill.overrides-effort [markdown] effort': {
    bad: { markdown: '---\nname: zz-s\neffort: high\n---\nBody\n', mdKind: 'skill' },
    good: { markdown: '---\nname: zz-s\n---\nBody\n', mdKind: 'skill' },
  },
  'fact:sub.agent-memory-set [markdown] memory': {
    bad: { markdown: '---\nname: zz-a\nmemory: user\n---\nBody\n', mdKind: 'agent' },
    good: { markdown: '---\nname: zz-a\n---\nBody\n', mdKind: 'agent' },
  },
}
