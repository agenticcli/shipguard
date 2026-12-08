// Precision filters applied to the fully assembled findings (all rule sources: hand-written checks,
// the bundled corpus, Pro rules), so Free and Pro behave the same. Each one only ever REMOVES a finding
// that is provably not actionable; anything it cannot classify keeps the finding.
//
// Why: a hand-read study of the 0.13.2 free scanner (2 Dec 2026, study numbers only, not re-measured)
// found most false alarms in test/example/docs files and in two rules whose pattern is wider than the
// defect. See core/path-role.ts for the path roles.
//
// Regex and string matching only. No code-structure parsing.

import type { FileInfo, Finding } from '@agenticcli/shared'
import { classifyPathRole } from './path-role.js'
import { isCorpusKeyFinding } from './tidy-findings.js'

export interface SkippedByPathRole { test: number; example: number; docs: number }

// Rules that judge CODE SHAPE or a path word, so a hit in test, example or docs text is not actionable. Every
// corpus category is here except secrets. Migrations are not a path role (core/path-role.ts), so a database
// finding in a migration folder is still reported.
// Secrets are NOT here: a provider-prefixed key is judged by its value, and the name-based secret
// patterns skip these paths inside the secrets check itself (where the raw value is still in hand).
// A corpus KEY rule hit (or a built-in key finding promoted under a corpus id) in these paths is not dropped: it stays
// in the report and keeps the verdict the key judge gave it (judgeCorpusKeyFindings): the folder never changes a key verdict.
const ROLE_SKIPPED_CATEGORIES = new Set(['payments', 'auth', 'injection', 'config', 'database', 'deployment', 'supply-chain', 'crypto'])
// A secret KEY NAME in a client file is judged by content wherever it sits, so a leak is never hidden by a folder name.
const ROLE_NEVER_SKIPPED_IDS = new Set(['exposed_env'])

/**
 * Remove findings of path-shaped rules (every corpus category except secrets) that sit in a test, example
 * or docs file. Counted per role (`coverage.skippedByPathRole`) so the skip is auditable, never silent.
 * A corpus key finding there is kept exactly as the key judge left it (a look-alike non-blocking, a real-format key a stop).
 * `includeTests = true` (`--include-tests`) turns it off. Mutates `findings` in place.
 */
export function dropPathRoleFindings(findings: Finding[], includeTests: boolean): SkippedByPathRole {
  const skipped: SkippedByPathRole = { test: 0, example: 0, docs: 0 }
  if (includeTests) return skipped
  for (let i = findings.length - 1; i >= 0; i--) {
    const f = findings[i]
    if (!f.file || ROLE_NEVER_SKIPPED_IDS.has(f.id)) continue
    const keyRule = isCorpusKeyFinding(f)
    if (!keyRule && !ROLE_SKIPPED_CATEGORIES.has(f.category)) continue
    const role = classifyPathRole(f.file)
    if (role === null) continue
    // A corpus key hit is never changed here: judgeCorpusKeyFindings (runs before this) already made a look-alike
    // non-blocking in every folder, and a real-format key or a value it cannot judge keeps its stop in tests,
    // examples, docs and demo folders too (owner rule d3: the folder never hides a key).
    if (keyRule) continue
    findings.splice(i, 1)
    skipped[role]++
  }
  return skipped
}

// ---------------------------------------------------------------------------
// generic.injection.sql-string-built: a statement whose only joined-in parts are placeholder counters,
// a number or a bound column list is not injectable. Narrow on purpose: EVERY joined-in part must be
// provably safe; a part we cannot classify (a variable, orderBy, where, a table name) keeps the finding.
// ---------------------------------------------------------------------------

const SQL_STRING_BUILT_ID = 'generic.injection.sql-string-built'
// The regexes below classify short, already-extracted fragments of the scanned code (not paths).
/* eslint-disable no-restricted-syntax */
const SAFE_NUMBER_RE = /^\d+$/
const SAFE_PLACEHOLDERS_NAME_RE = /^(?:placeholders?|\w*Placeholders?)$/
const SAFE_COUNTER_RE = /^\(?\s*[a-z_]\w{0,15}\s*(?:\+\s*1)?\s*\)?$/i
const SAFE_COUNTER_PLUS_ONE_RE = /^\(\s*[a-z_]\w{0,15}\s*\+\s*1\s*\)$|^[a-z_]\w{0,15}\s*\+\s*1$/i
const SAFE_QMARK_LIST_RE = /^[\w.]+\.map\(\s*\(\s*_?\w*\s*\)\s*=>\s*(?:'\?'|"\?"|`\?`)\s*\)\.join\(\s*(?:', '|", "|','|",")\s*\)$/
const SAFE_COLUMN_LIST_RE = /^(?:cols|columns|fields|keys|names)\.join\(\s*(?:', '|", "|','|",")\s*\)$/
const BOUND_VALUES_RE = /,\s*(?:\[[^\]]*\]|values|params|args)\s*\)/
/* eslint-enable no-restricted-syntax */

/** `${...}` bodies of a template literal text (quotes inside the expression are respected). */
function templateExpressions(text: string): Array<{ expr: string; before: string }> {
  const out: Array<{ expr: string; before: string }> = []
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '$' || text[i + 1] !== '{') continue
    let depth = 1
    let j = i + 2
    let quote = ''
    for (; j < text.length && depth > 0; j++) {
      const c = text[j]
      if (quote) {
        if (c === '\\') j++
        else if (c === quote) quote = ''
      } else if (c === '"' || c === "'" || c === '`') quote = c
      else if (c === '{') depth++
      else if (c === '}') depth--
    }
    if (depth !== 0) return [{ expr: '?unclosed', before: '' }]
    out.push({ expr: text.slice(i + 2, j - 1).trim(), before: i > 0 ? text[i - 1] : '' })
    i = j - 1
  }
  return out
}

/** The pieces joined onto string literals with `+` (between two literals, or after the last one). */
function concatOperands(text: string): string[] {
  const operands: string[] = []
  let quote = ''
  let seg = ''
  let sawString = false
  const flush = (trailing: boolean): void => {
    if (sawString) {
      // Split on `+` outside parentheses; the trailing piece ends at the first `;` `,` or unmatched `)`.
      let depth = 0
      let cur = ''
      const pieces: string[] = []
      for (const c of seg) {
        if (c === '(') depth++
        else if (c === ')') {
          if (depth === 0 && trailing) break
          depth--
        } else if (trailing && depth === 0 && (c === ';' || c === ',')) break
        if (c === '+' && depth === 0) { pieces.push(cur); cur = '' } else cur += c
      }
      pieces.push(cur)
      for (const part of pieces) {
        const t = part.trim()
        if (t) operands.push(t)
      }
    }
    seg = ''
  }
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quote) {
      if (c === '\\') i++
      else if (c === quote) { quote = ''; seg = ''; sawString = true }
      continue
    }
    if (c === '"' || c === "'" || c === '`') {
      if (sawString) flush(false)
      quote = c
      continue
    }
    seg += c
  }
  flush(true)
  return operands
}

function isSafeTemplateExpr(expr: string, before: string, window: string): boolean {
  if (SAFE_NUMBER_RE.test(expr) || SAFE_PLACEHOLDERS_NAME_RE.test(expr) || SAFE_QMARK_LIST_RE.test(expr)) return true
  if (before === '$' && SAFE_COUNTER_RE.test(expr)) return true // `$${i}` / `$${i + 1}`: the placeholder number
  return SAFE_COLUMN_LIST_RE.test(expr) && BOUND_VALUES_RE.test(window)
}

function isSafeConcatOperand(op: string): boolean {
  return SAFE_NUMBER_RE.test(op) || SAFE_PLACEHOLDERS_NAME_RE.test(op) || SAFE_COUNTER_PLUS_ONE_RE.test(op)
}

/** The statement text from `startLine` (1-based): up to 15 lines, stopping once the template/call closes. */
function statementText(content: string, startLine: number): string {
  const lines = content.split('\n')
  const out: string[] = []
  let ticks = 0
  for (let i = startLine - 1; i < lines.length && out.length < 15; i++) {
    out.push(lines[i])
    ticks += lines[i].split('`').length - 1
    if (ticks % 2 === 0 && /[;)]\s*$/.test(lines[i])) break // eslint-disable-line no-restricted-syntax
  }
  return out.join('\n')
}

/**
 * Drop `generic.injection.sql-string-built` findings where every joined-in part is a placeholder counter,
 * a number, a `?` list, or a column list sent with a bound values array. Anything else keeps the finding.
 * Returns how many were dropped. Mutates `findings` in place.
 */
export function dropSqlSafeInterpolation(findings: Finding[], files: FileInfo[]): number {
  const byPath = new Map<string, FileInfo>()
  for (const f of files) if (!byPath.has(f.relativePath)) byPath.set(f.relativePath, f)
  let dropped = 0
  for (let i = findings.length - 1; i >= 0; i--) {
    const f = findings[i]
    if (f.id !== SQL_STRING_BUILT_ID || !f.line) continue
    const file = byPath.get(f.file)
    if (!file) continue
    const text = statementText(file.content, f.line)
    const templ = templateExpressions(text)
    const concat = concatOperands(text)
    if (templ.length + concat.length === 0) continue // nothing we could classify: keep
    const safe = templ.every((t) => isSafeTemplateExpr(t.expr, t.before, text)) && concat.every(isSafeConcatOperand)
    if (!safe) continue
    findings.splice(i, 1)
    dropped++
  }
  return dropped
}
