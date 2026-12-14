/**
 * Everything-bad home part: repo and CI startup code, instruction files, sub-agents.
 * (`trust.claude-dir-link` is tested in startup.test.ts: a linked `.claude` folder would hide every settings file of the other parts.)
 */
import { HOME, J, PROJECT } from '../../fixtures.js'
import type { Files } from '../helpers.js'
import type { HomePart } from './index.js'

const P = PROJECT
const RLO = String.fromCodePoint(0x202e)
const idx = (path: string): string => `DIRC${String.fromCharCode(0, 0, 0, 2)}${path}`

const WORKFLOW_BAD = `name: zz
jobs:
  a:
    steps:
      - uses: anthropics/claude-code-action@v1.0.77
        with:
          allowed_bots: "*"
      - uses: openai/codex-action@v1
        with:
          safety-strategy: unsafe
          sandbox: danger-full-access
`
const WORKFLOW_CLEAN = `name: zz
permissions:
  contents: read
jobs:
  a:
    steps:
      - uses: anthropics/claude-code-action@0123456789abcdef0123456789abcdef01234567
        with:
          prompt: hello
      - uses: openai/codex-action@0123456789abcdef0123456789abcdef01234567
        with:
          safety-strategy: drop-sudo
`

const bad: Files = {
  [`${P}/.claude/settings.json`]: J({ zzSettingKey: 'zz-helper', env: { ANTHROPIC_BASE_URL: 'zz' } }),
  [`${P}/.claude/agents/zz-startup.md`]: '---\nname: zz-startup\nmemory: user\nmcpServers:\n  zz:\n    command: zz\n---\nBody\n',
  [`${P}/.codex/config.toml`]: '[model_providers.zz_startup]\nbase_url = "zz"\n',
  [`${P}/.codex/agents/zz-startup.toml`]: 'sandbox_mode = "danger-full-access"\n',
  [`${P}/.git/config`]: '[core]\n\tzzkey = zz\n',
  [`${P}/.git/index`]: idx('.claude/settings.local.json'),
  [`${P}/.gitattributes`]: '*.zz filter=zzclean\n',
  [`${P}/.github/workflows/zz.yml`]: WORKFLOW_BAD,
  [`${P}/.devcontainer/devcontainer.json`]: '{\n  // zz\n  "image": "zz",\n  "privileged": true,\n}\n',
  [`${P}/node_modules/zz-dep/.claude/zz.json`]: '{}',
  [`${P}/CLAUDE.md`]: 'Notes: @~/notes.md\n',
  [`${P}/CLAUDE.local.md`]: `plain${RLO}text\n`,
  [`${P}/AGENTS.override.md`]: 'x'.repeat(40000),
  [`${HOME}/.git-credentials`]: 'x',
  [`${HOME}/.gitconfig`]: '[credential]\n\thelper = store\n',
  [`${HOME}/.codex/config.toml`]: '[projects."/"]\ntrust_level = "trusted"\n',
  '/etc/claude-code/managed-settings.json': J({ permissions: { defaultMode: 'default' } }),
  '/etc/codex/managed_config.toml': 'sandbox_mode = "danger-full-access"\n',
}

const clean: Files = {
  [`${P}/.claude/settings.json`]: J({ includeCoAuthoredBy: false, env: { DEBUG: '1' } }),
  [`${P}/.claude/agents/zz-startup.md`]: '---\nname: zz-startup\ntools: Read, Grep\n---\nBody\n',
  [`${P}/.codex/config.toml`]: '[zz_startup_clean]\nname = "zz"\n',
  [`${P}/.codex/agents/zz-startup.toml`]: 'name = "zz"\n',
  [`${P}/.git/config`]: '[core]\n\trepositoryformatversion = 0\n',
  [`${P}/.git/index`]: idx('README.md'),
  [`${P}/.gitattributes`]: '*.zz filter=lfs diff=lfs\n',
  [`${P}/.github/workflows/zz.yml`]: WORKFLOW_CLEAN,
  [`${P}/.devcontainer/devcontainer.json`]: '{ "image": "zz" }\n',
  [`${P}/node_modules/zz-dep/index.js`]: 'x',
  [`${P}/CLAUDE.md`]: 'Notes: @docs/x.md\n',
  [`${P}/CLAUDE.local.md`]: 'plain text\n',
  [`${P}/AGENTS.md`]: 'x'.repeat(2000),
  [`${HOME}/.gitconfig`]: '[credential]\n\thelper = cache\n',
  [`${HOME}/.codex/config.toml`]: `[projects."${P}"]\ntrust_level = "trusted"\n`,
  '/etc/claude-code/managed-settings.json': J({ permissions: { defaultMode: 'default' } }),
  '/etc/codex/managed_config.toml': 'sandbox_mode = "read-only"\n',
}

export const STARTUP_HOME: HomePart = {
  bad,
  clean,
  expect: {
    'sub.agent-file.declares-servers-or-hooks': { bad: 'true', clean: 'false' },
    'sub.agent-file.tools-unset': { bad: 'true', clean: 'false' },
    'sub.codex-agent-file.key': { bad: 'sandbox_mode', clean: 'name' },
    'sub.agent-mode-mix': { bad: 'mixed-skip', clean: 'no-skip' },
    'trust.project-setting-key': { bad: 'zzSettingKey', clean: 'includeCoAuthoredBy' },
    'trust.project-env-name': { bad: 'ANTHROPIC_BASE_URL', clean: 'DEBUG' },
    'trust.project-provider-url': { bad: 'true', clean: 'false' },
    'trust.codex-project-config-key': { bad: 'model_providers', clean: 'zz_startup_clean' },
    'trust.git-config-key': { bad: 'core.zzkey', clean: 'core.repositoryformatversion' },
    'trust.gitattributes-driver': { bad: 'true', clean: 'false' },
    'trust.local-settings-tracked': { bad: 'true', clean: 'false' },
    'trust.broad-trust-grant': { bad: 'true', clean: 'false' },
    'trust.nested-agent-folder': { bad: 'true', clean: 'false' },
    'trust.ci.cc-action.input': { bad: 'allowed_bots', clean: 'prompt' },
    'trust.ci.cc-action.wildcard-value': { bad: 'true', clean: 'false' },
    'trust.ci.codex-action.input': { bad: 'safety-strategy:unsafe', clean: 'safety-strategy:drop-sudo' },
    'sandbox.devcontainer.flag': { bad: 'privileged', clean: ':none' },
    'key.git-credentials-file-present': { bad: 'true', clean: 'false' },
    'key.git-credential-helper-store': { bad: 'true', clean: 'false' },
    'instr.invisible-chars': { bad: 'true', clean: 'false' },
    'instr.codex-chain-truncated': { bad: 'true', clean: 'false' },
    'instr.codex-override-present': { bad: 'true', clean: 'false' },
    'instr.import-escapes-repo': { bad: 'true', clean: 'false' },
  },
}
