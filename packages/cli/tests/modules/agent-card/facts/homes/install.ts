/**
 * Everything-bad home part: how packages and tool servers are installed and started. The bad project runs install scripts,
 * lets every dependency build, has no lock file and takes dependencies from an address or a wildcard; the clean twin does none of it.
 * The unpinned tool server of the bad home is planted by the tool server part (`zz-docker`), its pinned twin by the same part.
 */
import { HOME, J, PROJECT } from '../../fixtures.js'
import type { HomePart } from './index.js'

export const INSTALL_HOME: HomePart = {
  bad: {
    [`${PROJECT}/package.json`]: J({
      name: 'zz-app',
      scripts: { postinstall: 'node setup.js' },
      dependencies: { 'zz-git': 'github:zz/zz-tool', 'zz-any': '*' },
      pnpm: { dangerouslyAllowAllBuilds: true },
    }),
    [`${PROJECT}/pnpm-workspace.yaml`]: 'packages:\n  - a\n',
    [`${HOME}/.claude/settings.json`]: J({
      hooks: { PostToolUse: [{ matcher: 'Write', hooks: [{ type: 'command', command: 'npx zz-lint --fix' }] }] },
    }),
  },
  clean: {
    [`${PROJECT}/package.json`]: J({
      name: 'zz-app',
      scripts: { build: 'tsc' },
      dependencies: { 'zz-dep': '^1.0.0' },
    }),
    [`${PROJECT}/pnpm-lock.yaml`]: 'lockfileVersion: 9\n',
    [`${PROJECT}/pnpm-workspace.yaml`]: 'packages:\n  - a\nminimumReleaseAge: 1440\n',
    [`${HOME}/.claude/settings.json`]: J({
      hooks: { PostToolUse: [{ matcher: 'Write', hooks: [{ type: 'command', command: 'npx zz-lint@1.2.3' }] }] },
    }),
  },
  expect: {
    'install.server.unpinned': { bad: 'true', clean: 'false' },
    'install.hook.registry-run-unpinned': { bad: 'true', clean: 'false' },
    'install.script.lifecycle-in-project': { bad: 'true', clean: 'false' },
    'install.script.allow-all-builds': { bad: 'true', clean: 'false' },
    'install.release-age.set': { bad: 'false', clean: 'true' },
    'install.lockfile.absent': { bad: 'true', clean: 'false' },
    'install.dep.git-source-unpinned': { bad: 'true', clean: 'false' },
    'install.dep.wildcard-version': { bad: 'true', clean: 'false' },
  },
}
