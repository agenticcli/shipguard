/** Free checks over agent facts: skills. */
import { factCheck, type FreeCheck } from './fact-check.js'

export const FREE_SKILLS: readonly FreeCheck[] = [
  factCheck({
    id: 'servers.skill-pipe-to-shell',
    dimension: 'servers',
    practice: 'No skill downloads and runs code',
    basis: 'pattern',
    key: 'skill.pipe-to-shell',
    bad: (v) => v === 'true',
    hit: {
      title: 'A skill, command or sub-agent file downloads code and runs it in a shell',
      severity: 'high',
      evidence: { path: '.claude/skills' },
      fix: 'Remove the download-and-run line from the skill, or pin and review the script before it runs.',
    },
  }),
]
