import { Command } from 'commander'
import { EXIT_CODES, degradeClassOf } from '@agenticcli/shared'
import { loadPolicy } from '../core/policy.js'
import { logger } from '../utils/logger.js'
import { emitError } from '../utils/exit.js'
import { ERROR_CODES, OUTCOMES, NEXT_STEP_KINDS, WARNING_CODES, SCHEMA_VERSION, buildErrorEnvelope } from '../core/outcome.js'
import {
  DEFAULT_MAX_FILE_SIZE_BYTES,
  DEFAULT_MAX_FILES,
  DEFAULT_MAX_TOTAL_BYTES,
} from '../utils/fs.js'

/**
 * `shipguard schema --json`.
 *
 * Specification:
 *   "`shipguard schema --json`: machine-readable contract — schemaVersion, enum values,
 *    exit-code meanings, and the **limits block** (maxFiles, maxFileSize, unanalyzable
 *    types)"
 *
 * WHY: agents read local contracts, not doc sites. Today an agent has to hard-code what
 * `recommendation` can be, what exit 1 means, and where the file cap sits — every one of
 * those is a guess that silently rots. This is the surface where the constraints live, and
 * it is where the boundary round  writes its measured numbers.
 *
 * DELIBERATELY SMALL: this is the "small schema --json", NOT a capabilities
 * discovery surface. No negotiation, no registry, no feature flags.
 *
 * HONESTY RULE: every limit says where its value came from and whether it has been VERIFIED
 * by a real run. Until the boundary round runs, `verifiedBy` is null and `verified` is
 * false — publishing an unmeasured number as fact is exactly what this field exists to stop.
 */

declare const __SHIPGUARD_VERSION__: string | undefined

const CLI_VERSION =
  typeof __SHIPGUARD_VERSION__ !== 'undefined'
    ? __SHIPGUARD_VERSION__
    : (process.env.npm_package_version ?? '0.0.0-dev')

/** The schemaVersion the `scan --json` payload currently reports. */
export const CURRENT_SCHEMA_VERSION = SCHEMA_VERSION

export interface LimitEntry {
  /** Effective value for THIS project (policy-merged), or null when not a number. */
  value: number | null
  unit?: string
  /** 'default' or 'policy' — where the effective value came from. */
  source: 'default' | 'policy'
  /** What ShipGuard does when the limit is reached. */
  behaviorAtLimit: string
  /** How a machine detects it happened. null means there is no machine signal (by design). */
  machineSignal: string | null
  /**
   * Run id of the measurement that PROVED this row, or null when it has only been read out
   * of the code. Filled by the boundary/scale round.
   */
  verifiedBy: string | null
}

export interface SchemaContract {
  schemaVersion: string
  cliVersion: string
  contract: 'shipguard-scan-result'
  recommendation: {
    field: string
    values: string[]
    failClosed: string
    deprecatedMirrors: string[]
  }
  exitCodes: Array<{ code: number; name: string; meaning: string }>
  /** Exit-2 errors in machine mode: stdout holds exactly one object of this shape. */
  configError: { shape: string; when: string; codes: Array<{ code: string; meaning: string }> }
  degradeCodes: Array<{ code: string; class: 'stop' | 'note'; meaning: string }>
  /** Verdict values of `verdict.value` (the deprecated top-level `recommendation` carries the same). */
  verdictValues: string[]
  /** Every error code of every command: exit code, cause, fix and what an agent does next. */
  errorCodes: Record<string, { exit: number; hostExit?: { claude: number; git: number }; cause: string; fix: string; agentAction: string }>
  /** The one decision table that picks `agentAction`; modifier rows have `precedence: null`. */
  outcomes: Array<{ precedence: number | null; outcome: string; exit: string; agentAction: string; nextStep: string }>
  degradedReasonCodes: Record<string, string>
  nextStepKinds: string[]
  warningCodes: Record<string, string>
  agentActions: string[]
  /** JSON Schema 2020-12 for the `scan --json` result (schemaVersion 8). */
  jsonSchema: Record<string, unknown>
  limits: {
    maxFiles: LimitEntry
    maxFileSizeBytes: LimitEntry
    maxTotalBytes: LimitEntry
    unanalyzableTypes: Array<{ type: string; behavior: string; machineSignal: string | null; verifiedBy: string | null }>
    /** Overall statement about whether these numbers have been measured. */
    verificationStatus: string
  }
}

/** JSON Schema (draft 2020-12) of the `scan --json` result: required keys and closed enums, not every leaf. */
export function buildScanJsonSchema(): Record<string, unknown> {
  const finding = {
    type: 'object',
    required: ['id', 'occurrence', 'title', 'severity', 'confidence', 'category', 'blocking', 'file', 'line', 'endLine', 'column', 'evidence', 'evidenceInfo', 'why', 'fix', 'fixInfo', 'notAVulnerabilityIf', 'suppressed', 'suppressionState', 'origin', 'matcherType', 'aiCodeTarget', 'agentFixable', 'cwe', 'recommendation'],
    properties: {
      occurrence: { type: 'string', pattern: '^[0-9a-f]{12}$' },
      severity: { enum: ['critical', 'high', 'medium', 'low', 'info'] },
      origin: { enum: ['general', 'rulebook'] },
      // 0.15.3: true when a coding agent may fix this warning on its own (does not block, not suppressed, has fix text, check not low confidence).
      agentFixable: { type: 'boolean' },
      // 0.12 shapes, unchanged: strings (evidence is null when the finding has none).
      evidence: { type: ['string', 'null'] },
      fix: { type: 'string' },
      // 0.13 objects, under new keys (additive: no 0.12 key changes type).
      evidenceInfo: { oneOf: [{ type: 'null' }, { type: 'object', required: ['kind'], properties: { kind: { enum: ['secret', 'text'] } } }] },
      fixInfo: { type: 'object', required: ['summary', 'certainty', 'code', 'steps', 'verify', 'effort'], properties: { certainty: { enum: ['stack-specific', 'generic'] } } },
    },
  }
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: 'shipguard scan --json (schemaVersion 8)',
    type: 'object',
    required: ['schemaVersion', 'cliVersion', 'runId', 'ok', 'verdict', 'exit', 'agentAction', 'rules', 'plan', 'findings', 'coverage', 'degraded', 'degradedReasons', 'warnings', 'nextSteps'],
    properties: {
      schemaVersion: { const: SCHEMA_VERSION },
      ok: { type: 'boolean' },
      verdict: {
        type: 'object',
        required: ['value', 'reason', 'blockingCount', 'findingCount', 'complete', 'summary', 'meaning'],
        properties: { value: { enum: ['SAFE_TO_SHIP', 'REVIEW_BEFORE_SHIP', 'DO_NOT_SHIP'] } },
      },
      exit: { type: 'object', required: ['code', 'strict', 'strictWouldExit'] },
      agentAction: { enum: ['proceed', 'fix_and_rerun', 'retry', 'ask_human', 'stop'] },
      findings: { type: 'array', items: finding },
      nextSteps: {
        type: 'array',
        items: { type: 'object', required: ['order', 'kind', 'label', 'command', 'safe', 'blocking'], properties: { kind: { enum: [...NEXT_STEP_KINDS] } } },
      },
      // Present only when a module is on or switched off (SHIPGUARD_OFF=<id> names it; the same facts go to stderr).
      modules: {
        type: 'object',
        required: ['on', 'off'],
        properties: {
          on: { type: 'array', items: { type: 'string' } },
          off: {
            type: 'array',
            items: {
              type: 'object',
              required: ['id', 'reason'],
              properties: { id: { type: 'string' }, reason: { enum: ['SHIPGUARD_OFF', 'NO_SWITCH_RULE', 'TOKEN_REJECTED', 'ERROR'] } },
            },
          },
          noConsent: { type: 'array', items: { type: 'string' } },
        },
      },
      // 0.16.4 (additive): the view this run was (`code`, `pr` or `full`). `scan agents --json` is its own object: the agents object with `mode: "agents"`.
      mode: { enum: ['code', 'pr', 'full'] },
      // One entry per screen area (counts only). `checksPro` is null until signed data carries the number; `rating` is null for code areas.
      areas: {
        type: 'array',
        items: {
          type: 'object',
          required: ['id', 'name', 'part', 'tier', 'checksRun', 'checksPro', 'followed', 'notFollowed', 'notChecked', 'rating', 'confidence'],
          properties: {
            id: { type: 'string' }, name: { type: 'string' }, part: { enum: ['code', 'agents', 'packages'] }, tier: { enum: ['free', 'pro'] },
            checksRun: { type: 'integer' }, checksPro: { type: ['integer', 'null'] }, followed: { type: 'integer' }, notFollowed: { type: 'integer' },
            notChecked: { type: 'integer' }, rating: { type: ['integer', 'null'] },
            confidence: { type: ['object', 'null'], properties: { level: { enum: ['high', 'medium', 'low'] }, measured: { type: 'boolean' } } },
          },
        },
      },
      // `scan full` only: the same object as `scan agents --json`.
      agentsReport: {
        type: 'object',
        required: ['mode', 'agentReach', 'homeFolder', 'agentSetup', 'doors', 'keyFiles', 'changes', 'paidRows', 'report', 'account', 'usedVsGranted'],
        properties: {
          mode: { enum: ['agents'] },
          agentReach: { type: 'object' },
          homeFolder: { type: 'object' },
          agentSetup: { type: 'object' },
          doors: { type: 'object' },
          keyFiles: { type: 'object' },
          changes: { type: 'object' },
          paidRows: { type: 'object' },
          // The report block: version, tier, dimensions (counts and checks per area), findings, upgrade, changes, rows, lastRun.
          report: { type: 'object' },
          account: { type: 'object' },
          upgrade: { type: 'object' },
          lookBack: { type: 'object' },
          usedVsGranted: { type: 'object' },
        },
      },
      // Present only when the agent-inventory module is on. `change` is the one line that says what moved in the agent setup since the
      // last local scan (null: nothing moved, or `changeBasis` is `none` because no earlier scan of this repo was found, e.g. a fresh CI checkout).
      agentSetup: {
        type: 'object',
        required: ['counts', 'facts', 'factRows', 'change', 'changeBasis'],
        properties: {
          counts: {
            type: 'object',
            required: ['settings', 'skills', 'plugins', 'mcpFiles', 'instructions'],
            properties: { settings: { type: 'integer' }, skills: { type: 'integer' }, plugins: { type: 'integer' }, mcpFiles: { type: 'integer' }, instructions: { type: 'integer' } },
          },
          // The one list line ("Agent setup in this project: ..."), the same words the screen and the hook text print. Pro only.
          list: { type: 'string' },
          facts: { type: 'array', items: { type: 'string' } },
          // Exact agent-config facts read by parsing settings and MCP files. A fact states what a file says; it never blocks a scan.
          factRows: {
            type: 'array',
            items: {
              type: 'object',
              required: ['id', 'kind', 'file', 'key', 'value'],
              properties: { id: { type: 'string' }, kind: { type: 'string' }, file: { type: 'string' }, key: { type: 'string' }, value: { type: 'string' } },
            },
          },
          change: { type: ['string', 'null'] },
          changeBasis: { enum: ['last-scan', 'none'] },
        },
      },
      rules: {
        type: 'object',
        // Additive in schema 8 (no new required key): whether the Pro rulebook ran, and if not, why. `message` starts "Pro rules did not run".
        // Also additive: `checked` is present only on a clean, complete result where every check ran. `line` and `passedLine` are the words the screen and the hook text print.
        properties: {
          checked: {
            type: 'object',
            required: ['line', 'passed', 'passedLine'],
            properties: { line: { type: 'string' }, passed: { type: 'integer' }, passedLine: { type: 'string' } },
          },
          proRules: {
            type: 'object',
            required: ['ran', 'reason', 'message'],
            properties: {
              ran: { type: 'boolean' },
              reason: { enum: [null, 'signed_out', 'general_only', 'no_rulebook', 'rulebook_unreachable', 'withheld', 'plan_inactive'] },
              message: { type: ['string', 'null'] },
            },
          },
        },
      },
      plan: {
        type: 'object',
        required: ['status', 'reason', 'command', 'link', 'server', 'recommendation', 'usageNote', 'receiptNote'],
        properties: { recommendation: { type: 'object', required: ['eligible', 'relay', 'kind', 'reason', 'sentence', 'next', 'mute'] } },
      },
    },
  }
}

export function buildSchemaContract(limits: {
  maxFiles: number
  maxFileSizeBytes: number
  maxTotalBytes: number
}): SchemaContract {
  // Per-limit provenance, decided by comparing the effective value to the shipped default.
  // `policy.limits` is always populated (loadPolicy merges defaults in), so testing it for
  // presence would label every value "policy" — a small lie in a document whose whole job
  // is to be trustworthy about where its numbers came from.
  const src = (value: number, fallback: number): LimitEntry['source'] =>
    value === fallback ? 'default' : 'policy'
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    cliVersion: CLI_VERSION,
    contract: 'shipguard-scan-result',
    verdictValues: ['SAFE_TO_SHIP', 'REVIEW_BEFORE_SHIP', 'DO_NOT_SHIP'],
    agentActions: ['proceed', 'fix_and_rerun', 'retry', 'ask_human', 'stop'],
    errorCodes: Object.fromEntries(
      Object.entries(ERROR_CODES as Record<string, (typeof ERROR_CODES)[keyof typeof ERROR_CODES]>).map(([code, e]) => [
        code,
        {
          exit: e.exit,
          ...('exitGit' in e ? { hostExit: { claude: e.exit, git: e.exitGit } } : {}),
          cause: e.cause,
          fix: e.fix,
          agentAction: e.agentAction,
        },
      ]),
    ),
    outcomes: OUTCOMES.map((o) => ({ ...o })),
    degradedReasonCodes: Object.fromEntries(
      [
        ['FILE_TOO_LARGE', 'A listed note (not a stop): a file was over the file size limit (8 MB, or limits.maxFileSizeBytes if that is higher) and was not scanned. A text file over limits.maxFileSizeBytes (512 KB by default) up to that limit is checked for keys only (FILE_KEYS_ONLY, also a note).'],
        ['FILE_KEYS_ONLY', 'A listed note (not a stop): a text file over limits.maxFileSizeBytes (512 KB by default), up to 8 MB, was checked for keys only: the other checks and rules did not read it. A real-format key in it still stops.'],
        ['UNSCANNED_UNKNOWN_BINARY', 'A listed note (not a stop): a file holds NUL or control data no text reading explains, with no sign of a known binary format; not scanned.'],
        ['FILE_UNREADABLE', 'A file could not be read (permission, or removed during the scan). Printed as UNREADABLE_FILE by 0.12.'],
        ['INVALID_UTF8', 'A file was not valid UTF-8 and was skipped rather than mangled.'],
        ['OUTPUT_TRUNCATED', 'The file or byte limit was reached; the remaining files were not scanned.'],
        ['SYMLINK_SKIPPED', 'A symlink whose target is inside the scan folder was not followed (privacy) and was not scanned. A listed note, not a stop.'],
        ['SYMLINK_OUTSIDE_ROOT', 'A symlink points outside the scan folder (or cannot be resolved); it was not followed and was not scanned. A stop.'],
        ['CODEREF_SKIPPED', 'Rulebook rules that need a newer ShipGuard were skipped.'],
        ['PRO_RULES_UNAVAILABLE', 'The full rulebook could not be obtained.'],
        ['COMPILE_FAILURE', 'A rulebook bundle failed to compile and was refused.'],
        ['NO_FILES_SCANNED', 'Zero files were scanned: a scan that read nothing is never SAFE_TO_SHIP.'],
      ],
    ),
    nextStepKinds: [...NEXT_STEP_KINDS],
    warningCodes: { ...WARNING_CODES },
    jsonSchema: buildScanJsonSchema(),
    recommendation: {
      field: 'recommendation',
      // Closed set. Deliberately NOT extended for degraded scans — a new value would be a
      // fail-open trap for the very common `recommendation !== 'DO_NOT_SHIP'` parser.
      values: ['SAFE_TO_SHIP', 'REVIEW_BEFORE_SHIP', 'DO_NOT_SHIP'],
      failClosed:
        'When `degraded` is true the recommendation is ALWAYS DO_NOT_SHIP — a scan that ' +
        'did not do its job (rules not verified, a check skipped, output truncated, an unreadable file, invalid text, nothing scanned, a symlink out of the folder) cannot report that shipping is safe. ' +
        'A file listed as not scanned for a note reason (an unknown binary, a symlink inside the folder, a file over the size ceiling) leaves `degraded` false and gives at most REVIEW_BEFORE_SHIP, never SAFE_TO_SHIP. ' +
        'The exit code is unaffected: ShipGuard is passive by default and still exits 0 ' +
        'while saying this. Only --strict turns it into a hard stop.',
      deprecatedMirrors: ['riskScore.recommendation'],
    },
    configError: {
      shape: '{ "schemaVersion": "8", "ok": false, "error": { "code", "message", "cause", "fix", "command" }, "agentAction": string, "exit": { "code": number } }',
      when: 'every error of every command with --json or --sarif (exit 2, 3 or 130): stdout is exactly this one JSON object; the same error is on stderr as the one error template.',
      codes: Object.entries(ERROR_CODES as Record<string, (typeof ERROR_CODES)[keyof typeof ERROR_CODES]>)
        .filter(([, e]) => e.exit === 2)
        .map(([code, e]) => ({ code, meaning: e.cause })),
    },
    exitCodes: [
      {
        code: EXIT_CODES.SAFE,
        name: 'COMPLETED',
        meaning:
          'The scan ran. The verdict is in the `recommendation` field — NOT in this exit ' +
          'code. Returned even when findings are blocking and even when `degraded` is true.',
      },
      {
        code: EXIT_CODES.BLOCKED,
        name: 'BLOCKED',
        meaning:
          'Opt-in hard stop. Returned only with --strict, when there is at least one ' +
          'blocking finding OR the scan did not finish (`degraded: true`); or with ' +
          '--check-regressions when a previously-passing rule now fails.',
      },
      {
        code: EXIT_CODES.CONFIG_ERROR,
        name: 'CONFIG_ERROR',
        meaning:
          'Bad policy file, unknown flag, or a non-project directory without --all. Never ' +
          'used for a degraded-but-completed scan.',
      },
      {
        code: EXIT_CODES.RUNTIME_ERROR,
        name: 'RUNTIME_ERROR',
        meaning:
          'The scan could not meaningfully run at all — zero rules applied, or an explicit ' +
          '--pro request whose rulebook could not be obtained (pass --allow-degraded to opt into a ' +
          'general-rules fallback instead), or an environment, network, sign-in or internal error.',
      },
    ],
    degradeCodes: [
      { code: 'FILE_TOO_LARGE', class: degradeClassOf('FILE_TOO_LARGE'), meaning: 'One or more files were over the file size limit (8 MB, or limits.maxFileSizeBytes if that is higher) and were not scanned.' },
      { code: 'FILE_KEYS_ONLY', class: degradeClassOf('FILE_KEYS_ONLY'), meaning: 'One or more text files were over limits.maxFileSizeBytes (up to 8 MB) and were checked for keys only, not fully scanned. Raise limits.maxFileSizeBytes to scan them fully.' },
      { code: 'OUTPUT_TRUNCATED', class: degradeClassOf('OUTPUT_TRUNCATED'), meaning: 'The file-count or total-bytes ceiling was reached; collection stopped early.' },
      { code: 'CODEREF_SKIPPED', class: degradeClassOf('CODEREF_SKIPPED'), meaning: 'One or more rulebook coderef rules need a newer CLI and were skipped.' },
      { code: 'PRO_RULES_UNAVAILABLE', class: degradeClassOf('PRO_RULES_UNAVAILABLE'), meaning: 'The full rulebook could not be obtained (sign-in, rate limit, network or server).' },
      { code: 'INVALID_UTF8', class: degradeClassOf('INVALID_UTF8'), meaning: 'One or more files were not valid UTF-8 and were skipped rather than mangled.' },
      { code: 'UNREADABLE_FILE', class: degradeClassOf('UNREADABLE_FILE'), meaning: 'One or more files could not be read from disk.' },
      { code: 'COMPILE_FAILURE', class: degradeClassOf('COMPILE_FAILURE'), meaning: 'A rulebook bundle failed to compile; the whole bundle was refused rather than partly run.' },
      { code: 'SYMLINK_SKIPPED', class: degradeClassOf('SYMLINK_SKIPPED'), meaning: 'One or more symlinks whose target is inside the scan folder were not followed (privacy) and were not scanned.' },
      { code: 'SYMLINK_OUTSIDE_ROOT', class: degradeClassOf('SYMLINK_OUTSIDE_ROOT'), meaning: 'One or more symlinks point outside the scan folder (or cannot be resolved); they were not followed and were not scanned.' },
      { code: 'UNSCANNED_UNKNOWN_BINARY', class: degradeClassOf('UNSCANNED_UNKNOWN_BINARY'), meaning: 'One or more files hold NUL or control data that no text reading explains and show no sign of a known binary format; they were not scanned. Add their paths to ignore.paths if they are safe.' },
      { code: 'NO_FILES_SCANNED', class: degradeClassOf('NO_FILES_SCANNED'), meaning: 'Zero files were scanned (empty tree, everything ignored or binary, or --changed where every changed file was ignored or unreadable). A scan that read nothing is never SAFE_TO_SHIP. --changed when git reports no changed files is the same code and also sets coverage.changed.nothingToCheck: true (nothing was scanned: not safe, --strict exits 1).' },
    ],
    limits: {
      maxFiles: {
        value: limits.maxFiles,
        unit: 'files',
        source: src(limits.maxFiles, DEFAULT_MAX_FILES),
        behaviorAtLimit: 'Collection stops; the remaining files are NOT scanned.',
        machineSignal: 'degraded:true + degradedReasons[].code === "OUTPUT_TRUNCATED"',
        verifiedBy: null,
      },
      maxFileSizeBytes: {
        value: limits.maxFileSizeBytes,
        unit: 'bytes',
        source: src(limits.maxFileSizeBytes, DEFAULT_MAX_FILE_SIZE_BYTES),
        behaviorAtLimit: 'A text file over this size, up to 8 MB (or this value, if higher), is checked for keys only and listed by name (FILE_KEYS_ONLY, a note: the verdict is at most REVIEW_BEFORE_SHIP unless a key is found); past that the file is skipped unread, listed as not scanned (the verdict is at most REVIEW_BEFORE_SHIP) and the rest of the scan continues.',
        machineSignal: 'coverage.notScanned[] entries with code "FILE_KEYS_ONLY" or "FILE_TOO_LARGE" (both class "note", degraded stays false)',
        verifiedBy: null,
      },
      maxTotalBytes: {
        value: limits.maxTotalBytes,
        unit: 'bytes',
        source: src(limits.maxTotalBytes, DEFAULT_MAX_TOTAL_BYTES),
        behaviorAtLimit: 'Collection stops; the remaining files are NOT scanned.',
        machineSignal: 'degraded:true + degradedReasons[].code === "OUTPUT_TRUNCATED"',
        verifiedBy: null,
      },
      unanalyzableTypes: [
        {
          type: 'binary',
          behavior: 'Real binaries (known format AND mostly non-printable content) are skipped and counted. The file name and extension are never used. SQLite and TAR files are scanned through their ASCII strings.',
          // Counted, not degraded, except when nothing at all was scanned (NO_FILES_SCANNED).
          machineSignal: 'coverage.skipped.binary (no degrade); degradedReasons[].code === "NO_FILES_SCANNED" when nothing was scanned',
          verifiedBy: null,
        },
        {
          type: 'utf16',
          behavior: 'Decoded and scanned (BOM, and BOM-less when the bytes fit UTF-16). Findings use code-unit columns of the decoded text.',
          machineSignal: 'coverage.decoded.utf16',
          verifiedBy: null,
        },
        {
          type: 'nul-in-text',
          behavior: 'A text file with a few stray NUL bytes is scanned with each NUL read as one space (lines and columns unchanged). A key split by a NUL byte is not matched.',
          machineSignal: 'coverage.decoded.nulSubstituted',
          verifiedBy: null,
        },
        {
          type: 'unknown-binary',
          behavior: 'NUL or control data that no reading explains and with no real-binary evidence: skipped and listed as not scanned (the verdict is at most REVIEW_BEFORE_SHIP, never SAFE_TO_SHIP).',
          machineSignal: 'coverage.notScanned[] entries with code "UNSCANNED_UNKNOWN_BINARY" and class "note" (degraded stays false)',
          verifiedBy: null,
        },
        {
          type: 'special',
          behavior: 'FIFO, socket and device nodes hold no stored content: counted, not read, not degraded.',
          machineSignal: 'coverage.skipped.special',
          verifiedBy: null,
        },
        {
          type: 'invalid-utf8',
          behavior: 'Skipped unread — decoding with replacement characters can destroy a secret that straddles the bad bytes.',
          machineSignal: 'degradedReasons[].code === "INVALID_UTF8"',
          verifiedBy: null,
        },
        {
          type: 'symlink',
          behavior: 'Never followed. A symlink that stays inside the project folder is listed as not scanned (a note); a symlink pointing out of the project root is refused and stops the scan.',
          machineSignal: 'coverage.notScanned[] code "SYMLINK_SKIPPED" class "note" (inside the folder); degradedReasons[].code === "SYMLINK_OUTSIDE_ROOT" (outside); "UNREADABLE_FILE" when a changed path resolves outside the root',
          verifiedBy: null,
        },
        {
          type: 'unreadable',
          behavior: 'Skipped — permission error, deleted mid-scan, dangling symlink.',
          machineSignal: 'degradedReasons[].code === "UNREADABLE_FILE"',
          verifiedBy: null,
        },
        {
          type: 'ignored-by-default',
          behavior: 'Not collected: node_modules, dist, build, .next, coverage, .git, vendor, tmp, out, lockfiles, *.log, *.min.js, *.map and ShipGuard’s own artifacts. Images and other media are NOT ignored: they are classified by content.',
          machineSignal: 'coverage.ignoredByDefault (counts per rule); coverage.ignoredByUser',
          verifiedBy: null,
        },
        {
          type: 'skipped-by-path-role',
          behavior: 'Findings of path-shaped rules (payments, sign-in checks, injection, config) in test, example and docs files are skipped and counted. Provider-prefixed keys are never skipped by path. `--include-tests` turns the skip off.',
          machineSignal: 'coverage.skippedByPathRole ({ test, example, docs } finding counts)',
          verifiedBy: null,
        },
      ],
      verificationStatus:
        'UNVERIFIED — these values are read from configuration, not measured. The ' +
        'boundary/scale round fills every verifiedBy with the run id that proved it. ' +
        'Until then, treat them as declared limits, not observed ones.',
    },
  }
}

export function schemaCommand(): Command {
  return new Command('schema')
    .description('Print the machine-readable scan contract: verdict values, exit codes, and scan limits')
    .option('--json', 'Output the contract as JSON (the machine-readable form)')
    .addHelpText('after', `
Run this inside a project to see the limits THAT project actually uses (its
shipguard.policy.yml is merged in); run it anywhere else for the defaults.

Examples:
  shipguard schema --json            The contract, for an agent or a script
  shipguard schema                   The same thing, readable

Exit codes:
  0  Printed.
  2  Config error — the project's policy file could not be read.`)
    .action(async (opts: { json?: boolean }) => {
      const cwd = process.cwd()

      let contract: SchemaContract
      try {
        const policy = await loadPolicy(cwd)
        contract = buildSchemaContract({
          maxFiles: policy.limits?.maxFiles ?? DEFAULT_MAX_FILES,
          maxFileSizeBytes: policy.limits?.maxFileSizeBytes ?? DEFAULT_MAX_FILE_SIZE_BYTES,
          maxTotalBytes: policy.limits?.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES,
        })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        emitError(
          buildErrorEnvelope({
            code: 'INVALID_POLICY',
            message: 'shipguard.policy.yml could not be read.',
            cliVersion: CLI_VERSION,
            cause: message,
            extra: { file: 'shipguard.policy.yml' },
          }),
          { machine: Boolean(opts.json) },
        )
        return
      }

      if (opts.json) {
        console.log(JSON.stringify(contract, null, 2))
        return
      }

      console.log(renderSchemaHuman(contract))
    })
}

/** Readable rendering of the same contract — same facts, no second source of truth. */
export function renderSchemaHuman(c: SchemaContract): string {
  const lines: string[] = []
  lines.push(`ShipGuard scan contract — schemaVersion ${c.schemaVersion} (CLI ${c.cliVersion})`)
  lines.push('')
  lines.push(`Verdict field: ${c.recommendation.field}`)
  lines.push(`  Values: ${c.recommendation.values.join(', ')}`)
  lines.push(`  Fail-closed: ${c.recommendation.failClosed}`)
  lines.push(`  Deprecated copies: ${c.recommendation.deprecatedMirrors.join(', ')}`)
  lines.push('')
  lines.push('Exit codes:')
  for (const e of c.exitCodes) lines.push(`  ${e.code}  ${e.name} — ${e.meaning}`)
  lines.push('')
  lines.push(`Errors with --json/--sarif: stdout is ${c.configError.shape}`)
  lines.push('Every error code (exit, what an agent does next):')
  for (const [code, e] of Object.entries(c.errorCodes)) lines.push(`  ${code} [exit ${e.exit}, ${e.agentAction}] — ${e.cause}. Fix: ${e.fix}`)
  lines.push('')
  lines.push('Limits:')
  for (const [name, entry] of Object.entries(c.limits)) {
    if (name === 'unanalyzableTypes' || name === 'verificationStatus') continue
    const l = entry as LimitEntry
    lines.push(`  ${name}: ${l.value} ${l.unit ?? ''} (${l.source})`)
    lines.push(`    at the limit: ${l.behaviorAtLimit}`)
    lines.push(`    machine signal: ${l.machineSignal ?? 'none'}`)
  }
  lines.push('')
  lines.push('File types that are not analyzed:')
  for (const t of c.limits.unanalyzableTypes) lines.push(`  ${t.type} — ${t.behavior}`)
  lines.push('')
  lines.push(c.limits.verificationStatus)
  return lines.join('\n')
}
