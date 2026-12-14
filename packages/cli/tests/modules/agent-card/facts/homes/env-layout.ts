/** Everything-bad home part: env layout around the files (names only), shell start-up exports, build files, workflow secret use. */
import { HOME, J, PROJECT } from '../../fixtures.js'
import type { HomePart } from './index.js'

const P = PROJECT
const PIN = '0123456789abcdef0123456789abcdef01234567'
const BAD_FLOW = `name: zz-env
on: push
jobs:
  a:
    steps:
      - uses: acme/zz-action@v2
      - run: echo "token is \${{ secrets.ZZ_TOKEN }}"
`
const CLEAN_FLOW = `name: zz-env
on: push
permissions:
  contents: read
jobs:
  a:
    steps:
      - uses: acme/zz-action@${PIN}
      - run: ./deploy.sh
        env:
          ZZ_TOKEN: \${{ secrets.ZZ_TOKEN }}
`

export const ENV_LAYOUT_HOME: HomePart = {
  bad: {
    [`${P}/.github/workflows/zz-env.yml`]: BAD_FLOW,
    [`${P}/.claude/settings.local.json`]: J({ env: { ZZ_LAYER: 'one' } }),
    [`${HOME}/.claude/settings.json`]: J({ env: { ZZ_LAYER: 'two', DISABLE_AUTOUPDATER: '0' }, apiKeyHelper: 'zzzz9999zzzz9999zzzz9999zzzz9999', autoUpdatesChannel: 'latest' }),
    [`${HOME}/.codex/config.toml`]: 'check_for_update_on_startup = false\nallow_login_shell = true\nweb_search = "live"\n',
    [`${HOME}/.bashrc`]: "export ZZ_API_TOKEN=zzzz9999zzzz9999zzzz\nalias zzcc='claude --dangerously-skip-permissions'\n",
    [`${P}/Dockerfile`]: 'ENV ZZ_SECRET_KEY=zzzz9999zzzz9999zzzz\n',
    [`${P}/docker-compose.yml`]: 'services:\n  a:\n    environment:\n      - ZZ_PASSWORD=zzzz9999zzzz\n',
  },
  clean: {
    [`${P}/.github/workflows/zz-env.yml`]: CLEAN_FLOW,
    [`${P}/.claude/settings.local.json`]: J({ env: { ZZ_LAYER: 'one' } }),
    [`${HOME}/.claude/settings.json`]: J({ env: { ZZ_LAYER: 'one', DISABLE_AUTOUPDATER: '1' }, apiKeyHelper: '/usr/local/bin/zz-fetch-key', autoUpdatesChannel: 'stable' }),
    [`${HOME}/.codex/config.toml`]: 'check_for_update_on_startup = true\nallow_login_shell = false\nweb_search = "disabled"\n',
    [`${HOME}/.bashrc`]: "export ZZ_API_TOKEN=\"$(zz-get-token)\"\nexport ZZ_MODE=fast\nalias zzcc='claude'\n",
    [`${P}/Dockerfile`]: 'ARG ZZ_SECRET_KEY\n',
    [`${P}/docker-compose.yml`]: 'services:\n  a:\n    environment:\n      - ZZ_PASSWORD=${ZZ_PASSWORD}\n',
    [`${P}/.env.example`]: 'ZZ_NAME=\n',
    [`${P}/.sops.yaml`]: 'creation_rules: []\n',
    [`${P}/SECRETS.md`]: 'Where each secret lives.\n',
  },
  expect: {
    'env.example-file-present': { bad: 'false', clean: 'true' },
    'env.secret-manager-config-present': { bad: 'false', clean: 'true' },
    'env.inventory-note-present': { bad: 'false', clean: 'true' },
    'env.same-name-different-value-in-layers': { bad: 'true', clean: 'false' },
    'env.rc-secret-export': { bad: 'true', clean: 'false' },
    'env.build-file-secret-literal': { bad: 'true', clean: 'false' },
    'env.workflow-secret-in-command': { bad: 'true', clean: 'false' },
    'env.workflow-action-not-pinned': { bad: 'true', clean: 'false' },
    'env.workflow-token-scope-broad': { bad: 'true', clean: 'false' },
    'key.api-key-helper-literal': { bad: 'true', clean: 'false' },
    'plugin.claude-auto-update-disabled': { bad: 'false', clean: 'true' },
    'plugin.claude-update-channel': { bad: 'latest', clean: 'stable' },
    'plugin.codex-update-check': { bad: 'false', clean: 'true' },
  },
}
