/**
 * report/free/fact-check.ts: the one shape every Free agent-fact check has.
 *
 * A Free check is one question over one fact key: it ran and is followed, it ran and is not followed (a hit with its own
 * fix), or it did not run because the fact was not read. It never guesses: no fact = "skipped: fact not read".
 */
import type { PlainFact } from '../../fact-rows/index.js'
import type { CheckHit, CodeCheck } from '../checks.js'
import type { Basis } from '../confidence.js'
import { REASON } from '../constants.js'
import type { DimensionId } from '../types.js'

/** One Free check over the agent facts. `agent`: the one agent it is about (left out of the report when that agent is absent). */
export type FreeCheck = ((facts: readonly PlainFact[]) => CodeCheck) & { readonly agent?: string }

export interface FactCheckSpec {
  id: string
  /** The one agent this check is about; absent = any agent. */
  agent?: 'claude-code' | 'codex'
  dimension: DimensionId
  practice: string
  basis: Basis
  /** The fact key (kind `fact` unless `kind` says otherwise). */
  key: string
  kind?: string
  /** true when a read value means the practice is not followed. */
  bad: (value: string) => boolean
  hit: CheckHit
}

/** A check over one fact key: open when any value is bad, followed when values were read and none is bad, else not run. */
export function factCheck(spec: FactCheckSpec): FreeCheck {
  const { key, kind = 'fact', bad, hit, agent, ...base } = spec
  const check = (facts: readonly PlainFact[]): CodeCheck => {
    const values = facts.filter((f) => f.kind === kind && f.key === key).map((f) => f.value)
    if (values.length === 0) return { ...base, ran: false, reason: REASON.factNotRead }
    return values.some(bad) ? { ...base, ran: true, hit } : { ...base, ran: true }
  }
  return agent === undefined ? check : Object.assign(check, { agent })
}
