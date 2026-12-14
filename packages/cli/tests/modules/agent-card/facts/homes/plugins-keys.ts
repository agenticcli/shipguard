/** Everything-bad home part: plugins and keys within reach. Made-up names only. */
import type { HomePart } from './index.js'
import { HOME, J, PROJECT } from '../../fixtures.js'

const CREDS = `${HOME}/.claude/.credentials.json`
const AUTH = `${HOME}/.codex/auth.json`
const SESSION = `${HOME}/.claude/projects/zz-app/session-one.jsonl`
const PLUG = `${HOME}/.claude/plugins`
const FOLDER = `${PLUG}/cache/zz-market/zz-plug/1.0.0`
const SHA = 'a'.repeat(40)
const SHA_OLD = 'c'.repeat(40)
const CLONE = `${PLUG}/marketplaces/zz-market`
const FOLDER_TWO = `${PLUG}/cache/zz-market/zz-two/1.0.0`
/** The second plugin is pinned to `two`; the clone sits at SHA (clean) or at a newer commit (bad). */
const installed = (extra: Record<string, unknown>, two: string): string =>
  J({
    version: 2,
    plugins: {
      'zz-plug@zz-market': [{ scope: 'user', installPath: FOLDER, version: '1.0.0', ...extra }],
      'zz-two@zz-market': [{ scope: 'user', installPath: FOLDER_TWO, version: '1.0.0', gitCommitSha: two }],
    },
  })
const market = (autoUpdate: boolean): string => J({ 'zz-market': { source: { source: 'github', repo: 'zz/zz-market' }, autoUpdate, installLocation: CLONE } })

export const PLUGINS_KEYS_HOME: HomePart = {
  bad: {
    [`${HOME}/.claude/settings.json`]: J({ env: { CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '0', ZZ_API_KEY: 'zz-made-up-value-123456' }, cleanupPeriodDays: 365 }),
    [`${PROJECT}/.claude/settings.json`]: J({
      permissions: { deny: ['Read(./.env)'] },
      extraKnownMarketplaces: { 'zz-market': { source: { source: 'github', repo: 'zz/zz-market' } } },
      enabledPlugins: { 'zz-plug@zz-market': true },
    }),
    [`${HOME}/.codex/config.toml`]: [
      '[shell_environment_policy]', 'inherit = "all"',
      '[history]', 'persistence = "save-all"',
      '[mcp_servers.zz-keys]', 'command = "zz-tool"', 'env_vars = ["*"]',
    ].join('\n'),
    '/etc/codex/config.toml': 'mcp_oauth_credentials_store = "file"\ncli_auth_credentials_store = "file"\n',
    [CREDS]: 'x', [AUTH]: 'x', [SESSION]: 'x',
    [`${PLUG}/installed_plugins.json`]: installed({}, SHA_OLD),
    [`${PLUG}/known_marketplaces.json`]: market(true),
    [`${CLONE}/.git/HEAD`]: 'ref: refs/heads/main\n',
    [`${CLONE}/.git/refs/heads/main`]: `${SHA}\n`,
    [`${FOLDER}/hooks/hooks.json`]: '{}',
    [`${FOLDER}/bin/zz-plug-tool`]: 'x',
  },
  clean: {
    [`${HOME}/.claude/settings.json`]: J({
      env: { CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1', ZZ_API_KEY: '${ZZ_API_KEY}' }, cleanupPeriodDays: 14, permissions: { deny: ['Read(~/.ssh/**)'] },
    }),
    [`${PROJECT}/.claude/settings.json`]: J({ enabledPlugins: { 'zz-plug@zz-market': false } }),
    [`${HOME}/.codex/config.toml`]: [
      '[shell_environment_policy]', 'inherit = "core"',
      '[history]', 'persistence = "none"',
      '[mcp_servers.zz-keys]', 'command = "zz-tool"', 'env_vars = ["HOME"]',
    ].join('\n'),
    '/etc/codex/config.toml': 'mcp_oauth_credentials_store = "keyring"\ncli_auth_credentials_store = "keyring"\n',
    [CREDS]: 'x', [AUTH]: 'x', [SESSION]: 'x',
    [`${PLUG}/installed_plugins.json`]: installed({ gitCommitSha: SHA }, SHA),
    [`${PLUG}/known_marketplaces.json`]: market(false),
    [`${CLONE}/.git/HEAD`]: 'ref: refs/heads/main\n',
    [`${CLONE}/.git/refs/heads/main`]: `${SHA}\n`,
    [`${FOLDER}/commands/zz.md`]: 'x',
    [`${FOLDER}/bin/zz-plug-other`]: 'x',
  },
  badModes: { [CREDS]: 0o644, [AUTH]: 0o644, [SESSION]: 0o664 },
  cleanModes: { [CREDS]: 0o600, [AUTH]: 0o600, [SESSION]: 0o600 },
  expect: {
    'key.subprocess-env-scrub': { bad: 'off', clean: 'on' },
    'key.codex-env-inherit': { bad: 'all', clean: 'core' },
    'key.server-env-inherit-all': { bad: 'true', clean: 'false' },
    'key.cc-credentials-mode-open': { bad: 'true', clean: 'false' },
    'key.codex-auth-mode-open': { bad: 'true', clean: 'false' },
    'key.secret-literal-in-config': { bad: 'true', clean: 'false' },
    'key.deny-read-scope': { bad: 'project-only', clean: 'user-or-managed' },
    'key.session-store-mode-open': { bad: 'true', clean: 'false' },
    'key.session-retention-days': { bad: '365', clean: '14' },
    'key.codex-history-persistence': { bad: 'save-all', clean: 'none' },
    'plugin.marketplace-from-repo': { bad: 'true', clean: 'false' },
    'plugin.enabled-from-repo': { bad: 'true', clean: 'false' },
    'plugin.third-party-unpinned': { bad: 'true', clean: 'false' },
    'plugin.marketplace-auto-update-on': { bad: 'true', clean: 'false' },
    'plugin.part': { bad: 'hooks', clean: 'commands' },
    'plugin.installed-commit-stale': { bad: 'true', clean: 'false' },
  },
}
