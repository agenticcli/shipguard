import { createHash } from 'node:crypto'
import type { Finding, ScanResult } from '@agenticcli/shared'
import { occurrenceKey } from './outcome.js'
import { cleanPath, escapeLines, visibleEscapes } from './safe-text.js'
import { baselineOf } from './tracking.js'
import type { BaselineState, FixedEntry, Verified } from './tracking.js'
import { CLI_VERSION } from './telemetry.js'

// SARIF 2.1.0 — https://docs.oasis-open.org/sarif/sarif/v2.1.0/sarif-v2.1.0.html
// Emitted by `shipguard scan --sarif` for GitHub Code Scanning interop.

const SARIF_SCHEMA = 'https://schemastore.azurewebsites.net/schemas/json/sarif-2.1.0.json'
const SARIF_VERSION = '2.1.0'
/** The public project page (same repository the CLI's issue links point to). */
const INFORMATION_URI = 'https://github.com/agenticcli/shipguard'

type SarifLevel = 'error' | 'warning' | 'note' | 'none'

const SEVERITY_TO_LEVEL: Record<Finding['severity'], SarifLevel> = {
  critical: 'error',
  high: 'error',
  medium: 'warning',
  low: 'note',
  info: 'note',
}

const SEVERITY_TO_SCORE: Record<Finding['severity'], number> = {
  critical: 9.0,
  high: 7.0,
  medium: 5.0,
  low: 3.0,
  info: 1.0,
}

/**
 * Build a stable SHA-256 fingerprint for a finding.
 * Keyed on id + file + line so duplicate suppressions are deterministic across runs.
 */
function fingerprint(finding: Finding): string {
  const line = finding.line ?? 1
  return createHash('sha256')
    .update(`${finding.id}:${finding.file}:${line}`)
    .digest('hex')
}

/**
 * Build SARIF tool.driver.rules[] by deduplicating findings by `id`.
 * First occurrence of each id wins for rule metadata (title, explanation, fix, cwe).
 */
function buildRules(findings: Finding[]): object[] {
  const seen = new Map<string, Finding>()
  for (const f of findings) {
    if (!seen.has(f.id)) {
      seen.set(f.id, f)
    }
  }

  return Array.from(seen.values()).map((f) => {
    const tags: string[] = [...(f.cwe ?? [])]

    return {
      id: f.id,
      shortDescription: { text: visibleEscapes(f.title) },
      fullDescription: { text: escapeLines(f.explanation) },
      ...(f.fix ? { help: { text: visibleEscapes(f.fix) } } : {}),
      properties: {
        tags,
        'security-severity': SEVERITY_TO_SCORE[f.severity],
      },
    }
  })
}

/**
 * Build SARIF results[] — one entry per finding.
 */
function buildResults(findings: Finding[], states: ReadonlyMap<Finding, BaselineState>): object[] {
  return findings.map((f) => {
    const startLine = f.line ?? 1
    const baselineState = states.get(f)
    return {
      ruleId: f.id,
      level: SEVERITY_TO_LEVEL[f.severity],
      ...(baselineState ? { baselineState } : {}),
      message: { text: escapeLines(f.explanation) },
      locations: [
        {
          physicalLocation: {
            artifactLocation: { uri: cleanPath(f.file) },
            region: { startLine },
          },
        },
      ],
      partialFingerprints: {
        primary: fingerprint(f),
        // The one finding key of the 0.13 contract (rule id + file): same value as `occurrence` in --json.
        occurrence: occurrenceKey(f.id, f.file),
      },
    }
  })
}

/**
 * An earlier finding that is gone (SARIF baselineState "absent"). Rule id and file only: no title, explanation, fix text
 * or rule entry, so a fixed Pro finding leaks nothing. Level "none": never a Code Scanning alert.
 */
function buildAbsent(absent: readonly FixedEntry[]): object[] {
  return absent.map((a) => ({
    ruleId: a.rule,
    level: 'none',
    baselineState: 'absent',
    message: { text: 'Fixed: no longer found since the last scan.' },
    locations: [{ physicalLocation: { artifactLocation: { uri: cleanPath(a.file) } } }],
    partialFingerprints: { occurrence: occurrenceKey(a.rule, a.file) },
  }))
}

export interface SarifRule {
  id: string
  shortDescription: { text: string }
  fullDescription: { text: string }
  help?: { text: string }
  properties: { tags: string[]; 'security-severity': number }
}

export interface SarifResultEntry {
  ruleId: string
  level: SarifLevel
  /** Only when there was an earlier scan to compare with (SARIF 2.1.0, baselineState). */
  baselineState?: 'new' | 'unchanged' | 'absent'
  message: { text: string }
  locations: Array<{
    physicalLocation: {
      artifactLocation: { uri: string }
      region: { startLine: number }
    }
  }>
  partialFingerprints: { primary: string; occurrence: string }
}

export interface SarifLog {
  $schema: string
  version: string
  runs: Array<{
    tool: { driver: { name: string; version: string; informationUri: string; rules: SarifRule[] } }
    results: SarifResultEntry[]
    /** Only when the Pro rules did not run: one warning notification with the sentence. */
    invocations?: Array<{ executionSuccessful: boolean; toolExecutionNotifications: Array<{ level: 'warning' | 'note'; message: { text: string } }> }>
  }>
}

/**
 * Convert a ScanResult to a SARIF 2.1.0 log object.
 * The caller is responsible for JSON serialization and stdout output.
 */
export function toSarif(
  result: ScanResult,
  proRulesNotRun?: string | null,
  agentFacts?: ReadonlyArray<{ kind: string; file: string; key: string; value: string }>,
  verified?: Verified,
): SarifLog {
  const { findings } = result
  const baseline = verified ? baselineOf(findings, verified) : { states: new Map<Finding, BaselineState>(), absent: [] as FixedEntry[] }
  // Agent-setup facts are notes only: never a result, never a level that Code Scanning could turn into an alert.
  const notifications: Array<{ level: 'warning' | 'note'; message: { text: string } }> = [
    ...(proRulesNotRun ? [{ level: 'warning' as const, message: { text: proRulesNotRun } }] : []),
    ...(agentFacts ?? []).map((f) => ({ level: 'note' as const, message: { text: `Agent setup fact ${f.kind}: ${f.file}: ${f.key} = ${f.value}` } })),
  ]

  return {
    $schema: SARIF_SCHEMA,
    version: SARIF_VERSION,
    runs: [
      {
        tool: {
          driver: {
            name: 'shipguard',
            version: CLI_VERSION,
            informationUri: INFORMATION_URI,
            rules: buildRules(findings) as SarifRule[],
          },
        },
        results: [...buildResults(findings, baseline.states), ...buildAbsent(baseline.absent)] as SarifResultEntry[],
        ...(notifications.length > 0 ? { invocations: [{ executionSuccessful: true, toolExecutionNotifications: notifications }] } : {}),
      },
    ],
  }
}
