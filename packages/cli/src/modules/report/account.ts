/**
 * report/account.ts: the account lines at the end of the agent setup screen, and the two small JSON objects that carry the same facts.
 *
 * Three states: signed out, signed in on Free, signed in on Pro. Nothing here is a plan fact: the plan name, the scan numbers
 * and the counts of what Pro adds are passed in by the caller (they come from the signed plan data). Never an email address,
 * an account id or a key: the only thing about the account that is printed is the plan name.
 */
import { safeName } from './text.js'

/** The real command names (src/commands/login.ts and upgrade.ts). */
export const LOGIN_COMMAND = 'shipguard login'
export const UPGRADE_COMMAND = 'shipguard upgrade'

/** A stored sign-in whose plan could not be read (offline or no reply): not claimed as signed in; the report is the Free one. */
const NOT_VERIFIED = 'Sign-in could not be verified (offline): this is a Free report.'

/** The same line when the service answered, but slowly or not at all: the cause is named in plain words. */
const NOT_VERIFIED_WHY = {
  timeout: 'Sign-in not verified (no answer in 20 s): this is a Free report.',
  'rate-limited': 'Sign-in not verified (too many requests, try later): this is a Free report.',
} as const

const notVerifiedLine = (a: AccountView): string => (a.notVerified !== undefined ? NOT_VERIFIED_WHY[a.notVerified] : NOT_VERIFIED)

/** What the caller knows about the account. Every number is optional: a missing one is left out, never guessed. */
export interface AccountView {
  signedIn: boolean
  /** The plan tier: 'free' or 'pro'. null = signed in but the plan was not read. */
  plan: 'free' | 'pro' | null
  /** The plan's display name from the signed plan data, when it was read. */
  planName?: string
  /** Rulebook scans used and the monthly allowance. Both must be given to print the count. */
  scansUsed?: number
  scansAllowance?: number
  /** How many areas Pro adds, from the signed plan data. Absent when the data gave none (nothing is counted from a local table). */
  proAreas?: number
  /** The server's own usage sentence (already cleaned), used only when the two numbers above are not both given. */
  usageText?: string
  /** Why a signed-in plan could not be read, when the rows request was cut off or refused for volume. Default wording: offline. */
  notVerified?: 'timeout' | 'rate-limited'
}

/** What Pro adds, from the signed plan data. A count that was not given is left out, never worked out from a local table. */
export interface UpgradeCounts { areas?: number; checks?: number }

const isCount = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0

/** The scan count as `used/allowance`, or null unless both numbers are whole and the allowance is above zero. */
export function scanCount(a: AccountView): string | null {
  return isCount(a.scansUsed) && isCount(a.scansAllowance) && a.scansAllowance > 0 ? `${a.scansUsed}/${a.scansAllowance}` : null
}

/** The line about the plan for a signed-in Pro account. */
function proLine(a: AccountView, dot: string): string {
  const name = a.planName !== undefined && a.planName !== '' ? safeName(a.planName, 24) : 'Pro'
  const count = scanCount(a)
  if (count !== null) return `${name} plan ${dot} ${count} rulebook scans used this month`
  if (a.usageText !== undefined && a.usageText !== '') return `${name} plan ${dot} ${safeName(a.usageText, 60)}`
  return `${name} plan`
}

/** What Pro adds, in counts only; null when the plan data gave no count. `areaNames` (optional) lists the areas. */
function addsLine(u: UpgradeCounts | null, areaNames: string[] | undefined, short: boolean): string | null {
  const areas = u?.areas
  if (areas === undefined) return null
  const where = `${areas} more ${areas === 1 ? 'area' : 'areas'}`
  const what = u?.checks !== undefined ? `${u.checks} more best practices in ${where}` : where
  const names = areaNames !== undefined && areaNames.length > 0 ? `: ${areaNames.join(', ')}` : ''
  return `Pro checks ${what}${short ? '' : ' on this same setup'}${names}.`
}

/**
 * The account block for the wide screen: 1 to 3 lines, no leading space. Signed in with an unknown plan gets one line and
 * no call to action (the plan is not known, so nothing is claimed about it).
 */
export function accountLines(a: AccountView, u: UpgradeCounts | null, opts: { areaNames?: string[]; dot?: string; short?: boolean } = {}): string[] {
  const dot = opts.dot ?? '·'
  if (a.signedIn && a.plan === 'pro') return [proLine(a, dot)]
  if (a.signedIn && a.plan === null) return [notVerifiedLine(a)]
  const first = a.signedIn ? 'Signed in (plan: Free).' : `Free run, not signed in. To sign in: ${LOGIN_COMMAND}`
  const adds = addsLine(u, opts.areaNames, opts.short === true)
  return [first, ...(adds !== null ? [adds] : []), `Try Pro: ${UPGRADE_COMMAND}`]
}

/** The one line in the plain block. */
export function accountPlainLine(a: AccountView, dot = '·'): string {
  if (a.signedIn && a.plan === 'pro') return proLine(a, dot)
  if (a.signedIn && a.plan === null) return notVerifiedLine(a)
  return a.signedIn ? `Signed in (plan: Free). Try Pro: ${UPGRADE_COMMAND}` : `Free run, not signed in. Sign in: ${LOGIN_COMMAND}. Try Pro: ${UPGRADE_COMMAND}`
}

export interface AccountJson { signedIn: boolean; plan: 'free' | 'pro' | null; scansUsed?: number; scansAllowance?: number; login?: string }
export interface UpgradeJson { areasAdded?: number; practicesAdded?: number; how: string }

/** The account object for `--json`: the tier word, only when both are known the two scan numbers, and the sign-in command while signed out. */
export function accountJson(a: AccountView): AccountJson {
  const both = isCount(a.scansUsed) && isCount(a.scansAllowance)
  return { signedIn: a.signedIn, plan: a.plan, ...(both ? { scansUsed: a.scansUsed!, scansAllowance: a.scansAllowance! } : {}), ...(!a.signedIn ? { login: LOGIN_COMMAND } : {}) }
}

/** The upgrade object for `--json`: present for anyone not on Pro. */
export function upgradeJson(a: AccountView, u: UpgradeCounts | null): UpgradeJson | null {
  if (a.signedIn && a.plan === 'pro') return null
  return { ...(u?.areas !== undefined ? { areasAdded: u.areas } : {}), ...(u?.checks !== undefined ? { practicesAdded: u.checks } : {}), how: UPGRADE_COMMAND }
}
