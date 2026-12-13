/**
 * report/text.ts: every name taken from this machine or from the server passes through here before it enters the report.
 */
import { safeServerText, visibleEscapes } from '../../core/safe-text.js'

/** Longest name or file name kept in a report line. */
export const NAME_MAX = 60

/** A name from this machine: hidden characters shown as visible escapes, cut to a bounded length. Never empty. */
export function safeName(value: string, max = NAME_MAX): string {
  const shown = visibleEscapes(value).replace(/\s+/g, ' ').trim()
  const chars = Array.from(shown)
  if (chars.length === 0) return '(empty)'
  return chars.length <= max ? shown : chars.slice(0, max - 3).join('') + '...'
}

/** Text the server sent (a fix, an advisory): the shared server-text cleaner, or null when nothing printable is left. */
export function safeServed(value: unknown, max = 300): string | null {
  return safeServerText(value, max, { keepFileNames: true })
}

/** "a, b and 2 more" for up to `show` names. */
export function nameList(names: string[], show = 3): string {
  const cleaned = names.map((n) => safeName(n))
  if (cleaned.length <= show) return cleaned.join(', ')
  return `${cleaned.slice(0, show).join(', ')} and ${cleaned.length - show} more`
}
