/**
 * report/levels.ts: the measured confidence of each Free check, from the levels data file that ships in the package.
 *
 * The file (packages/cli/data/levels.json) maps a check id to `{ "correct", "n", "percent", "level", "counted" }` (examples that were
 * right out of examples checked, with the worked-out fields beside them) or `{ "percent": n }` (0 to 99). A check with no entry is
 * not yet measured. The file is imported statically, so it is
 * compiled into the build: it is part of the package, never read from the person's machine, and a missing file fails the build.
 */
import levelsJson from '../../../data/levels.json' with { type: 'json' }
import { logger } from '../../utils/logger.js'
import { isPercent, wilsonPercent, type LevelSource } from './confidence.js'

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isCount = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0

/** The well formed entries of a levels file. Each entry that is not, and a file that is not an object, is named in one warning and left out (that check stays not yet measured). */
export function parseLevels(raw: unknown, warn: (message: string) => void): Record<string, LevelSource> {
  if (!isObj(raw)) {
    warn('levels file is not an object: every check is treated as not yet measured')
    return {}
  }
  const out: Record<string, LevelSource> = {}
  const name = (id: string): string => JSON.stringify(id).slice(0, 80)
  for (const [id, v] of Object.entries(raw)) {
    // An entry is {correct, n} (the percent, level and counted fields that may sit beside them are worked out again from the counts),
    // or {percent} alone.
    if (isObj(v) && isCount(v['correct']) && isCount(v['n']) && v['n'] > 0 && v['correct'] <= v['n']) {
      out[id] = { correct: v['correct'], n: v['n'] }
      const worked = wilsonPercent(v['correct'], v['n'])
      if (v['percent'] !== undefined && v['percent'] !== worked) warn(`levels file: the percent for ${name(id)} does not match its counts; the counts are used`)
    } else if (isObj(v) && isPercent(v['percent'])) out[id] = { percent: v['percent'] }
    else warn(`levels file: the entry for ${name(id)} is not a measure and is treated as not yet measured`)
  }
  return out
}

/** The levels this build ships with. */
export const SHIPPED_LEVELS: Readonly<Record<string, LevelSource>> = parseLevels(levelsJson, (m) => logger.warn(m))
