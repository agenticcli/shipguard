/**
 * report/constants.ts: every number and every fixed sentence the report uses, in one file, so a number or a line of copy
 * can change without touching any logic. Nothing here is read from the machine or from the server.
 */

/** A finding is listed only when its confidence (percent) is at least this. Below it the finding is counted as uncovered. */
export const THRESHOLD = 60
/** An area is rated only when at least this share of its checks ran. 0 = rated on whatever was checked. */
export const MIN_COVERAGE = 0
/** The most an area can be rated while it holds a listed high-severity finding that is not followed (for example 5). null = no cap (the default). */
export const HIGH_CAP: number | null = null
/** The rating is out of this many points. */
export const RATING_MAX = 10
/** The screen width every rendered line fits in. */
export const COLUMNS = 46

/** Every confidence is a whole percent. A direct read of a named value against a closed list of exact forms. */
export const DIRECT_CONFIDENCE = 100

/** Where a pattern check starts until an eval measure replaces it. */
export const PATTERN_START_CONFIDENCE = 75

/** The starting confidence of each pattern check the code runs, by check id. Direct checks are not listed: they start at 100. */
export const CHECK_START_CONFIDENCE: Readonly<Record<string, number>> = {
  'permissions.door.a': PATTERN_START_CONFIDENCE,
  'permissions.door.b': PATTERN_START_CONFIDENCE,
  'servers.token-typed-in': PATTERN_START_CONFIDENCE,
  'servers.hook-fetch-pipe': PATTERN_START_CONFIDENCE,
}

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
  /** The one fixed line for what no producer reads yet: servers and hooks that plugins bring, and Codex hook trust. */
  pluginPartsNotRead: 'plugin servers and hooks, Codex hook trust: not read',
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
