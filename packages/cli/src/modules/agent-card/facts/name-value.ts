/**
 * A name taken from a user's file (a setting key, a variable name, a config key) is passed on only when it has the shape
 * of a name: starts with a letter or underscore, short, at most three digits. A pasted token or key in the name spot
 * has a different shape and is never echoed; the caller then gives no "none" answer either.
 */
import { plainValue } from '../row-facts.js'

const NAME = /^[A-Za-z_][A-Za-z0-9_.-]{0,47}$/

export function nameValue(s: string): string | null {
  if (!NAME.test(s)) return null
  if ((s.match(/[0-9]/g) ?? []).length > 3) return null
  return plainValue(s)
}
