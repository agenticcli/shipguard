/**
 * Shared inline-suppression helper.
 *
 * Syntax: `// shipguard-ignore: <ruleId> -- <reason>`
 *   - Honored when on the SAME line as the finding, or the line ABOVE it.
 *   - A `<reason>` after `--` is REQUIRED — an undocumented suppression is not
 *     honored (forces the author to record WHY).
 *
 * This logic previously lived only in pro-scanner.ts, so free-tier findings
 * could never be suppressed. It is factored here so BOTH the free CheckModules
 * (applied as a post-pass in scanner.ts) and the pro engine share identical
 * semantics.
 *
 * Semantics (match the pro engine exactly): a suppressed finding is NOT dropped.
 * It is still RECORDED and COUNTED — it is only marked `suppressed:true` and
 * forced `blocking:false` so it cannot fail a gate. This preserves visibility
 * (the finding still appears in --json / reports) while honoring the author's
 * accepted-risk decision.
 */
import type { Finding, FileInfo } from '@agenticcli/shared'
import type { IgnoreEntry } from './ignore.js'

/**
 * Matches `// shipguard-ignore: <ruleId> -- <reason>`.
 * Group 1 = ruleId, Group 2 = reason (required).
 */
export const SUPPRESS_RE = /\/\/\s*shipguard-ignore:\s*([\w.-]+)\s*--\s*(.+)/

/**
 * A `shipguard-ignore` comment never clears a critical finding, and neither does a policy entry marked `by: agent`.
 * A policy entry marked `by: user` does (`shipguard ignore` at a terminal writes it; see commands/ignore.ts), but `by`
 * is a plain field in the policy file, so this does not stop someone who edits that file by hand and writes `by: user`.
 * Without such an entry the finding stays blocking and visible.
 */
export function canBeDismissedByEdit(f: Pick<Finding, 'severity'>): boolean {
  return f.severity !== 'critical'
}

/**
 * True if the given rule id is suppressed at lineIndex (0-based) — checking the
 * same line and the line immediately above.
 */
export function isLineSuppressed(lines: string[], lineIndex: number, ruleId: string): boolean {
  // Same line
  const sameLine = lines[lineIndex]
  if (sameLine !== undefined) {
    const sameMatch = SUPPRESS_RE.exec(sameLine)
    if (sameMatch && sameMatch[1] === ruleId) return true
  }

  // Line above
  if (lineIndex > 0) {
    const aboveLine = lines[lineIndex - 1]
    if (aboveLine !== undefined) {
      const aboveMatch = SUPPRESS_RE.exec(aboveLine)
      if (aboveMatch && aboveMatch[1] === ruleId) return true
    }
  }

  return false
}

/**
 * Post-process a finding list against the scanned files, honoring inline
 * suppression comments. Mutates each suppressed finding in place
 * (suppressed:true, blocking:false) and returns the SAME array — suppressed
 * findings are retained (counted/recorded), never removed.
 *
 * Findings without a `line` (file-level findings) cannot be matched against a
 * specific suppression comment and are left as-is.
 */
export function applySuppressions(findings: Finding[], files: FileInfo[]): Finding[] {
  if (findings.length === 0) return findings

  // Index file content lines by relativePath once — avoids re-splitting per
  // finding (a file with N findings would otherwise split N times).
  const linesByPath = new Map<string, string[]>()
  const linesFor = (relativePath: string): string[] | undefined => {
    if (linesByPath.has(relativePath)) return linesByPath.get(relativePath)
    const file = files.find((f) => f.relativePath === relativePath)
    if (!file) {
      linesByPath.set(relativePath, [])
      return undefined
    }
    const split = file.content.split('\n')
    linesByPath.set(relativePath, split)
    return split
  }

  for (const finding of findings) {
    if (finding.line === undefined) continue
    const lines = linesFor(finding.file)
    if (!lines || lines.length === 0) continue
    // finding.line is 1-based; isLineSuppressed expects a 0-based index.
    if (canBeDismissedByEdit(finding) && isLineSuppressed(lines, finding.line - 1, finding.id)) {
      finding.suppressed = true
      finding.blocking = false
    }
  }

  return findings
}

/**
 * Apply the reasoned `finding` entries of `shipguard.policy.yml` (written by `shipguard ignore`).
 * Same semantics as an inline suppression: the finding is kept in the report, marked
 * `suppressed: true` and `blocking: false`, so it cannot fail a gate and does not count toward the
 * verdict. An entry names a rule id, and optionally one file; with no file it covers that rule
 * everywhere. Entries that carry a `path` are not handled here: they remove the file from the scan.
 * A critical finding is cleared only by an entry marked `by: user`; an entry marked anything else leaves it blocking.
 *
 * Note: `by` is a plain field of the policy file. The code does not check who wrote it.
 *
 * `internalRealPaths`: paths a REAL file is scanned under (`/@pkg/x`, see core/scanner.ts). An entry names the path
 * the user saw (`@pkg/x`), so such a finding is compared with its leading `/` removed; the internal form itself
 * never matches an entry.
 */
export function applyPolicyIgnores(findings: Finding[], entries: readonly IgnoreEntry[], internalRealPaths?: ReadonlySet<string>): Finding[] {
  const byFinding = entries.filter((e) => e.finding !== undefined)
  if (byFinding.length === 0) return findings
  for (const f of findings) {
    const shown = internalRealPaths?.has(f.file) ? f.file.slice(1) : f.file
    const hit = byFinding.find((e) => e.finding === f.id && (e.file === undefined || e.file === shown))
    if (hit && (canBeDismissedByEdit(f) || hit.by === 'user')) {
      f.suppressed = true
      f.suppressionReason = hit.reason
      f.blocking = false
    }
  }
  return findings
}
