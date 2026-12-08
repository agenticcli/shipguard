/** rules-ran.ts: the `Rules ran:` line and fallback sentences. Pure; imports nothing heavy. */

/** What rules ran in this scan (the `Rules ran:` line and the fallback sentence under the header). */
export type RulesRan =
  /** `signedOut`: a plain run with no sign-in. The run says the Pro rules did not run, so a Pro finding is never read as fixed. */
  | { kind: 'general'; signedOut?: boolean }
  | { kind: 'rulebook'; label?: string | null; count: number; /** How many of `count` the bundled general set does not have. */ proCount?: number }
  | { kind: 'partial'; count: number }
  | { kind: 'fallback'; code: 'RULEBOOK_WITHHELD' | 'RULEBOOK_UNREACHABLE' | 'PLAN_INACTIVE'; serverText?: string | null }

export function generalRulesText(n: number | null): string {
  return n === null ? 'general rules' : `${n} general rules`
}

/** The `Rules ran:` line and, for a fallback, the sentence that goes under the header. */
export function rulesRanLines(r: RulesRan | undefined, generalRuleCount: number | null, terminal = true): { runSentence: string | null; line: string } {
  const n = generalRulesText(generalRuleCount)
  if (!r || r.kind === 'general') {
    return {
      runSentence: r?.signedOut ? PRO_RULES_MESSAGE.signed_out : null,
      line: `Rules ran: ${n} (Free).`,
    }
  }
  if (r.kind === 'rulebook') {
    const who = r.label && r.label.length > 0 ? `${r.label} rulebook` : 'full rulebook'
    const pro = r.proCount !== undefined ? `; ${r.proCount} of these are Pro checks` : ''
    return { runSentence: null, line: `Rules ran: ${who}, ${r.count} rules${pro}.` }
  }
  if (r.kind === 'partial') {
    return {
      runSentence: 'Only part of the rulebook was provided; the verdict covers the rules that ran.',
      line: `Rules ran: ${r.count} rules (part of the rulebook).`,
    }
  }
  const line = `Rules ran: ${n} (full rulebook not used).`
  if (r.code === 'RULEBOOK_UNREACHABLE') {
    return {
      runSentence: 'Pro rules did not run: the rulebook could not be reached. This scan ran general rules only; it is not a full rulebook scan. Retry when you are online.',
      line,
    }
  }
  if (r.code === 'PLAN_INACTIVE') {
    // Terminal only; hooks, the gate, CI and --quiet print just the Rules ran line.
    return {
      runSentence: terminal
        ? `Pro rules did not run. ${r.serverText && r.serverText.length > 0 ? r.serverText : 'Your plan is no longer active.'} This scan ran general rules only; the verdict covers those rules only.`
        : null,
      line,
    }
  }
  return {
    runSentence: `Pro rules did not run. ${r.serverText && r.serverText.length > 0 ? r.serverText : 'The rulebook was not provided for this scan.'} This scan ran general rules only; the verdict covers those rules only.`,
    line,
  }
}


// ---------------------------------------------------------------------------
// Did the Pro rules run? One structured answer for every channel (JSON, --quiet, SARIF, the gate).
// ---------------------------------------------------------------------------

export type ProRulesReason = 'signed_out' | 'general_only' | 'no_rulebook' | 'rulebook_unreachable' | 'withheld' | 'plan_inactive'

export interface ProRulesStatus {
  ran: boolean
  reason: ProRulesReason | null
  /** The sentence, starting "Pro rules did not run"; null when they ran. */
  message: string | null
}

export const PRO_RULES_MESSAGE: Record<ProRulesReason, string> = {
  signed_out: 'Pro rules did not run: you are not signed in. A Pro finding that shows as gone in this run is not fixed.',
  general_only: 'Pro rules did not run: this scan used general rules only (--general). A Pro finding that shows as gone in this run is not fixed.',
  no_rulebook: 'Pro rules did not run: no Pro rulebook was served for this account. A Pro finding that shows as gone in this run is not fixed.',
  rulebook_unreachable: 'Pro rules did not run: the rulebook could not be reached. This scan ran general rules only; it is not a full rulebook scan.',
  withheld: 'Pro rules did not run: the server did not provide the rulebook for this scan. This scan ran general rules only.',
  plan_inactive: 'Pro rules did not run: the plan is no longer active. This scan ran general rules only.',
}

/** Whether this run used the Pro rulebook, and if not, why. A partial rulebook still ran. */
export function proRulesStatus(i: { rulebookRan: boolean; fallbackCode: string | null; signedIn: boolean; general: boolean }): ProRulesStatus {
  const reason: ProRulesReason | null =
    i.fallbackCode === 'RULEBOOK_UNREACHABLE' ? 'rulebook_unreachable'
    : i.fallbackCode === 'RULEBOOK_WITHHELD' ? 'withheld'
    : i.fallbackCode === 'PLAN_INACTIVE' ? 'plan_inactive'
    : i.rulebookRan ? null
    : i.general ? 'general_only'
    : !i.signedIn ? 'signed_out'
    : 'no_rulebook'
  return reason === null ? { ran: true, reason: null, message: null } : { ran: false, reason, message: PRO_RULES_MESSAGE[reason] }
}
