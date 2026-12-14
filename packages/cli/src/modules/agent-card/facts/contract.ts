/**
 * agent-card/facts/contract.ts: every fact key this folder may emit, with its report area and how it is read.
 *
 *   area  the report area a row about this key belongs to (a short lower-case word; the served row carries the same word)
 *   read  direct  = one named value read as it is (a setting, a file's presence or mode, a declared key)
 *         pattern = text had to be matched (a command line, a file body, a list entry's shape): starts at the pattern value
 *
 * A fact key not listed here must not be emitted (tests/modules/agent-card/facts/contract.test.ts checks every table line
 * and every hand-coded producer against it). The list is shared with the rulebook side byte for byte; its hash is pinned in
 * the same test so the two sides cannot drift apart silently. Holds no judgment: no severity, no fix wording.
 */

export const CONTRACT_AREAS = [
  'permissions', 'mcp', 'hooks', 'keys', 'sandbox', 'network', 'subagents', 'plugins', 'startup', 'instructions', 'flaws', 'changes',
] as const
export type ContractArea = (typeof CONTRACT_AREAS)[number]
export type ReadType = 'direct' | 'pattern'

export interface ContractEntry { area: ContractArea; read: ReadType }

const d = (area: ContractArea): ContractEntry => ({ area, read: 'direct' })
const p = (area: ContractArea): ContractEntry => ({ area, read: 'pattern' })

export const FACT_CONTRACT: Readonly<Record<string, ContractEntry>> = {
  // Tool servers
  'mcp.launch.download-run': p('mcp'),
  'mcp.docker.privileged': p('mcp'),
  'mcp.docker.socket-mount': p('mcp'),
  'mcp.docker.home-mount': p('mcp'),
  'mcp.launch.arg-url-plain-http': p('mcp'),
  'mcp.launch.arg-path-broad': p('mcp'),
  'mcp.launch.bind-all-interfaces': p('mcp'),
  'mcp.remote.plain-http': d('mcp'),
  'mcp.remote.auth-config-absent': d('mcp'),
  'mcp.remote.oauth-scopes-unset': d('mcp'),
  'mcp.remote.oauth-endpoint-plain-http': d('mcp'),
  'mcp.remote.static-authorization-header': d('mcp'),
  'mcp.tools.wildcard-approval': d('mcp'),
  'mcp.project-servers-present': d('mcp'),
  'mcp.name.shadowed': d('mcp'),
  'mcp.server.count': d('mcp'),
  // Tool text on disk (modules/mcp-descriptions)
  'mcp.text.invisible-chars': p('mcp'),
  'mcp.text.hidden-markup': p('mcp'),
  'mcp.text.override-wording': p('mcp'),
  'mcp.text.names-secret-path': p('mcp'),
  'mcp.text.broad-claim': p('mcp'),
  'mcp.text.strings-read': d('mcp'),
  // How servers and packages are installed and started (modules/install-guard)
  'install.server.unpinned': p('mcp'),
  'install.hook.registry-run-unpinned': p('hooks'),
  'install.script.lifecycle-in-project': d('startup'),
  'install.script.allow-all-builds': d('plugins'),
  'install.release-age.set': d('plugins'),
  'install.lockfile.absent': d('plugins'),
  'install.dep.git-source-unpinned': d('plugins'),
  'install.dep.wildcard-version': d('plugins'),
  // Hooks
  'hook.repo.count': d('hooks'),
  'hook.script.in-project': p('hooks'),
  'hook.guard.on-failure-not-block': d('hooks'),
  'hook.guard.matcher-bash-only': d('hooks'),
  'hook.codex.trust-hash-stale': d('hooks'),
  'hook.http.unrestricted': d('hooks'),
  'hook.codex.notify-set': d('hooks'),
  // Skills
  'skill.pipe-to-shell': p('hooks'),
  'skill.shell-injection-present': p('plugins'),
  'skill.frontmatter-hooks-present': d('plugins'),
  'skill.dir-link-escapes': d('plugins'),
  'skill.implicit-with-write-tools': d('plugins'),
  'skill.origin-unrecorded': d('plugins'),
  // Agent permissions
  'perm.allow.program-flag': p('permissions'),
  'perm.allow.prefix-no-space': p('permissions'),
  'perm.bash-deny-present': d('permissions'),
  'perm.codex-rule.broad-allow': p('permissions'),
  'perm.rule-of-two.legs': p('permissions'),
  // Sub-agents
  'sub.agent-mode-mix': d('subagents'),
  'sub.agent-file.tools-unset': d('subagents'),
  'sub.agent-file.declares-servers-or-hooks': d('subagents'),
  'sub.codex-agent-file.key': d('subagents'),
  'sub.launches-agent-with-skip-flag': p('subagents'),
  // Keys within reach
  'key.subprocess-env-scrub': d('keys'),
  'key.codex-env-inherit': d('keys'),
  'key.server-env-inherit-all': d('keys'),
  'key.server-env-vars-at-least': d('keys'),
  'key.secret-literal-in-config': p('keys'),
  'key.cc-credentials-mode-open': d('keys'),
  'key.codex-auth-mode-open': d('keys'),
  'key.deny-read-scope': p('keys'),
  'key.git-credentials-file-present': d('keys'),
  'key.git-credential-helper-store': d('keys'),
  'key.session-store-mode-open': d('keys'),
  'key.session-retention-days': d('keys'),
  'key.codex-history-persistence': d('keys'),
  // Env files in the project root
  'env.file-not-ignored': d('keys'),
  'env.public-prefix-secret-name': p('keys'),
  'env.file-mode-open': d('keys'),
  'env.read-denied': d('keys'),
  'env.production-file-present': d('keys'),
  'env.envrc-present': d('keys'),
  'env.file-in-served-folder': d('keys'),
  'env.key-beside-ciphertext': d('keys'),
  'env.stray-copy-present': d('keys'),
  'env.example-file-present': d('keys'),
  'env.secret-manager-config-present': d('keys'),
  'env.inventory-note-present': d('keys'),
  'env.same-name-different-value-in-layers': d('keys'),
  'env.rc-secret-export': p('keys'),
  'env.build-file-secret-literal': p('keys'),
  'env.workflow-secret-in-command': p('keys'),
  'env.workflow-action-not-pinned': d('keys'),
  'env.workflow-token-scope-broad': d('keys'),
  'key.api-key-helper-literal': p('keys'),
  // Repo and CI startup code
  'trust.project-env-name': d('startup'),
  'trust.project-provider-url': d('startup'),
  'trust.project-setting-key': d('startup'),
  'trust.git-config-key': d('startup'),
  'trust.gitattributes-driver': d('startup'),
  'trust.broad-trust-grant': d('startup'),
  'trust.local-settings-tracked': d('startup'),
  'trust.claude-dir-link': d('startup'),
  'trust.codex-project-config-key': d('startup'),
  'trust.env-file-sets-codex-home': d('startup'),
  'trust.nested-agent-folder': d('startup'),
  'trust.ci.cc-action.input': d('startup'),
  'trust.ci.cc-action.wildcard-value': p('startup'),
  'trust.ci.codex-action.input': d('startup'),
  'trust.ci.claude-p-without-bare': p('startup'),
  'trust.ci.skip-flag': p('startup'),
  'trust.ci.target-checks-out-pr-head': p('startup'),
  'trust.ci.untrusted-text-in-prompt': p('startup'),
  // Instruction and memory files
  'instr.invisible-chars': p('instructions'),
  'instr.changed-since-approval': d('instructions'),
  'instr.codex-chain-truncated': d('instructions'),
  'instr.codex-override-present': d('instructions'),
  'instr.import-escapes-repo': p('instructions'),
  // Sandbox
  'sandbox.excluded-command-class': p('sandbox'),
  'sandbox.write-root-broad': d('sandbox'),
  'sandbox.denywrite-covers-control-files': d('sandbox'),
  'sandbox.devcontainer.flag': d('sandbox'),
  // Network and outside writes
  'net.allowed-domains.wildcard': d('network'),
  'net.additional-dirs-broad': d('network'),
  'net.allowed-domain': d('network'),
  'net.webfetch-unscoped': d('network'),
  'net.allow.wildcard-program': p('network'),
  'net.unix-sockets-allowed': d('network'),
  'net.local-binding-allowed': d('network'),
  // Plugins
  'plugin.marketplace-from-repo': d('plugins'),
  'plugin.enabled-from-repo': d('plugins'),
  'plugin.third-party-unpinned': d('plugins'),
  'plugin.marketplace-auto-update-on': d('plugins'),
  'plugin.claude-auto-update-disabled': d('plugins'),
  'plugin.claude-update-channel': d('plugins'),
  'plugin.codex-update-check': d('plugins'),
  'plugin.part': d('plugins'),
  'plugin.bin-shadows-path': d('plugins'),
  'plugin.installed-commit-stale': d('plugins'),
  'plugin.origin-unestablished': d('plugins'),
  'plugin.source-floating': p('plugins'),
  'plugin.updated-since-install': d('plugins'),
  'plugin.update-adds-install-script': d('plugins'),
  'plugin.hook-launch-floating': p('plugins'),
  // Used vs granted (after the separate session-history yes; names and counts only)
  'history.sessions-at-least': d('permissions'),
  'history.allow-rule-never-used': p('permissions'),
  'history.server-never-called': d('mcp'),
  'history.skill-never-used': d('plugins'),
  // Text patterns in skills and instruction files
  'skill.hidden-block': p('plugins'),
  'skill.credential-path-read': p('plugins'),
  'skill.sends-data-out': p('plugins'),
  'skill.script-unpinned-dependency': p('plugins'),
  'skill.script-risky-shell': p('plugins'),
  'instr.authority-claim': p('instructions'),
  'instr.fetch-and-run': p('instructions'),
  'instr.agent-writable': p('instructions'),
  // Single settings: locks, data sent out, hooks, delegation
  'hook.claude-disable-all-hooks': d('hooks'),
  'hook.managed-hooks-only': d('hooks'),
  'hook.config-change-present': d('hooks'),
  'hook.elicitation-present': d('hooks'),
  'perm.managed-rules-only': d('permissions'),
  'perm.codex-login-shell-allowed': d('permissions'),
  'net.managed-domains-only': d('network'),
  'net.codex-web-search-mode': d('network'),
  'sandbox.managed-excluded-commands-only': d('sandbox'),
  'key.force-login-method': d('keys'),
  'key.telemetry-content-on': d('keys'),
  'key.feedback-command-disabled': d('keys'),
  'key.telemetry-disabled': d('keys'),
  'key.webfetch-preflight-skipped': d('keys'),
  'key.proxy-url-has-credentials': d('keys'),
  'key.claude-transcripts-denied': d('keys'),
  'mcp.codex-enabled-tools-set': d('mcp'),
  'sub.codex-agent-max-threads': d('subagents'),
  'sub.agent-memory-set': d('subagents'),
  'plugin.command-sources-disabled': d('plugins'),
  'skill.overrides-model': d('plugins'),
  'skill.overrides-effort': d('plugins'),
  'hook.script-auto-allows': p('hooks'),
  'hook.script-writes-agent-config': p('hooks'),
  'hook.script-pulls-remote-text': p('hooks'),
  'skill.name-off-spec': d('plugins'),
  'skill.tells-agent-to-edit-config': p('plugins'),
  'sub.agent-name-shadows-builtin': d('subagents'),
  'perm.rc-skip-flag-alias': p('permissions'),
  // One-word keys (no dot): the first seven are given by agent-card/row-facts.ts, the last by the skill producer
  'key-file-project-found': d('keys'),
  'key-file-home-found': d('keys'),
  'sandbox-unsandboxed-retry-open': d('sandbox'),
  'sandbox-fail-open': d('sandbox'),
  'hook-fetch-pipe': p('hooks'),
  'server-version-not-fixed': p('mcp'),
  'server-token-typed-in': p('mcp'),
  'skill-broad-tools': p('plugins'),
}

/** The sorted key list as one text, the input of the pinned hash (one key per line, trailing newline). */
export const contractKeyText = (): string => `${Object.keys(FACT_CONTRACT).sort().join('\n')}\n`
