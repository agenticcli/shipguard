/** Everything-bad home part: where installed plugins and skills came from. Made-up names only. */
import type { HomePart } from './index.js'
import { HOME, J, PROJECT } from '../../fixtures.js'

const PLUG = `${HOME}/.claude/plugins`
const CLONE = `${PLUG}/marketplaces/zz-shelf`
const OLD = `${PLUG}/cache/zz-shelf/zz-cache/1.0.0`
const NEW = `${PLUG}/cache/zz-shelf/zz-cache/2.0.0`
const SHA = 'd'.repeat(40)
const pkg = (scripts: Record<string, string>): string => J({ name: 'zz-cache', scripts })

const record = (installedAt: string, lastUpdated: string): Record<string, unknown> => ({ scope: 'user', installPath: NEW, version: '2.0.0', installedAt, lastUpdated, gitCommitSha: SHA })
const hooksFile = (command: string): string => J({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command }] }] } })
const shelf = J({ 'zz-shelf': { source: { source: 'github', repo: 'zz/zz-shelf' }, installLocation: CLONE } })
const entry = (source: unknown): string => J({ name: 'zz-shelf', plugins: [{ name: 'zz-cache', source }] })

export const PLUGIN_CACHE_HOME: HomePart = {
  bad: {
    [`${PLUG}/installed_plugins.json`]: J({
      version: 2,
      plugins: {
        'zz-cache@zz-shelf': [record('2026-12-01T10:00:00.000Z', '2026-12-10T10:00:00.000Z')],
        'zz-orphan@zz-lost': [{ scope: 'user', installPath: `${PLUG}/cache/zz-lost/zz-orphan/1.0.0`, gitCommitSha: SHA }],
      },
    }),
    [`${PLUG}/known_marketplaces.json`]: shelf,
    [`${CLONE}/.claude-plugin/marketplace.json`]: entry({ source: 'github', repo: 'zz/zz-cache' }),
    [`${CLONE}/.git/HEAD`]: 'ref: refs/heads/main\n',
    [`${CLONE}/.git/refs/heads/main`]: `${SHA}\n`,
    [`${OLD}/.claude-plugin/plugin.json`]: '{}',
    [`${NEW}/package.json`]: pkg({ postinstall: 'node setup.js' }),
    [`${NEW}/commands/zz.md`]: 'x',
    [`${NEW}/hooks/hooks.json`]: hooksFile('npx -y zz-tool'),
  },
  clean: {
    [`${PLUG}/installed_plugins.json`]: J({ version: 2, plugins: { 'zz-cache@zz-shelf': [record('2026-12-01T10:00:00.000Z', '2026-12-01T10:00:00.000Z')] } }),
    [`${PLUG}/known_marketplaces.json`]: shelf,
    [`${CLONE}/.claude-plugin/marketplace.json`]: entry({ source: 'github', repo: 'zz/zz-cache', sha: SHA }),
    [`${CLONE}/.git/HEAD`]: 'ref: refs/heads/main\n',
    [`${CLONE}/.git/refs/heads/main`]: `${SHA}\n`,
    [`${OLD}/.claude-plugin/plugin.json`]: '{}',
    [`${NEW}/package.json`]: pkg({ test: 'zz-test' }),
    [`${NEW}/commands/zz.md`]: 'x',
    // The shared market clone lists the two plugins of the keys part, both fixed to a full commit.
    [`${PLUG}/marketplaces/zz-market/.claude-plugin/marketplace.json`]: J({
      name: 'zz-market',
      plugins: [
        { name: 'zz-plug', source: { source: 'github', repo: 'zz/zz-plug', sha: SHA } },
        { name: 'zz-two', source: { source: 'github', repo: 'zz/zz-two', sha: SHA } },
      ],
    }),
    [`${PROJECT}/skills-lock.json`]: J({ version: 1, skills: { 'zz-clean': { source: 'zz/zz-skills', sourceType: 'github' } } }),
  },
  expect: {
    'plugin.origin-unestablished': { bad: 'true', clean: 'false' },
    'plugin.source-floating': { bad: 'true', clean: 'false' },
    'plugin.updated-since-install': { bad: 'true', clean: 'false' },
    'plugin.update-adds-install-script': { bad: 'true', clean: 'false' },
    'plugin.hook-launch-floating': { bad: 'true', clean: 'false' },
    'skill.origin-unrecorded': { bad: 'true', clean: 'false' },
  },
}
