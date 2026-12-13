/**
 * change-guard/printable.ts: the one safe form of a name or rule text taken from agent settings, for every line, key and
 * value the change report hands out. Pure.
 *
 * A setting can hold anything: a terminal escape that repaints the approve question, a bidi override, a typed token in a
 * rule. Secret shapes are masked first, then every hidden or control character shows as a visible escape (`\x1b`), and the
 * result is cut to a bounded length. Nothing is dropped silently: the reader can still see what was there.
 */
import { scrubSecretShapes } from '../../core/redact.js'
import { visibleEscapes } from '../../core/safe-text.js'

/** Input is cut before any regex runs, so a huge hostile value cannot cost time. */
const MAX_INPUT = 4096

export function printable(text: string, max = 200): string {
  const bounded = text.length > MAX_INPUT ? text.slice(0, MAX_INPUT) : text
  const safe = visibleEscapes(scrubSecretShapes(bounded))
  const chars = Array.from(safe)
  return chars.length <= max ? safe : `${chars.slice(0, max - 3).join('')}...`
}
