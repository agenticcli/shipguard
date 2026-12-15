/**
 * render.ts: pure rendering functions for the progress line, the quiet line and the first-run text (the scan screen is in screen/layout.ts).
 *
 * All functions return strings (never print directly), so they are unit-testable without mocking
 * process/console. ANSI colour via chalk only (chalk turns itself off when piped or with NO_COLOR, so
 * the bytes are the same piped or on a terminal, except colour). No new dependencies.
 */

import chalk from 'chalk'
import { existsSync } from 'node:fs'
import { ensureSecureDir, writeSecureFileSync } from '../utils/secure-fs.js'
import { join, basename } from 'node:path'
import { homedir } from 'node:os'
import { goLink } from './links.js'
import { isSafeMode } from './telemetry-config.js'
import { telemetryState } from './telemetry.js'
import type { ScanResult } from '@agenticcli/shared'
import { effectiveRecommendation } from './verdict.js'
export { rulesRanLines } from './rules-ran.js'
export type { RulesRan } from './rules-ran.js'
export { generalRuleCountOrNull } from './general-rule-count.js'

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

export const DOCS_URL = goLink('docs')
export const SITE_URL = goLink('site')
export const PRICING_URL = goLink('pricing')

/**
 * The ONE shared data-flow line. Every setup, status and first-run screen uses it by
 * reference; no screen keeps its own wording.
 */
export const DATA_FLOW_LINE =
  'Code never leaves your machine. Rules download from the rulebook; a signed-out scan may fetch public rule counts for your stack names once a week; usage-ping and request details: shipguard telemetry status.'

// Progress bar chars
const BAR_FULL = '█'
const BAR_EMPTY = '░'

// ---------------------------------------------------------------------------
// Spinner frames (for module-level progress when file count unknown)
// ---------------------------------------------------------------------------

const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']

export function spinnerFrame(tick: number): string {
  return SPINNER_FRAMES[tick % SPINNER_FRAMES.length]
}

// ---------------------------------------------------------------------------
// Progress bar
// ---------------------------------------------------------------------------

/**
 * Render a hand-rolled progress bar line (suitable for \r in-place updates).
 *
 * @param current  - number of files processed so far
 * @param total    - total file count
 * @param width    - bar fill width in chars (default 20)
 * @param currentFile - optional current filename to display
 */
export function renderProgressBar(
  current: number,
  total: number,
  width: number = 20,
  currentFile?: string,
): string {
  const fraction = total > 0 ? Math.min(current / total, 1) : 0
  const filled = Math.round(fraction * width)
  const empty = width - filled
  const bar = chalk.cyan(BAR_FULL.repeat(filled)) + chalk.gray(BAR_EMPTY.repeat(empty))
  const counter = `${current}/${total}`
  // Show basename of current dir + filename to keep lines short
  const fileHint = currentFile
    ? `  ${chalk.dim(basename(currentFile) || truncatePath(currentFile, 30))}`
    : ''
  return `${chalk.cyan('🔍')} scanning [${bar}] ${chalk.bold(counter)}${fileHint}`
}

// ---------------------------------------------------------------------------
// TTY gate
// ---------------------------------------------------------------------------

export interface ProgressGates {
  isTTY: boolean
  quiet: boolean
  machineOutput: boolean
}

/**
 * Returns true only if it is safe to emit live progress/animation to stderr.
 * Conditions: TTY + not quiet + not machine output (--json/--sarif).
 */
export function shouldShowProgress(gates: ProgressGates): boolean {
  return gates.isTTY && !gates.quiet && !gates.machineOutput
}

/**
 * The one quiet line: pure `key=value` pairs after the fixed prefix.
 * Key order is fixed: verdict blocking findings incomplete notScanned fallback proRules agentAction run report.
 */
export function renderQuietLine(input: {
  result: ScanResult
  agentAction?: string
  notScanned?: number
  fallbackCode?: string | null
  /** When the Pro rules did not run, the line says so: `proRules=not_run(<reason>)`. Nothing is added when they ran. */
  proRules?: { ran: boolean; reason: string | null } | null
  reportPath?: string | null
}): string {
  const rec = effectiveRecommendation(input.result)
  const r = input.result
  const incomplete = r.degraded === true
  const parts = [
    `verdict=${rec}`,
    `blocking=${r.riskScore.blockingCount}`,
    `findings=${r.findings.filter((f) => !f.suppressed).length}`,
    `incomplete=${incomplete ? 'yes' : 'no'}`,
  ]
  if (input.notScanned && input.notScanned > 0) parts.push(`notScanned=${input.notScanned}`)
  if (input.fallbackCode) parts.push(`fallback=${input.fallbackCode}`)
  if (input.proRules && !input.proRules.ran) parts.push(`proRules=not_run(${input.proRules.reason ?? 'unknown'})`)
  parts.push(`agentAction=${input.agentAction ?? simpleAgentAction(r)}`)
  if (r.runId) parts.push(`run=${r.runId.replace(/[^A-Za-z0-9]/g, '').slice(0, 8)}`)
  if (input.reportPath && !/\s/.test(input.reportPath)) parts.push(`report=${input.reportPath}`)
  return `shipguard: ${parts.join(' ')}`
}

/** Fallback `agentAction` for the quiet line until the outcome table supplies the real one. */
function simpleAgentAction(r: ScanResult): string {
  if (r.riskScore.blockingCount > 0) return 'fix_and_rerun'
  if (r.degraded === true) return 'ask_human'
  return 'proceed'
}

// ---------------------------------------------------------------------------
// First-run write notice (stderr, once)
// ---------------------------------------------------------------------------

function getShipguardConfigDir(): string {
  return join(homedir(), '.config', 'shipguard')
}

/**
 * The ONE shared write notice, returned once on the first ever run (the caller prints it on STDERR:
 * line 1 of stdout is the verdict).
 *
 * @param configDir  - override the config dir (used in tests)
 * @returns text (non-empty on first call; empty string thereafter)
 */
/** The one shared write notice. */
export const WRITE_NOTICE = 'wrote .shipguard/ (reports, history; ignored by git) and ~/.config/shipguard/ (usage-ping id)'

/** The write notice for a run with usage pings off: disk writes only, nothing about a usage ping. */
export const WRITE_NOTICE_NO_PING = 'wrote .shipguard/ (reports, history; ignored by git) and ~/.config/shipguard/ (first-run marker)'

export function welcomeBanner(configDir?: string, telemetry: { policy?: unknown; projectDir?: string } = {}): string {
  // Safe mode writes nothing under ~/.config: no marker, and no banner either.
  if (isSafeMode()) return ''
  const dir = configDir ?? getShipguardConfigDir()
  const marker = join(dir, '.welcomed')

  if (existsSync(marker)) {
    return ''
  }

  try {
    ensureSecureDir(dir)
    writeSecureFileSync(marker, '1')
  } catch {
    // Non-fatal: if we can't write the marker, just show the text every time
  }

  // Usage pings are off (environment, `telemetry disable`, project policy): the notice still names what was written, but not a usage-ping id.
  // The same decision the ping itself uses, so no id is named when none will be written.
  return telemetryState({ configDir: dir, policy: telemetry.policy, projectDir: telemetry.projectDir }) === 'on' ? WRITE_NOTICE : WRITE_NOTICE_NO_PING
}

// ---------------------------------------------------------------------------
// Utility
// ---------------------------------------------------------------------------

function truncatePath(filePath: string, maxLen: number): string {
  if (filePath.length <= maxLen) return filePath
  const parts = filePath.split('/')
  const tail = parts.slice(-2).join('/')
  return tail.length <= maxLen ? `…/${tail}` : `…${tail.slice(-maxLen)}`
}

// ---------------------------------------------------------------------------
// Display-width helper — counts terminal columns needed to render a string.
//
// Rules:
//   - Strip ANSI escape sequences first (they consume 0 columns)
//   - Variation selectors (U+FE00–U+FE0F) and zero-width chars (ZWJ U+200D,
//     ZWNJ U+200C, BOM U+FEFF) consume 0 columns
//   - CJK Unified Ideographs, fullwidth forms, many common emoji (≥ U+1F000)
//     and double-width symbols consume 2 columns
//   - Everything else consumes 1 column
//
// This is intentionally a compact implementation — no external dependency.
// It handles the emoji that appear in the verdict panel (⛔ ⚠️ ✅ 🔴 etc.)
// accurately enough for box-drawing alignment. It does NOT replicate the
// full Unicode East-Asian Width table — that would require a dependency.
// ---------------------------------------------------------------------------

export function displayWidth(str: string): number {
  // 1. Strip ANSI escape sequences
  const plain = str.replace(/\x1b\[[0-9;]*m/g, '')

  let width = 0
  for (const char of plain) {
    const cp = char.codePointAt(0) ?? 0

    // Zero-width characters: variation selectors, ZWJ, ZWNJ, BOM, combining marks
    if (
      (cp >= 0xFE00 && cp <= 0xFE0F) ||  // Variation selectors
      cp === 0x200C || cp === 0x200D ||   // ZWNJ, ZWJ
      cp === 0xFEFF ||                    // BOM / zero-width no-break space
      (cp >= 0x0300 && cp <= 0x036F) ||  // Combining Diacritical Marks
      (cp >= 0x1AB0 && cp <= 0x1AFF) ||  // Combining Diacritical Marks Extended
      (cp >= 0x1DC0 && cp <= 0x1DFF) ||  // Combining Diacritical Marks Supplement
      (cp >= 0x20D0 && cp <= 0x20FF) ||  // Combining Diacritical Marks for Symbols
      (cp >= 0xFE20 && cp <= 0xFE2F)     // Combining Half Marks
    ) {
      // Zero width — no column consumed
      continue
    }

    // Double-width characters: CJK and fullwidth forms, and emoji/symbol planes
    if (
      (cp >= 0x1100 && cp <= 0x115F) ||   // Hangul Jamo
      (cp >= 0x2E80 && cp <= 0x2EFF) ||   // CJK Radicals Supplement
      (cp >= 0x2F00 && cp <= 0x2FFF) ||   // Kangxi Radicals
      (cp >= 0x3000 && cp <= 0x303F) ||   // CJK Symbols and Punctuation
      (cp >= 0x3040 && cp <= 0x309F) ||   // Hiragana
      (cp >= 0x30A0 && cp <= 0x30FF) ||   // Katakana
      (cp >= 0x3100 && cp <= 0x312F) ||   // Bopomofo
      (cp >= 0x3130 && cp <= 0x318F) ||   // Hangul Compatibility Jamo
      (cp >= 0x3190 && cp <= 0x319F) ||   // Kanbun
      (cp >= 0x31A0 && cp <= 0x31BF) ||   // Bopomofo Extended
      (cp >= 0x31F0 && cp <= 0x31FF) ||   // Katakana Phonetic Extensions
      (cp >= 0x3200 && cp <= 0x32FF) ||   // Enclosed CJK Letters and Months
      (cp >= 0x3300 && cp <= 0x33FF) ||   // CJK Compatibility
      (cp >= 0x3400 && cp <= 0x4DBF) ||   // CJK Unified Ideographs Extension A
      (cp >= 0x4E00 && cp <= 0x9FFF) ||   // CJK Unified Ideographs
      (cp >= 0xA000 && cp <= 0xA48F) ||   // Yi Syllables
      (cp >= 0xA490 && cp <= 0xA4CF) ||   // Yi Radicals
      (cp >= 0xA960 && cp <= 0xA97F) ||   // Hangul Jamo Extended-A
      (cp >= 0xAC00 && cp <= 0xD7AF) ||   // Hangul Syllables
      (cp >= 0xD7B0 && cp <= 0xD7FF) ||   // Hangul Jamo Extended-B
      (cp >= 0xF900 && cp <= 0xFAFF) ||   // CJK Compatibility Ideographs
      (cp >= 0xFE10 && cp <= 0xFE1F) ||   // Vertical Forms
      (cp >= 0xFE30 && cp <= 0xFE4F) ||   // CJK Compatibility Forms
      (cp >= 0xFE50 && cp <= 0xFE6F) ||   // Small Form Variants
      (cp >= 0xFF00 && cp <= 0xFFEF) ||   // Halfwidth and Fullwidth Forms
      (cp >= 0x1B000 && cp <= 0x1B0FF) || // Kana Supplement
      (cp >= 0x1F000 && cp <= 0x1FFFF) || // Mahjong/Domino/Emoji block (includes ⛔ ✅ ⚠ 🔴 etc.)
      (cp >= 0x20000 && cp <= 0x2A6DF) || // CJK Unified Ideographs Extension B
      (cp >= 0x2A700 && cp <= 0x2CEAF) || // CJK Extensions C/D/E
      (cp >= 0x2CEB0 && cp <= 0x2EBEF) || // CJK Extension F
      (cp >= 0x30000 && cp <= 0x3134F) || // CJK Extension G
      // Common BMP symbols rendered as 2-wide in most terminals
      cp === 0x2139 ||  // ℹ️
      cp === 0x231A || cp === 0x231B ||    // ⌚ ⌛
      cp === 0x23E9 || cp === 0x23F3 ||   // ⏩ ⏳
      (cp >= 0x25FD && cp <= 0x25FE) ||   // ◽ ◾
      (cp >= 0x2600 && cp <= 0x27BF) ||   // Misc Symbols & Dingbats (includes ⚠ ⛔ ✅)
      (cp >= 0x2B50 && cp <= 0x2B55) ||   // ⭐ ⭕
      cp === 0x303F                        // 〿 CJK
    ) {
      width += 2
      continue
    }

    width += 1
  }

  return width
}
