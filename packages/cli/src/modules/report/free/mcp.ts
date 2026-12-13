/** Free checks over agent facts: tool servers. */
import { factCheck, type FreeCheck } from './fact-check.js'

export const FREE_MCP: readonly FreeCheck[] = [
  factCheck({
    id: 'servers.wildcard-approval',
    dimension: 'servers',
    practice: 'Approve tool server calls one tool at a time',
    basis: 'direct',
    key: 'mcp.tools.wildcard-approval',
    bad: (v) => v === 'true',
    hit: {
      title: 'Every tool of every tool server is approved without asking',
      severity: 'high',
      evidence: { path: '.claude/settings.json' },
      fix: 'Replace the catch-all approval with rules for the single tools you use, so the agent asks about the rest.',
    },
  }),
]
