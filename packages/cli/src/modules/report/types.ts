/**
 * report/types.ts: what goes into the report and what comes out. Plain data only.
 */
import type { AxisKey, CellValue } from '../agent-card/axes.js'
import type { DoorsResultWithNotSeen } from '../agent-card/doors.js'
import type { KeyFilePresence } from '../agent-card/cred-presence.js'
import type { FoundRow } from '../agent-card/found.js'
import type { ChangeReport } from '../change-guard/types.js'
import type { PlainFact, RowMatch, SkippedRow } from '../fact-rows/engine.js'

export type Tier = 'free' | 'pro'
export type Severity = 'high' | 'medium' | 'low'

export const DIMENSION_IDS = ['permissions', 'mcp', 'hooks', 'keys', 'sandbox', 'network', 'subagents', 'plugins', 'flaws'] as const
export type DimensionId = (typeof DIMENSION_IDS)[number]

/** One agent as read on this machine. */
export interface ReportAgent {
  id: string
  /** The name a person knows it by, for example "Claude Code". */
  name: string
  /** The starting mode, or null when it has more than one answer or was not read. */
  mode: string | null
  managedLayer: 'read' | 'none-found' | 'not-visible'
  /** `sandboxed` is true only when the agent's own sandbox holds the run inside it, so a silent run there is not an open run. */
  axes: Record<AxisKey, { judged: boolean; value: CellValue | null; sandboxed?: boolean }>
  /** Effective always-allow rules that run any program (the rule text; it is masked before it leaves the report). */
  runAnything: string[]
  /** Settings files of this agent that could not be read: every check they feed did not run. */
  unreadable: string[]
  /** A settings file of this agent was left unread only because the home folder was not read (no consent). */
  homeNotRead?: boolean
}

/** Where a tool server or hook was declared: the project's own file, the person's user settings, or the person's setting for this project. */
export type ReportScope = 'project' | 'user' | 'local'

export interface ReportServer {
  name: string
  file?: string
  /** Where it was declared. Absent = project. */
  scope?: ReportScope
  versionNotFixed: boolean
  /** The launch could not be read for sure. */
  launchUnknown: boolean
  /** A secret is typed into the server's configuration (presence only, never the value). */
  tokenTypedIn: boolean
}

export interface ReportHook {
  name: string
  file?: string
  /** Where it was declared. Absent = project. */
  scope?: ReportScope
  /** The command downloads something and pipes it into a shell. */
  fetchPipe: boolean
}

export interface ReportServers {
  /** false = the project's server or hook files could not be read at all. */
  read: boolean
  unreadable: string[]
  servers: ReportServer[]
  hooks: ReportHook[]
  approvedWithoutAsking: boolean
  /** The Claude Code sandbox is on, so tool servers and hooks run outside it. */
  runsOutsideSandbox: boolean
}

export interface ReportLocalFacts {
  agents: ReportAgent[]
  servers: ReportServers
  /** What this run found, by kind and place (counts only). Print it with `foundLines` from agent-card/found.ts. */
  found?: FoundRow[]
  /** Launch flags are read by no producer today: default false. */
  launchFlagsRead?: boolean
  /** Tool descriptions are read by no producer today: default false. */
  toolDescriptionsRead?: boolean
  /** The plain agent facts this run read (names, yes/no, short words, counts), for the Free checks that read them. */
  facts?: readonly PlainFact[]
}

/** A served row after the engine ran, with the measured confidence the server sent for it (if any). */
export type ReportOpenRow = RowMatch & { confidence?: number; sample?: number }
export interface ReportRows {
  open: ReportOpenRow[]
  clear: ReportOpenRow[]
  skipped: SkippedRow[]
  ignored: number
  /** Served rows past the row cap (part of `ignored`), present only when above zero. */
  overCap?: number
}

export interface ReportOptions {
  /** Shown on the header line. */
  version?: string
  /** Findings below this percent are uncovered, not listed. */
  threshold?: number
  /** Share of an area's checks that must have run to rate it. */
  minCoverage?: number
  /** Most an area can be rated while it holds a listed high-severity finding. null = no cap. */
  highCap?: number | null
  /** Measured confidence for a pattern check the code runs, keyed by check id. */
  measures?: Record<string, { confidence: number; sample?: number }>
  /** From the last signed descriptor: how many checks each area holds. Printed only when given. */
  rulebookChecks?: Partial<Record<DimensionId, number>>
  /** From the last signed descriptor: how many checks Pro adds. Printed in the upgrade line only when given. */
  proChecks?: number
  /** From the last signed descriptor: how many areas Pro adds. Printed in the upgrade line only when given (never counted from a local table). */
  proAreas?: number
}

export interface ReportInput {
  tier: Tier
  localFacts: ReportLocalFacts
  doors: DoorsResultWithNotSeen
  keyFiles: { project: KeyFilePresence[]; home: KeyFilePresence[] | null }
  changes: ChangeReport | null
  rows: ReportRows | 'not-loaded' | null
  /** The finding ids of the last run, to say what is new and what is still open. */
  lastRun?: { at: string; findingIds: string[] }
  options?: ReportOptions
}

// ---------------------------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------------------------

export type CheckStatus = 'followed' | 'not-followed' | 'uncovered' | 'not-checked'
export type UncoveredReason = 'below-threshold'
/** starting = the named starting percent (or a direct read); measured = replaced by an eval measure. */
export type ConfidenceBasis = 'starting' | 'measured'

export interface ReportCheck {
  id: string
  /** The best practice this check asks about, in plain words. */
  practice: string
  status: CheckStatus
  /** Why it did not run (a fixed reason), or why it is uncovered. */
  reason?: string
  /** true when the check is a note (a row with no severity): it is not rated. */
  note?: boolean
}

export interface ReportFinding {
  id: string
  /** Every row or check id that gave the same evidence. */
  ids: string[]
  dimension: DimensionId
  practice: string
  title: string
  status: 'not-followed' | 'uncovered'
  severity: Severity
  /** Percent. */
  confidence: number
  confidenceBasis: ConfidenceBasis
  /** How many cases a measure came from, when known. */
  sample?: number
  shown: boolean
  reason?: UncoveredReason
  fix: string | null
  docUrl?: string
  evidence: { path: string; key?: string }
  state: 'new' | 'still-open'
  source: 'code' | 'row'
}

export interface NotCheckedEntry {
  reason: string
  file?: string
  /** How many checks this reason stopped (0 = a general note). */
  checks: number
}

export interface ReportDimension {
  id: DimensionId
  number: number
  name: string
  tier: Tier
  /** Checks that ran and were rated (followed + not followed). */
  checked: number
  followed: number
  notFollowed: number
  uncovered: number
  /** Checks that did not run. */
  notRun: number
  /** Rows with no severity: counted as run, never rated. */
  notes: number
  /** Every check in the area, run or not. */
  total: number
  /** null = not rated. */
  rating: number | null
  notRatedReason?: string
  notChecked: NotCheckedEntry[]
  /** How many checks the signed descriptor says the area holds (Pro areas, when the rulebook is not loaded). */
  rulebookChecks?: number
  checks: ReportCheck[]
  /** Listed high-severity best practices not followed in this area (screen only; not in the findings file). */
  high: number
  /** The rating this area would have if its high-severity ones were followed: floor(10 x (followed + high) / checked). null when not rated. Screen only. */
  ifHighFixed: number | null
}

export interface ReportChanges {
  state: 'quiet' | 'quiet-changes' | 'headlines'
  headlines: number
  quiet: number
}

export interface Report {
  version: 1
  tier: Tier
  options: { threshold: number; minCoverage: number; highCap: number | null }
  dimensions: ReportDimension[]
  findings: ReportFinding[]
  /** Pro areas a Free report does not show. */
  upgrade: { areas?: number; checks?: number } | null
  changes: ReportChanges | null
  /** Served rows by outcome (null when no rows were given). */
  /** `overCap`: served rows past the row cap, not read at all (present only when above zero). */
  rows: { open: number; clear: number; skipped: number; ignored: number; notApplicable: number; overCap?: number } | null
  lastRun: { at: string; fixed: string[] } | null
  appVersion?: string
}
