/**
 * Facts from the setup check (the setup now against the approved one): was an instruction file added or edited since the
 * setup was approved? Read only from the check's own result; nothing else is opened here.
 *
 * - The check found changes: 'true' when one of them is an instruction file, else 'false'.
 * - The check found nothing changed: 'false'.
 * - No approved setup, or the approved setup could not be read: no fact (it cannot be told).
 */
import type { PlainFact } from '../../fact-rows/index.js'
import type { ChangeReport } from '../../change-guard/types.js'

export const INSTRUCTIONS_CHANGED = 'instr.changed-since-approval'

export function approvalFacts(changes: ChangeReport | null, setupState: string | undefined): PlainFact[] {
  if (changes !== null) {
    const all = [...changes.headlines, ...changes.quiet.items]
    return [{ kind: 'fact', key: INSTRUCTIONS_CHANGED, value: all.some((c) => c.kind === 'instruction') ? 'true' : 'false' }]
  }
  if (setupState === 'quiet') return [{ kind: 'fact', key: INSTRUCTIONS_CHANGED, value: 'false' }]
  return []
}
