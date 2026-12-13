/** Free checks over agent facts: keys within reach. */
import { factCheck, type FreeCheck } from './fact-check.js'

export const FREE_KEYS: readonly FreeCheck[] = [
  factCheck({
    id: 'keys.claude-env-not-scrubbed', agent: 'claude-code', dimension: 'keys', basis: 'direct',
    practice: 'Strip secrets from the programs Claude Code starts',
    key: 'key.subprocess-env-scrub', bad: (v) => v === 'off',
    hit: {
      title: 'Programs Claude Code starts inherit every secret in your environment', severity: 'medium',
      evidence: { path: 'Claude Code settings', key: 'CLAUDE_CODE_SUBPROCESS_ENV_SCRUB' },
      fix: 'Set CLAUDE_CODE_SUBPROCESS_ENV_SCRUB to 1 in the env block of your Claude Code user settings.',
    },
  }),
  factCheck({
    id: 'keys.codex-env-inherit-all', agent: 'codex', dimension: 'keys', basis: 'direct',
    practice: 'Limit the environment Codex hands to the programs it starts',
    key: 'key.codex-env-inherit', bad: (v) => v === 'all',
    hit: {
      title: 'Programs Codex starts inherit your whole environment, secret-named variables included', severity: 'medium',
      evidence: { path: '~/.codex/config.toml', key: 'shell_environment_policy' },
      fix: 'In the Codex config set shell_environment_policy.inherit to "core", or set ignore_default_excludes to false.',
    },
  }),
  factCheck({
    id: 'keys.server-env-inherit-all', agent: 'codex', dimension: 'keys', basis: 'direct',
    practice: 'Hand tool servers only the variables they need',
    key: 'key.server-env-inherit-all', bad: (v) => v === 'true',
    hit: {
      title: 'A Codex tool server is handed a wide set of environment variables', severity: 'medium',
      evidence: { path: '~/.codex/config.toml', key: 'env_vars' },
      fix: 'List only the variable names that tool server needs in its env_vars, with no wildcard.',
    },
  }),
  factCheck({
    id: 'keys.claude-login-file-open', agent: 'claude-code', dimension: 'keys', basis: 'direct',
    practice: 'Keep the Claude Code login file private to you',
    key: 'key.cc-credentials-mode-open', bad: (v) => v === 'true',
    hit: {
      title: 'The Claude Code login file can be read by other users on this machine', severity: 'high',
      evidence: { path: '~/.claude/.credentials.json' },
      fix: 'Run chmod 600 on ~/.claude/.credentials.json so only you can read it.',
    },
  }),
  factCheck({
    id: 'keys.codex-login-file-open', agent: 'codex', dimension: 'keys', basis: 'direct',
    practice: 'Keep the Codex login file private to you',
    key: 'key.codex-auth-mode-open', bad: (v) => v === 'true',
    hit: {
      title: 'The Codex login file can be read by other users on this machine', severity: 'high',
      evidence: { path: '~/.codex/auth.json' },
      fix: 'Run chmod 600 on ~/.codex/auth.json so only you can read it.',
    },
  }),
]
