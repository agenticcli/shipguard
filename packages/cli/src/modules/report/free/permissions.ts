/** Free checks over agent facts: agent permissions. */
import { REASON } from '../constants.js'
import type { FreeCheck } from './fact-check.js'

const base = {
  id: 'permissions.bash-deny', dimension: 'permissions', practice: 'Block the riskiest shell commands, or run them in a sandbox', basis: 'direct',
} as const

/** Followed when a shell command is denied or the sandbox is on; open only when it was read that neither is the case. */
const bashDeny: FreeCheck = (facts) => {
  const deny = facts.filter((f) => f.kind === 'fact' && f.key === 'perm.bash-deny-present').map((f) => f.value)
  if (deny.length === 0) return { ...base, ran: false, reason: REASON.factNotRead }
  // The sandbox setting is only passed on when a file sets it, so no fact reads as off (the vendor default).
  const sandboxOn = facts.some((f) => f.kind === 'setting' && f.key === 'sandbox.enabled' && f.value === 'true')
  if (deny.includes('true') || sandboxOn) return { ...base, ran: true }
  return {
    ...base,
    ran: true,
    hit: {
      title: 'No shell command is blocked and the sandbox is off',
      severity: 'medium',
      evidence: { path: '.claude/settings.json' },
      fix: 'Add a deny rule for the riskiest shell commands, or turn the sandbox on.',
    },
  }
}

export const FREE_PERMISSIONS: readonly FreeCheck[] = [bashDeny]
