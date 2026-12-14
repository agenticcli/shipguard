/**
 * Everything-bad home part: single settings (locks in the managed file, data sent out, hooks, delegation).
 * Top-level Codex keys (login shell, web search) live in the env-layout part, which comes first; the Codex `[agents]`
 * table is planted here. The managed-file locks cannot be planted in a temp folder; their table samples cover them. Tool lists, skill and agent front matter are planted in the mcp,
 * hooks-skills and startup parts, which already own those files.
 */
import { HOME, J } from '../../fixtures.js'
import type { HomePart } from './index.js'

const HOOK = (command: string): unknown => [{ hooks: [{ type: 'command', command }] }]

export const JANUARY_HOME: HomePart = {
  bad: {
    [`${HOME}/.claude/settings.json`]: J({
      disableAllHooks: true,
      skipWebFetchPreflight: true,
      env: { OTEL_LOG_USER_PROMPTS: '1', HTTPS_PROXY: 'http://zzuser:zzpass@proxy.example.test:8080' },
    }),
    [`${HOME}/.codex/config.toml`]: '[agents]\nmax_threads = 64\n',
  },
  clean: {
    [`${HOME}/.claude/settings.json`]: J({
      disableAllHooks: false,
      skipWebFetchPreflight: false,
      disableCommandPluginSources: true,
      permissions: { deny: ['Read(~/.claude/projects/**)'] },
      env: { OTEL_LOG_USER_PROMPTS: '0', DISABLE_FEEDBACK_COMMAND: '1', DISABLE_TELEMETRY: '1', HTTPS_PROXY: 'http://proxy.example.test:8080' },
      hooks: { ConfigChange: HOOK('/usr/local/bin/zz-watch'), Elicitation: HOOK('/usr/local/bin/zz-ask') },
    }),
    [`${HOME}/.codex/config.toml`]: '[agents]\nmax_threads = 4\n',
  },
  expect: {
    'hook.claude-disable-all-hooks': { bad: 'true', clean: 'false' },
    'hook.config-change-present': { bad: 'false', clean: 'true' },
    'hook.elicitation-present': { bad: 'false', clean: 'true' },
    'perm.codex-login-shell-allowed': { bad: 'true', clean: 'false' },
    'net.codex-web-search-mode': { bad: 'live', clean: 'disabled' },
    'key.telemetry-content-on': { bad: 'true', clean: 'false' },
    'key.feedback-command-disabled': { bad: 'false', clean: 'true' },
    'key.telemetry-disabled': { bad: 'false', clean: 'true' },
    'key.webfetch-preflight-skipped': { bad: 'true', clean: 'false' },
    'key.proxy-url-has-credentials': { bad: 'true', clean: 'false' },
    'key.claude-transcripts-denied': { bad: 'false', clean: 'true' },
    'mcp.codex-enabled-tools-set': { bad: 'false', clean: 'true' },
    'sub.codex-agent-max-threads': { bad: '64', clean: '4' },
    'sub.agent-memory-set': { bad: 'true', clean: 'false' },
    'plugin.command-sources-disabled': { bad: 'false', clean: 'true' },
    'skill.overrides-model': { bad: 'true', clean: 'false' },
    'skill.overrides-effort': { bad: 'true', clean: 'false' },
  },
}
