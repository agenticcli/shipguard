/**
 * session-history/names.ts: the ONE step every name read from a session file passes before it is kept.
 * A name is a tool name, a tool-server name, a hook event or script name, or a sub-agent type. Nothing else from a
 * session file is ever kept. A name becomes one of three fixed words when it cannot be shown safely.
 */
import { scrubSecretShapes } from '../../core/redact.js'
import { safeServerText } from '../../core/safe-text.js'

/** Longest name kept, in characters. */
export const NAME_CAP = 64

/** The fixed words that stand in for a name that cannot be shown. */
export const NO_NAME = 'unnamed'
export const ODD_NAME = 'odd-name'
export const SECRET_NAME = 'redacted-name'

// A tool, server, hook or sub-agent name is made of these characters only; anything else (a space, a slash, a quote) is text or a path.
const NAME_SHAPE = /^[A-Za-z0-9_.:@+-]{1,64}$/
// A long run of letters and digits holding both is the shape of a key or a token, not of a name.
const RUN_RE = /[A-Za-z0-9]{20,}/g
// Too long to be a name at all: never even cleaned (bounds the work on hostile input).
const HARD_MAX = 512

/** True when the text has the shape of a secret: a known token family (the repo's own detector) or a long mixed letter and digit run. */
export function looksLikeSecret(text: string): boolean {
  if (scrubSecretShapes(text) !== text) return true
  for (const m of text.matchAll(RUN_RE)) {
    if (/[0-9]/.test(m[0]) && /[A-Za-z]/.test(m[0])) return true
  }
  return false
}

/** One name, safe to keep and to print: cleaned, shape-checked, secret-checked and capped. Never throws. */
export function cleanName(raw: unknown): string {
  if (typeof raw !== 'string' || raw === '') return NO_NAME
  if (raw.length > HARD_MAX) return ODD_NAME
  if (looksLikeSecret(raw)) return SECRET_NAME
  // keepFileNames: a hook script name such as `guard.sh` is not a link (links with a scheme, mail addresses and www names are still removed).
  const text = safeServerText(raw, NAME_CAP, { keepFileNames: true })
  if (text === null) return NO_NAME
  if (!NAME_SHAPE.test(text)) return ODD_NAME
  return text
}

/** A name as it is, or null when it cannot be shown safely (a fixed stand-in word is never returned). Used where an odd name is dropped, not counted. */
export function plainName(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > NAME_CAP) return null
  const n = cleanName(raw)
  return n === NO_NAME || n === ODD_NAME || n === SECRET_NAME ? null : n
}

/** The first word of each segment of a shell command (split at && || ; | and a new line), as a plain name. Words only, never an argument. */
export function commandWords(cmd: string): string[] {
  const out: string[] = []
  for (const seg of cmd.slice(0, 20_000).split(/&&|\|\||;|\||\n/)) {
    const t = seg.trim().split(/\s+/).find((x) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(x))
    if (t === undefined || t === '') continue
    const w = plainName(t.replace(/^["'(]+/, '').replace(/^.*\//, ''))
    if (w !== null) out.push(w)
  }
  return out
}

/** The same, remembered for the length of one read (the same few names repeat on millions of lines). */
export function nameCache(limit = 20000): (raw: unknown) => string {
  const seen = new Map<string, string>()
  return (raw: unknown): string => {
    if (typeof raw !== 'string') return NO_NAME
    const hit = seen.get(raw)
    if (hit !== undefined) return hit
    const name = cleanName(raw)
    if (seen.size < limit) seen.set(raw, name)
    return name
  }
}

/** A calendar date taken from an ISO time (UTC). */
export const dateOf = (iso: string): string => iso.slice(0, 10)
