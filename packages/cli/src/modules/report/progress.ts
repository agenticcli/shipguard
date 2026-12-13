/**
 * progress.ts: the one-line scan progress for a real terminal.
 *
 * - One line on stderr that rewrites itself: what is being read, a bar, and what has been found so far.
 * - Driven by phase calls from the command's gather steps. No timers and no sleeps: a redraw happens only when a phase
 *   call arrives, and nothing is drawn until the run has taken longer than one frame (a fast run shows nothing).
 * - Erased before anything else is printed (the consent question, the report). Never written under --json, when stdout or
 *   stderr is not a terminal, when an agent or a CI runner runs the command, on a dumb terminal, or without colour.
 */
import { cut, textWidth } from './squares.js'
import { safeName } from './text.js'

export type ScanPhase = 'key-files' | 'settings' | 'servers' | 'doors' | 'setup' | 'rows' | 'report'

const STEPS: ReadonlyArray<readonly [ScanPhase, string]> = [
  ['key-files', 'key files'],
  ['settings', 'agent settings'],
  ['servers', 'tool servers and hooks'],
  ['doors', 'doors between agents'],
  ['setup', 'the setup check'],
  ['rows', 'the rulebook rows'],
  ['report', 'the report'],
]

export interface ProgressFound { keyFiles?: number; servers?: number; hooks?: number; plugins?: number }

export interface ProgressGates {
  json: boolean
  stdoutTTY: boolean
  stderrTTY: boolean
  /** An agent runs the command (see detectAgent). */
  agent: boolean
  ci: boolean
  term: string | undefined
  color: boolean
}

/** true only for a person at a real, colour-capable terminal. Every other case shows no progress. */
export function progressAllowed(g: ProgressGates): boolean {
  if (g.json || !g.stdoutTTY || !g.stderrTTY || g.agent || g.ci || !g.color) return false
  return g.term !== undefined && g.term !== '' && g.term.toLowerCase() !== 'dumb'
}

export interface ProgressDeps {
  enabled: boolean
  write: (text: string) => void
  now: () => number
  columns: number
  unicode: boolean
  /** Nothing is drawn before the run has taken this long (milliseconds). */
  delayMs?: number
  /** Two redraws are never closer than this (milliseconds). */
  gapMs?: number
}

export interface Progress {
  phase: (p: ScanPhase, found?: ProgressFound) => void
  /** Erases the line (before a question). The next phase call may draw it again. */
  pause: () => void
  /** Erases the line for good. */
  finish: () => void
}

const NOOP: Progress = { phase: () => undefined, pause: () => undefined, finish: () => undefined }

const ERASE = '\r\u001b[K'

export function createProgress(d: ProgressDeps): Progress {
  if (!d.enabled) return NOOP
  const delay = d.delayMs ?? 150
  const gap = d.gapMs ?? 80
  const start = d.now()
  let drawn = false
  let done = false
  let lastDraw = -Infinity
  const found: ProgressFound = {}

  const line = (index: number): string => {
    const step = STEPS[index]!
    const total = STEPS.length
    const filled = Math.round((index / total) * 10)
    const bar = d.unicode ? `${'█'.repeat(filled)}${'░'.repeat(10 - filled)}` : `${'#'.repeat(filled)}${'-'.repeat(10 - filled)}`
    const parts = [
      found.keyFiles !== undefined ? `${found.keyFiles} key ${found.keyFiles === 1 ? 'file' : 'files'}` : null,
      found.servers !== undefined ? `${found.servers} tool ${found.servers === 1 ? 'server' : 'servers'}` : null,
      found.hooks !== undefined ? `${found.hooks} ${found.hooks === 1 ? 'hook' : 'hooks'}` : null,
      found.plugins !== undefined ? `${found.plugins} ${found.plugins === 1 ? 'plugin' : 'plugins'}` : null,
    ].filter((p): p is string => p !== null)
    const text = ` Reading ${step[1]}  [${bar}] ${index + 1}/${total}${parts.length > 0 ? `  ${parts.join(' · ')}` : ''}`
    return cut(safeName(text, 200), Math.max(10, d.columns - 1))
  }

  const erase = (): void => {
    if (!drawn) return
    drawn = false
    try {
      d.write(ERASE)
    } catch {
      // A closed stderr must never stop the scan.
    }
  }

  return {
    phase: (p, f) => {
      if (done) return
      if (f !== undefined) Object.assign(found, f)
      const t = d.now()
      if (t - start < delay || t - lastDraw < gap) return
      const index = STEPS.findIndex((s) => s[0] === p)
      if (index < 0) return
      lastDraw = t
      try {
        d.write(`${ERASE}${line(index)}`)
        drawn = true
      } catch {
        // A closed stderr must never stop the scan.
        done = true
      }
    },
    pause: erase,
    finish: () => {
      erase()
      done = true
    },
  }
}

export { textWidth as progressTextWidth }
