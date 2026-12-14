/**
 * report/constants.ts: every number and every fixed sentence the report uses, in one file, so a number or a line of copy
 * can change without touching any logic. Nothing here is read from the machine or from the server.
 */

/** The rating is out of this many points. */
export const RATING_MAX = 10
/** The screen width every rendered line fits in. */
export const COLUMNS = 46

/**
 * Confidence is a whole percent: the one-sided 95% Wilson lower bound (z = 1.645) of correct over verified examples. It never
 * reaches 100. High from HIGH_FROM, medium from MEDIUM_FROM, low under it. A low served row is listed and not counted.
 */
export const WILSON_Z = 1.645
export const MAX_PERCENT = 99
export const HIGH_FROM = 75
export const MEDIUM_FROM = 50

/** The fixed reasons a check did not run. Nothing else is printed as a reason. */
export const REASON = {
  notSeen: 'not seen',
  rulebookNotLoaded: 'rulebook not loaded',
  noChecksLoaded: 'no checks loaded',
  noAgentSetUp: 'no agent set up',
  homeFolderNotRead: 'home folder not read',
  launchFlagsNotRead: 'launch flags not read',
  toolDescriptionsNotRead: 'tool descriptions not read',
  factNotRead: 'skipped: fact not read',
  /** The one fixed line for what no producer reads yet: servers and hooks that plugins bring. */
  pluginPartsNotRead: 'plugin servers and hooks: not read',
  /** Followed by the file name. */
  couldNotRead: 'could not read',
} as const

/** The words the screen and the findings file use for one check. */
export const STATUS_WORDS = {
  followed: 'followed',
  notFollowed: 'not followed',
  uncovered: 'uncovered',
  notChecked: 'not checked',
  notRated: 'not rated',
} as const

/** The one sentence every report ends with, in these words on every screen form and in the findings file. */
export const LAYERED_DEFENSE_STATEMENT = 'One layer of a layered defense, not the single source of truth: your coding agent validates.'

/** Closing lines on the plain screen report: the whole statement, at most 4 lines, each at most 46 columns. */
export const SCREEN_CLOSING: readonly string[] = [
  'One layer of a layered defense, not the',
  'single source of truth: your coding agent',
  'validates.',
]

/** The statement carried in the findings file (`about`) and in any saved report document. */
export const JSON_ABOUT =
  `${LAYERED_DEFENSE_STATEMENT} From the permissions and access it can read, ShipGuard checks your agent setup ` +
  'against best practices and gives this report to your coding agent to review. Run on a schedule, it gives you a baseline ' +
  'and shows regressions.'

/** Who is asked to validate the findings. */
export const JSON_VALIDATE_WITH = 'your coding agent'

/** The version of the report shape. */
export const REPORT_VERSION = 1
