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
      runSentence: r?.signedOut ? 'Pro rules did not run: you are not signed in. A Pro finding that shows as gone in this run is not fixed.' : null,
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

