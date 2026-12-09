/**
 * agent-inventory/changes.ts: the change line. Compares the agent-setup fact set of this scan with the one of the last
 * local scan and says, in one plain line, what is new, what is gone and which counts moved. Pure: two sets in, a string
 * or null out; no clock, no file, no order taken from the caller.
 */

export interface SetupFact {
  /** Identity of the fact (kind, rule or server, file). Two scans have "the same fact" when the keys are equal. */
  key: string
  /** The words shown to the person and the agent. Already cleaned (see setup.ts). */
  text: string
}

export interface SetupCounts {
  settings: number
  skills: number
  plugins: number
  mcpFiles: number
  instructions: number
}

export interface FactSet {
  counts: SetupCounts
  facts: SetupFact[]
}

/** At most this many facts are named per group; the rest are "+N more" (the full list is in the JSON). */
const NAMED_PER_GROUP = 5

const COUNT_WORDS: ReadonlyArray<[keyof SetupCounts, string, string]> = [
  ['settings', 'settings file', 'settings files'],
  ['skills', 'skill', 'skills'],
  ['plugins', 'plugin', 'plugins'],
  ['mcpFiles', 'MCP file', 'MCP files'],
  ['instructions', 'instruction file', 'instruction files'],
]

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

function named(facts: readonly SetupFact[]): string {
  const sorted = [...facts].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  const shown = sorted.slice(0, NAMED_PER_GROUP).map((f) => f.text)
  const rest = sorted.length - shown.length
  return rest > 0 ? `${shown.join('; ')}; +${rest} more` : shown.join('; ')
}

/** The one change line, or null when the two sets say the same. */
export function changeLine(before: FactSet, after: FactSet): string | null {
  const was = new Set(before.facts.map((f) => f.key))
  const is = new Set(after.facts.map((f) => f.key))
  const added = after.facts.filter((f) => !was.has(f.key))
  const gone = before.facts.filter((f) => !is.has(f.key))
  const moved = COUNT_WORDS.filter(([k]) => before.counts[k] !== after.counts[k]).map(
    ([k, one, many]) => `${plural(after.counts[k], one, many)} (was ${before.counts[k]})`,
  )
  const parts: string[] = []
  if (added.length > 0) parts.push(`new: ${named(added)}.`)
  if (gone.length > 0) parts.push(`gone: ${named(gone)}.`)
  if (moved.length > 0) parts.push(`now ${moved.join('; ')}.`)
  if (parts.length === 0) return null
  // The sentence starts with a capital after the lead-in colon only for the second and later parts.
  const text = parts.map((p, i) => (i === 0 ? p : p[0].toUpperCase() + p.slice(1))).join(' ')
  return `Agent setup changed since the last scan: ${text}`
}
