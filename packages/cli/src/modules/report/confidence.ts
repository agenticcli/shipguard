/**
 * report/confidence.ts: how sure we are one finding is real, as a whole percent.
 *
 *   direct  one named value was read and compared to a closed list of exact forms: 100.
 *   pattern a rule reading free text or a guess from a class: the measured percent and the number of cases it was
 *           measured on. No measurement, or fewer cases than the minimum, means no confidence at all.
 *
 * A finding below the threshold is not listed: it is counted as uncovered. Pure.
 */
import { DIRECT_CONFIDENCE, MIN_SAMPLE, THRESHOLD } from './constants.js'
import type { UncoveredReason } from './types.js'

export type Basis = 'direct' | 'pattern'

export interface Measure { confidence?: number; sample?: number }

export interface ConfidenceResult {
  /** Whole percent, or null when nothing was measured. */
  confidence: number | null
  shown: boolean
  reason?: UncoveredReason
}

const isPercent = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 100

export function confidenceOf(basis: Basis, measure: Measure | undefined, opts: { threshold?: number; minSample?: number } = {}): ConfidenceResult {
  const threshold = opts.threshold ?? THRESHOLD
  const minSample = opts.minSample ?? MIN_SAMPLE
  if (basis === 'direct') return { confidence: DIRECT_CONFIDENCE, shown: DIRECT_CONFIDENCE >= threshold }
  const c = measure?.confidence
  const n = measure?.sample
  // Only a direct read may say 100. A pattern that claims 100 is a number that was not measured, so it is read as not measured.
  if (!isPercent(c) || c >= DIRECT_CONFIDENCE || typeof n !== 'number' || !Number.isFinite(n) || n < minSample) {
    return { confidence: null, shown: false, reason: 'not-measured' }
  }
  const whole = Math.floor(c)
  return whole >= threshold ? { confidence: whole, shown: true } : { confidence: whole, shown: false, reason: 'below-threshold' }
}
