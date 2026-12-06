/**
 * modules/token.ts: the module token handshake (plan v9 section 1.1, final judge must-fix 1).
 *
 * A module that needs a Pro switch owns one token `sgmod-<name>`. A CLI that has the module built in
 * and not switched off adds the token to the `frameworks` list it already sends with the rulebook
 * request. The server serves the module's rules (an ordinary pattern rule `<token>.switch.on`, plus
 * list rules for fresh lists) only to a client that asked for the token; the signed-manifest selector
 * of an old CLI never expects them, so nothing needs filtering and nothing falls back.
 *
 * The module is ON only when `<token>.switch.on` is in the verified rules the scan uses. Not there, or
 * no verified bundle = OFF, recorded as NO_SWITCH_RULE. Never degraded, never a block. No version compare.
 *
 * `sgmod-*` rules are counted in no rule-count line: callers split them with `withoutModuleRules`.
 */

export const MODULE_TOKEN_PREFIX = 'sgmod-'
/** The server accepts at most 20 frameworks per request (platform inputCaps) and 64 chars per name. */
export const MAX_REQUEST_FRAMEWORKS = 20
export const MAX_TOKEN_CHARS = 64

// Fits the rule id regex `{framework}.{category}.{slug}`: lower-case words joined by single dashes.
const TOKEN_RE = /^sgmod-[a-z0-9]+(?:-[a-z0-9]+)*$/

export function tokenProblem(token: string): string | null {
  if (token.length > MAX_TOKEN_CHARS) return 'longer than 64 characters'
  if (!TOKEN_RE.test(token)) return 'not of the form sgmod-<name>'
  return null
}

export function switchRuleId(token: string): string {
  return `${token}.switch.on`
}

/** True for a rule that belongs to a module token (switch rule or list rule). */
export function isModuleRuleId(id: string): boolean {
  return id.startsWith(MODULE_TOKEN_PREFIX)
}

/** The module is on only when its switch rule is among the verified rules of this scan. */
export function switchIsOn(token: string, verifiedRules: ReadonlyArray<{ id: string }> | undefined): boolean {
  if (!verifiedRules) return false
  const id = switchRuleId(token)
  return verifiedRules.some((r) => r.id === id)
}

/**
 * The frameworks list to send: the detected names unchanged, then the tokens. A token that would take
 * the list past 20 entries, or that is malformed, is returned in `rejected` (the module goes off with
 * TOKEN_REJECTED, so nothing is dropped silently). No tokens = the same array back.
 */
export function withTokens(frameworks: string[], tokens: readonly string[]): { frameworks: string[]; sent: string[]; rejected: string[] } {
  if (tokens.length === 0) return { frameworks, sent: [], rejected: [] }
  const out = [...frameworks]
  const sent: string[] = []
  const rejected: string[] = []
  for (const t of tokens) {
    if (tokenProblem(t) !== null || (!out.includes(t) && out.length >= MAX_REQUEST_FRAMEWORKS)) {
      rejected.push(t)
      continue
    }
    if (!out.includes(t)) out.push(t)
    sent.push(t)
  }
  return { frameworks: out, sent, rejected }
}

/** Rules without the module-token ones, for every rule-count line. The same array when there are none. */
export function withoutModuleRules<T extends { id: string }>(rules: T[] | undefined): T[] | undefined {
  if (!rules || !rules.some((r) => isModuleRuleId(r.id))) return rules
  return rules.filter((r) => !isModuleRuleId(r.id))
}
