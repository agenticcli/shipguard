/**
 * report/confidence.ts: how sure we are of a check, as a word and a whole percent. Pure.
 *
 * A percent is the one-sided 95% Wilson lower bound (z = 1.645) of correct over verified examples, rounded to a whole number
 * and never 100. The word follows the percent: high from 75, medium from 50, low under 50. A check nobody has measured is
 * "medium (not yet measured)": the word, no number.
 *
 * Where a measure comes from: Free checks read the levels file shipped in the package (report/levels.ts); a served row carries an
 * optional `confidence` field (0 to 99). Nothing in this file reads either.
 */
import { HIGH_FROM, MAX_PERCENT, MEDIUM_FROM, WILSON_Z } from './constants.js'

export type Level = 'high' | 'medium' | 'low'

/** A measure: examples that were right out of examples checked, or a percent that was already worked out. */
export type LevelSource = { correct: number; n: number } | { percent: number }

export interface Confidence {
  level: Level
  /** Whole percent, 0 to 99. Absent when nothing was measured. */
  percent?: number
  /** How many examples the percent came from, when it came from a count. */
  sample?: number
}

/** The words printed beside a level that has no number. */
export const NOT_MEASURED = 'not yet measured'

const isCount = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0
export const isPercent = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= MAX_PERCENT

/** The one-sided 95% Wilson lower bound as a whole percent (0 to 99), or null when there are no examples or the counts are impossible. */
export function wilsonPercent(correct: number, n: number): number | null {
  if (!isCount(correct) || !isCount(n) || n === 0 || correct > n) return null
  const z2 = WILSON_Z * WILSON_Z
  const p = correct / n
  const lower = (p + z2 / (2 * n) - WILSON_Z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / (1 + z2 / n)
  return Math.min(MAX_PERCENT, Math.max(0, Math.round(lower * 100)))
}

export const levelOf = (percent: number): Level => (percent >= HIGH_FROM ? 'high' : percent >= MEDIUM_FROM ? 'medium' : 'low')

/** The confidence a source gives. No source, or one that is not a measure, is medium with no number. */
export function confidenceOf(source: LevelSource | undefined): Confidence {
  if (source !== undefined) {
    if ('correct' in source) {
      const percent = wilsonPercent(source.correct, source.n)
      if (percent !== null) return { level: levelOf(percent), percent, sample: source.n }
    } else if (isPercent(source.percent)) return { level: levelOf(source.percent), percent: source.percent }
  }
  return { level: 'medium' }
}

/** "high 79%", or "medium (not yet measured)" when there is no number. */
export const confidenceText = (level: Level, percent?: number): string => (percent !== undefined ? `${level} ${percent}%` : `${level} (${NOT_MEASURED})`)

const RANK: Record<Level, number> = { high: 2, medium: 1, low: 0 }

/** Orders confidences best first: the level, then a measured percent over none. */
export const byConfidence = (a: Confidence, b: Confidence): number => RANK[b.level] - RANK[a.level] || (b.percent ?? -1) - (a.percent ?? -1)

/** Basis of a check as the code knows it (carried by each check; confidence no longer depends on it). */
export type Basis = 'direct' | 'pattern'
