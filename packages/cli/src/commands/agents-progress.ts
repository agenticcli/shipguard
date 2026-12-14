/**
 * agents-progress.ts: the one-line "what it is doing now" text while `shipguard agents` works.
 *
 * Shown only on a terminal (stdout and stderr both), never with `--json`, never when the output is piped or the terminal is
 * "dumb". It writes to stderr, one line that is rewritten in place and erased before the report prints, so the report itself
 * (stdout) never holds a trace of it. It carries fixed words only: no path, no name, nothing read from the machine.
 */

export interface ProgressSink {
  write: (text: string) => void
  isTTY: boolean
  columns: number
}

export interface Progress {
  /** Replace the line with this text (cut to the terminal width). */
  step: (text: string) => void
  /** Erase the line. Safe to call more than once. */
  done: () => void
}

const OFF: Progress = { step: () => {}, done: () => {} }

export function realProgressSink(): ProgressSink {
  return { write: (t) => { process.stderr.write(t) }, isTTY: process.stderr.isTTY === true, columns: process.stderr.columns ?? 0 }
}

/** `enabled` = a person is looking at a terminal and no machine output was asked for. */
export function startProgress(sink: ProgressSink, enabled: boolean, env: NodeJS.ProcessEnv = process.env): Progress {
  if (!enabled || !sink.isTTY || sink.columns < 20 || env['TERM'] === 'dumb') return OFF
  let shown = false
  return {
    step: (text) => {
      const line = Array.from(text).slice(0, sink.columns - 1).join('')
      sink.write(`\r\x1b[2K${line}`)
      shown = true
    },
    done: () => {
      if (!shown) return
      sink.write('\r\x1b[2K')
      shown = false
    },
  }
}
