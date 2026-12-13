/** Free checks over agent facts: hooks. */
import { factCheck, type FreeCheck } from './fact-check.js'

export const FREE_HOOKS: readonly FreeCheck[] = [
  // A cloned project that declares hooks runs its own programs on your agent's events.
  factCheck({
    id: 'servers.hook-repo-count',
    dimension: 'servers',
    practice: 'The project declares no hooks of its own',
    basis: 'direct',
    key: 'hook.repo.count',
    bad: (v) => Number(v) > 0,
    hit: {
      title: 'This project declares hooks that run programs on your agent\'s events',
      severity: 'medium',
      evidence: { path: '.claude/settings.json' },
      fix: 'Read each hook the project declares before you trust it, and remove any you did not choose.',
    },
  }),
]
