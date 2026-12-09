export type Severity = 'info' | 'low' | 'medium' | 'high' | 'critical'
export type CheckCategory = 'secrets' | 'auth' | 'payments' | 'database' | 'deployment' | 'injection' | 'supply-chain' | 'crypto' | 'config'
export type Recommendation = 'SAFE_TO_SHIP' | 'REVIEW_BEFORE_SHIP' | 'DO_NOT_SHIP'
export type Confidence = 'HIGH' | 'MEDIUM' | 'LOW'

export interface Finding {
  id: string
  title: string
  severity: Severity
  category: CheckCategory
  file: string
  line?: number
  /**
   * 1-based column of the match start on its line (UTF-16 code units from the
   * start of the line after the preceding '\n').  Populated by the pro-scanner
   * via the matcher-contract adapter.
   *
   * Since 2026-08-04 this is populated for the BUNDLED CORPUS rules too — they run through
   * the same adapter on every offline scan. Still absent on findings from the hand-written
   * check modules, which have no per-match position data.
   */
  column?: number
  evidence?: string
  explanation: string
  recommendation: string
  blocking: boolean
  fix?: string
  /** Why the rule matters, from the served guidance of a rulebook rule. Absent when the release carried none. */
  why?: string
  confidence?: Confidence
  aiCodeTarget?: boolean
  suppressed?: boolean
  /** The reason saved with a `shipguard ignore` entry that suppressed this finding (screen and report "Ignored"). Not in the JSON. */
  suppressionReason?: string
  cwe?: string[]
  /**
   * Per-occurrence suppression state from the contract's CanonicalFinding.
   * - "active"    — a real finding; anti-pattern did NOT match this occurrence's line.
   * - "suppressed" — anti-pattern matched the occurrence's line; retained but non-blocking.
   * Populated for pro findings and, since 2026-08-04, for the bundled corpus rules that
   * run on every offline scan. Absent on findings from the hand-written check modules,
   * which use the shipguard-ignore comment mechanism instead.
   */
  suppressionState?: 'active' | 'suppressed'
  /**
   * The releaseId of the attested rule bundle that produced this finding.
   * Populated by the pro-scanner once Layer-1 attestation is active (Phase C).
   * Absent on free-tier findings and on pre-Phase-C pro findings.
   */
  releaseId?: string
  /**
   * Discriminant of the rule's Matcher type: "pattern" | "file-presence" | "file-relationship".
   * Populated by the pro-scanner via the matcher-contract adapter, and
   * since 2026-08-04 by the bundled corpus rules that run on every offline scan. Absent on
   * findings from the hand-written check modules.
   */
  matcherType?: string
}

export interface FileInfo {
  path: string
  content: string
  relativePath: string
  /**
   * True for a piece of a text file that is over the per-file size cap (read in chunks). Only the key check reads
   * these pieces; every other check and rule source skips them, as it skipped the whole file before chunking.
   */
  chunk?: true
}

export interface PolicyLimits {
  /** Max size in bytes for a single file (default 512 KB). Files over this are skipped. */
  maxFileSizeBytes: number
  /** Max total bytes accumulated across all files (default 256 MB). Stops collection if exceeded. */
  maxTotalBytes: number
  /** Max file count before stopping collection (default 5000). */
  maxFiles: number
}

export interface Policy {
  version: number
  project: {
    name: string
    framework: string
    risk_profile: string
  }
  scan: {
    changed_files_only: boolean
    generate_report: boolean
  }
  block: string[]
  warn: string[]
  ignore: {
    paths: string[]
  }
  report: {
    output: string
    format: string
  }
  /** Optional file-read limits to prevent OOM on large codebases. Merged with defaults if absent. */
  limits?: PolicyLimits
  /**
   * observability/audit-trail store config.
   * Optional — a scan with no `history` block uses the default path and unlimited retention.
   */
  history?: {
    /** Override for the local history store path. `SHIPGUARD_HISTORY_PATH` env wins over this. */
    path?: string
    /** Optional retention window in days. Unset = keep forever (§1.7). */
    retention_days?: number
    /**
     * ScanId reuse — override for the scanId retry-idempotency reuse window, in
     * minutes. `SHIPGUARD_SCAN_ID_REUSE_WINDOW_MINUTES` env wins over this; unset uses
     * `DEFAULT_SCAN_ID_REUSE_WINDOW_MINUTES` (constants.ts).
     */
    scan_id_reuse_window_minutes?: number
  }
}

/**
 * The local audit-trail/history store's persistence outcome for THIS scan.
 * The hard rule this type exists to enforce:
 * a scan may only claim a regression verdict when `stateStatus` is `complete` for both the
 * current run and whatever it was compared against.
 *
 *   complete    — history was read (for comparison) and written (for this scan) successfully.
 *   unavailable — history could not be read/written this run (lock timeout, disk full,
 *                 permission error, unsupported Node runtime). NOT set on a normal first-ever
 *                 write (a brand-new file being created is the ordinary case, not a failure).
 *   corrupt     — the file opened but failed `PRAGMA integrity_check`, or a migration
 *                 failed partway (forward-only; the original file is left untouched).
 */
export type StateStatus = 'complete' | 'unavailable' | 'corrupt'

/** How a repo's identity was resolved for the history store (§2.1). */
export type RepoIdKind = 'root-commit' | 'remote-url' | 'fallback-uuid'

/**
 * One instance of the ONE regression claim this schema exists to serve (§4):
 * "a previously-passing blocking rule now fails, under the same scope fingerprint,
 * within the same corpus release family."
 */
export interface RegressionEntry {
  ruleId: string
  baselineScanId: string
  baselineTimestamp: string
  currentScanId: string
  corpusVersion: { baseline: string; current: string }
  scopeFingerprint: string
}

/**
 * A rule that CANNOT be safely compared pass→fail across the two scans because the rule
 * itself (not the user's code) changed between them — new since baseline, withdrawn since
 * baseline, or its own `ruleVersion` changed. Reported separately from `regressions` so a
 * corpus/rule update is never misread as "you regressed" .
 */
export interface CoverageChangedEntry {
  ruleId: string
  reason: 'new-since-baseline' | 'withdrawn-since-baseline' | 'rule-version-changed'
  baselineRuleVersion?: string
  currentRuleVersion?: string
}

/** Why the regression comparison did not run at all for this scan. */
export type RegressionCheckSkippedReason =
  | 'no-baseline'
  | 'state-unavailable'
  | 'scope-mismatch'

export interface CheckModule {
  id: string
  name: string
  run(files: FileInfo[], policy: Policy): Finding[]
}

export interface RiskScore {
  score: number
  /**
   * @deprecated MIRROR of the top-level `ScanResult.recommendation` — read that instead.
   *
   * Note: the verdict existed in two
   * places, so patching one desynchronized the other for whichever field a consumer
   * happened to parse. Since schemaVersion 5 this copy is written ONLY by
   * `applyVerdict()` (packages/cli/src/core/verdict.ts) as an exact mirror, never
   * computed independently. It is kept for one minor version so existing parsers do
   * not break, and is scheduled for removal at the next schemaVersion bump.
   */
  recommendation: Recommendation
  totalFindings: number
  criticalCount: number
  highCount: number
  mediumCount: number
  lowCount: number
  infoCount: number
  blockingCount: number
}

/**
 * Stable codes for each degrade source.
 * Additive — new codes may be added in future minor versions.
 * Consumers MUST handle unknown codes gracefully (treat as opaque string).
 *
 *   FILE_TOO_LARGE        — one or more files exceeded the per-file size cap and were not scanned.
 *   OUTPUT_TRUNCATED      — total file count or byte ceiling was reached; collection stopped early.
 *   CODEREF_SKIPPED       — one or more pro coderef rules were skipped (minCliVersion > installed).
 *   PRO_RULES_UNAVAILABLE — pro rules could not be fetched (auth failure, network error, etc.).
 *   INVALID_UTF8          — one or more files contained invalid UTF-8 and were skipped
 *                           (scanning with replacement chars risks false-negative secret detection).
 *   UNREADABLE_FILE       — one or more files could not be read from disk (permission error,
 *                           deleted during scan, dangling symlink, etc.).
 *   COMPILE_FAILURE       — one or more pro rule bundles failed to compile (invalid regex /
 *                           invalid anti-pattern / invalid flags) — the whole bundle is degraded
 *                           rather than running a partially-compiled rule (fail-open fix).
 *   SYMLINK_SKIPPED       — one or more symlinks whose target is INSIDE the scan root were not followed
 *                           and were therefore NOT scanned (a listed note, see DEGRADE_CLASS).
 *   SYMLINK_OUTSIDE_ROOT  — one or more symlinks point OUTSIDE the scan root (or cannot be resolved); they are
 *                           never followed and the scan stops (see DEGRADE_CLASS). A skipped symlink can hide
 *                           an entire subtree (e.g. a symlinked `src/`) from the scan with no other signal.
 *   UNSCANNED_UNKNOWN_BINARY — one or more files contain NUL bytes or control data that no reading
 *                           (UTF-8 with NUL-to-space, UTF-16) explains and that show no real-binary
 *                           evidence (known magic bytes AND mostly non-printable content). The
 *                           name and extension are never used. Clear a legitimate blob by adding its
 *                           path to `ignore.paths`.
 *   FILE_KEYS_ONLY        — a text file over the per-file size cap (but under the 8 MB ceiling) was checked for
 *                           keys only; the other checks and rules did not read it. A listed note (see DEGRADE_CLASS):
 *                           a real-format key in it still stops, the file itself never does.
 *   NO_FILES_SCANNED      — zero files were actually scanned (empty tree, everything ignored or
 *                           binary, or `--changed` on a clean checkout). A scan that read nothing
 *                           can never be SAFE_TO_SHIP.
 */
export type DegradeCode =
  | 'FILE_TOO_LARGE'
  | 'OUTPUT_TRUNCATED'
  | 'CODEREF_SKIPPED'
  | 'PRO_RULES_UNAVAILABLE'
  | 'INVALID_UTF8'
  | 'UNREADABLE_FILE'
  | 'COMPILE_FAILURE'
  | 'SYMLINK_SKIPPED'
  | 'SYMLINK_OUTSIDE_ROOT'
  | 'UNSCANNED_UNKNOWN_BINARY'
  | 'FILE_KEYS_ONLY'
  | 'NO_FILES_SCANNED'

/**
 * What a degrade code does to the verdict. THE one table; every consumer reads it.
 *   stop - ShipGuard failed to do its job (rules not compiled or verified, a code check skipped, output truncated,
 *          an unreadable file, invalid text, nothing scanned, a symlink out of the root): `degraded: true`, the
 *          verdict is DO_NOT_SHIP, and --strict exits 1.
 *   note - a file was not scanned for a reason that is not a ShipGuard failure (an unknown binary, a symlink that
 *          stays inside the root, a file over the size ceiling): listed by name, the verdict is at most
 *          REVIEW_BEFORE_SHIP (never SAFE_TO_SHIP while a file is unscanned), `degraded` stays false, exit 0.
 */
export type DegradeClass = 'stop' | 'note'
export const DEGRADE_CLASS: Record<DegradeCode, DegradeClass> = {
  FILE_TOO_LARGE: 'note',
  OUTPUT_TRUNCATED: 'stop',
  CODEREF_SKIPPED: 'stop',
  PRO_RULES_UNAVAILABLE: 'stop',
  INVALID_UTF8: 'stop',
  UNREADABLE_FILE: 'stop',
  COMPILE_FAILURE: 'stop',
  SYMLINK_SKIPPED: 'note',
  SYMLINK_OUTSIDE_ROOT: 'stop',
  UNSCANNED_UNKNOWN_BINARY: 'note',
  FILE_KEYS_ONLY: 'note',
  NO_FILES_SCANNED: 'stop',
}

/** The class of a code. A code this table does not know is a stop (deny by default). */
export function degradeClassOf(code: string): DegradeClass {
  return (DEGRADE_CLASS as Record<string, DegradeClass | undefined>)[code] ?? 'stop'
}

/**
 * What the scan actually looked at (schemaVersion 6). Always present on a real scan, so the numbers
 * are never lost.
 *
 * Invariant: `discovered = scanned + sum(skipped.*, except binaryHeadOnly and keysOnly) + truncated.notReached`,
 * where `discovered` counts candidate files AFTER the ignore rules.
 */
export interface ScanCoverage {
  discovered: number
  /** Files (paths) actually scanned; equals `filesScanned`. */
  scanned: number
  skipped: {
    /** Real binaries (magic bytes AND mostly non-printable). Not degraded. */
    binary: number
    /** Over the per-file size cap. Degraded (FILE_TOO_LARGE). */
    tooLarge: number
    /** Symlinks not followed. Degraded (SYMLINK_SKIPPED). */
    symlink: number
    /** NUL/control data no reading explains, no real-binary evidence. Degraded (UNSCANNED_UNKNOWN_BINARY). */
    unknownBinary: number
    /** Invalid UTF-8 or invalid UTF-16 with BOM. Degraded (INVALID_UTF8). */
    invalidUtf8: number
    /** Could not be read, or the file name is not valid UTF-8. Degraded (UNREADABLE_FILE). */
    unreadable: number
    /** FIFO, socket or device: holds no stored content. Not degraded. */
    special: number
    /** Text files over the size cap, checked for keys only. Degraded (FILE_KEYS_ONLY). Counted in `scanned`, not in the invariant. Present only when above 0. */
    keysOnly?: number
    /** Subset of `binary` decided from the first 4,096 bytes only (files over the size cap). */
    binaryHeadOnly: number
  }
  decoded: {
    /** Files read as UTF-16 (BOM or BOM-less). */
    utf16: number
    /** Files read with NUL bytes replaced by spaces. */
    nulSubstituted: number
    /** Files scanned under more than one plausible reading (findings are merged). */
    multiReading: number
    /** SQLite and TAR files scanned through a byte-wise ASCII reading of their strings. */
    asciiStrings: number
    /** Magic-verified binaries (under the size cap) whose printable strings were also scanned. Still counted in skipped.binary. */
    binaryStringsScanned: number
  }
  /** `false`, or which cap stopped collection and how many candidates were never reached. */
  truncated: false | { by: 'maxFiles' | 'maxTotalBytes'; notReached: number }
  /** Default ignore rules that matched. Directory rules report `present` and are never walked. */
  ignoredByDefault: Array<{ pattern: string; files?: number; present?: boolean }>
  /** Files matched by `ignore.paths` in the policy. */
  ignoredByUser: number
  /** ShipGuard's own artifacts found in the scan folder (the `.gitignore` it writes holding only `.shipguard/`). Never scanned, never in `discovered`, so they cannot make an empty scan look scanned. */
  selfArtifacts: number
  mode: 'full' | 'changed'
  /**
   * Matches skipped because the value is a documented test or placeholder value (a `sk_test_` key, an example
   * key). Counted so the skip is auditable; never a finding. Optional: absent on a result built before it was counted.
   */
  ignoredTestValues?: number
  /** Firebase web config apiKeys seen (public identifiers by design). Noted on the screen, never a finding, never in the verdict. */
  publicIdentifiers?: number
  /** Findings of path-shaped rules (payments, auth, injection, config) skipped because the file is test, example or docs code. `--include-tests` turns the skip off. */
  skippedByPathRole?: { test: number; example: number; docs: number }
  /**
   * `--changed` only. `listed` = every path git reported; `outsideScope` = those outside the scan folder.
   * `nothingToCheck` is present (always `true`) only when git ran fine and nothing but ShipGuard's own
   * files changed: nothing was scanned because there was nothing to scan. That scan is still degraded (NO_FILES_SCANNED) and never SAFE_TO_SHIP.
   */
  changed?: { listed: number; outsideScope: number; nothingToCheck?: true }
  /** Project-relative names, sorted, each list capped at 50 (the counts above are exact). */
  files: {
    binary: string[]
    tooLarge: string[]
    symlink: string[]
    unknownBinary: string[]
    special: string[]
    nulSubstituted: string[]
    selfArtifacts: string[]
    /** Degrading skips by name (screen and JSON name every file). Optional: absent on a result built before 0.13.1. */
    invalidUtf8?: string[]
    unreadable?: string[]
    /** The subset of `symlink` that points outside the scan root or cannot be resolved (a stop, not a note). Optional: absent before 0.15. */
    symlinkOutside?: string[]
    /** Files checked for keys only (FILE_KEYS_ONLY). Present only when there are some. */
    keysOnly?: string[]
  }
}

/** A single reason contributing to a degraded scan. */
export interface DegradeReason {
  /** Stable machine-readable code — safe to switch/if-chain in agent logic. */
  code: DegradeCode
  /** Human-readable detail. Content may change across releases; key on `code`, not `detail`. */
  detail?: string
}

export interface ScanResult {
  findings: Finding[]
  riskScore: RiskScore
  filesScanned: number
  timestamp: string
  policyUsed: string
  /**
   * THE verdict. Always present on a real scan (stamped by `applyVerdict()`); optional
   * only so hand-built fixtures/tests can omit it.
   *
   * Fail-closed since schemaVersion 5 : when `degraded` is true this
   * is ALWAYS `DO_NOT_SHIP`, because a scan that did not read everything it was asked to
   * read cannot report that shipping is safe. The exit code is unaffected — ShipGuard is
   * passive by default and still exits 0 while saying this; only `--strict` blocks.
   */
  recommendation?: Recommendation
  rulesApplied?: number
  rulesBreakdown?: Record<string, number>
  schemaVersion?: string
  degraded?: boolean
  /**
   * Machine-readable reasons for degradation — present when `degraded` is true.
   * Each entry carries a stable `code` (safe to key on) and an optional human `detail`.
   * Empty array means the boolean was set for an unknown/legacy reason (defensive).
   * Consumers SHOULD check `degraded` first; `degradedReasons` provides the WHY.
   */
  degradedReasons?: DegradeReason[]
  creditsWarning?: boolean
  rulesVersion?: string
  /**
   * RECEIPT FIELDS (schemaVersion 5). Together they let anyone re-derive
   * what this verdict was about, without ShipGuard's cooperation and without a signing
   * pipeline. Field-mappable onto an in-toto verification predicate / SLSA VSA when
   * verifiers exist in the wild — being attestation-READY is the deliberate stopping point
   *.
   */
  /** Stable id for THIS run — the same id used for retry idempotency and the report filename. */
  runId?: string
  /**
   * SHA-256 over every file this scan actually read: `sha256(path + NUL + sha256(content))`
   * folded in sorted path order. Two scans with the same treeDigest looked at exactly the
   * same bytes, so a differing verdict is a ShipGuard change, not a code change. Absent when
   * no files were read.
   */
  treeDigest?: string
  /** The CLI build that produced this verdict. */
  cliVersion?: string
  aiCodeIssues?: number
  /**
   * Observability store fields — additive, non-breaking to the frozen --json contract.
   */
  /** Persistence outcome of the local history store for this scan. Absent on very old CLI builds. */
  stateStatus?: StateStatus
  /** true when the regression comparison did not run (no baseline, DB unavailable/corrupt, or scope mismatch). */
  regressionCheckSkipped?: boolean
  /** Machine-readable reason, present only when `regressionCheckSkipped` is true. */
  regressionCheckSkippedReason?: RegressionCheckSkippedReason
  /** Present (possibly empty) only when the comparison actually ran (`regressionCheckSkipped` is false). */
  regressions?: RegressionEntry[]
  /** Present (possibly empty) only when the comparison actually ran (`regressionCheckSkipped` is false). */
  coverageChanged?: CoverageChangedEntry[]
  /**
   * ScanId reuse — true when THIS scan's scanId was reused from a prior local
   * reservation (same repo + requested scope + working-tree content, within the reuse
   * window) rather than freshly minted. Lets a retrying agent confirm the retry idempotency
   * guarantee actually engaged. Absent on CLI builds predating this field — always populated
   * (true/false) on builds that have it. See history/scan-id.ts.
   */
  scanIdReused?: boolean
  /** What was actually scanned, skipped and ignored (schemaVersion 6). */
  coverage?: ScanCoverage
  /** Usage pings: `"on"` or `"off"` (off when an opt-out is set). Present on every scan result. */
  telemetry?: 'on' | 'off'
  /** What this run's exit code means, in one sentence. Read it next to `recommendation`; exit 0 is not "safe". */
  exitMeaning?: string
  /** Engine modules switched on or off for this run. Absent when no module is on and none is off. */
  modules?: ModulesReport
}

/** Why an engine module did not run. Closed set: safe to key on in agent logic. */
export type ModuleOffReason = 'SHIPGUARD_OFF' | 'NO_SWITCH_RULE' | 'TOKEN_REJECTED' | 'ERROR'

export interface ModuleOff {
  id: string
  reason: ModuleOffReason
}

/**
 * The `modules` key of the scan JSON: what ran and what was switched off (printed on stderr too, never silent).
 * `noConsent` lists modules whose user-level read was skipped because no consent is recorded.
 */
export interface ModulesReport {
  on: string[]
  off: ModuleOff[]
  noConsent?: string[]
}

/**
 * The `agentSetup` key of the scan JSON: present only when the agent-inventory module is on. `facts` are the plain-text
 * facts of this scan (the findings of the agent-setup rules, each MCP server with its scope and file); `change` is the
 * one line that says what moved since the last local scan, or null. `changeBasis` says why a null change is null:
 * `none` = no earlier scan of this repo was found (a first run, or a fresh checkout such as CI), `last-scan` = compared.
 */
export interface AgentSetupReport {
  counts: { settings: number; skills: number; plugins: number; mcpFiles: number; instructions: number }
  /** The one line that lists what the agent setup holds, the same words the screen and the hook text print. Absent for Free (it does not list). */
  list?: string
  facts: string[]
  /** The exact agent-config facts (parsed settings and MCP files): never a secret value, never blocking. `tier` = who sees it. */
  factRows: Array<{ id: string; kind: string; file: string; key: string; value: string; tier: 'free' | 'pro' }>
  change: string | null
  changeBasis: 'last-scan' | 'none'
}

export interface ScanOptions {
  changedOnly: boolean
  generateReport: boolean
  strict: boolean
  json: boolean
  reportPath: string
  /** `--include-tests`: do not skip findings in test, example and docs files. */
  includeTests?: boolean
}

export interface QualityGateRule {
  id: string
  framework: string[]
  frameworkVersion?: string
  category: CheckCategory
  /** Open token: the server decides which tiers exist; the CLI never enumerates them (spec 02). */
  tier: string
  severity: Severity
  subcategory?: 'vuln' | 'audit' | 'secure-default'
  confidence?: Confidence
  action?: 'block' | 'warn' | 'monitor'
  findingType?: 'vulnerability' | 'hotspot'
  version?: string
  stage?: 'draft' | 'beta' | 'canary' | 'ga' | 'deprecated' | 'archived'
  fix?: string
  /** Why the rule matters; set from the served guidance once its digest matched the signed release. */
  why?: string
  cwe?: string[]
  owasp?: string[]
  compliance?: string[]
  aiCodeTarget?: boolean
  source?: string
  sourceLicense?: 'MIT' | 'Apache-2.0' | 'original' | 'proprietary'
  url?: string
  matcher: {
    type: 'pattern' | 'file-presence' | 'file-relationship' | 'config-value'
    fileGlob: string
    patterns: string[]
    antiPatterns: string[]
    flags?: string
    context?: { requiresFile?: string; requiresPattern?: string }
  }
  explanation: string
  recommendation: string
  references?: string[]
}

export interface AuthCredentials {
  accessToken: string
  refreshToken: string
  expiresAt: number
  apiUrl: string
}

export interface RuleBundlePayload {
  rules: QualityGateRule[]
  watermark: {
    userId: string
    scanId: string
    issuedAt: number
    rulesVersion?: string
  }
  expiresAt?: number
}

export interface ProScanResult extends ScanResult {
  proRulesUsed: boolean
  creditsRemaining: number
  encryptionVerified?: boolean
}
