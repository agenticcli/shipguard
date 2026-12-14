/**
 * report/confidence.ts: how sure we are one finding is real, as a whole percent.
 *
 *   direct  one named value was read and compared to a closed list of exact forms: 100.
 *   pattern a rule reading free text or a guess from a class: it starts at a named percent. A measured percent, when one
 *           is given, replaces the starting percent.
 *
 * A result below the threshold is counted as uncovered and is not listed. Pure.
 */
import { DIRECT_CONFIDENCE, PATTERN_START_CONFIDENCE, THRESHOLD } from './constants.js'
import type { ConfidenceBasis, UncoveredReason } from './types.js'

export type Basis = 'direct' | 'pattern'

export interface Measure { confidence?: number; sample?: number }

export interface ConfidenceResult {
  /** Whole percent. */
  confidence: number
  /** Where the number came from: the starting value, or an eval measure. */
  confidenceBasis: ConfidenceBasis
  /** How many cases the measure came from, when it is known. */
  sample?: number
  shown: boolean
  reason?: UncoveredReason
}

const isPercent = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 100

export function confidenceOf(basis: Basis, measure: Measure | undefined, opts: { threshold?: number; start?: number } = {}): ConfidenceResult {
  const threshold = opts.threshold ?? THRESHOLD
  if (basis === 'direct') return { confidence: DIRECT_CONFIDENCE, confidenceBasis: 'starting', shown: DIRECT_CONFIDENCE >= threshold }
  // Only a direct read may say 100. A pattern that claims 100 is not a measure, so the starting value stays.
  const c = measure?.confidence
  const measured = isPercent(c) && c < DIRECT_CONFIDENCE
  const whole = Math.floor(measured ? c : (opts.start ?? PATTERN_START_CONFIDENCE))
  const n = measure?.sample
  return {
    confidence: whole,
    confidenceBasis: measured ? 'measured' : 'starting',
    ...(measured && typeof n === 'number' && Number.isFinite(n) && n >= 0 ? { sample: n } : {}),
    shown: whole >= threshold,
    ...(whole >= threshold ? {} : { reason: 'below-threshold' as const }),
  }
}
