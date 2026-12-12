import { detectAgent } from './telemetry.js'
import { isSafeMode } from './telemetry-config.js'

/** Who runs this process: a coding agent and safe mode are never asked a consent question (only a person at their own terminal answers). */
export function askBlockers(): { agent: boolean; safeMode: boolean } {
  return { agent: detectAgent() !== 'none', safeMode: isSafeMode() }
}
