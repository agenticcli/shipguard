/**
 * agent-inventory/inventory.ts: the counts (one source for the scan, the command and the agent card, WP-31) and the
 * lines that show them. Pure.
 */
export interface Counts {
  settings: number
  skills: number
  plugins: number
  mcpFiles: number
  mcpServers: number
  /** CLAUDE.md, AGENTS.md, Cursor rules and Claude agent files of the project (classify.ts). Not read at user level: 0 there. */
  instructions: number
}

export interface Skipped {
  /** A symlink was found where a file or folder was expected: not followed, not counted. */
  symlinks: number
  /** A file over the size cap: counted as a file, its content not read. */
  tooLarge: number
  /** Not valid text, not a regular file, or not readable: not counted. */
  unreadable: number
  /** A JSON file that is not valid JSON or has no object where one is needed: counted as a file, servers unknown. */
  unparsed: number
  /** Codex configs read only in part: N tables in all could not be parsed (the rest was read). */
  partlyRead: number
  partlyReadTables: number
  /** Items beyond the per-kind or byte cap: counted, but not handed to the rules. */
  overCap: number
}

export interface NpmrcFacts {
  present: boolean
  registryOverride: boolean
  tokenLine: boolean
  insecure: boolean
}

export interface Inventory {
  project: Counts & { partial: boolean }
  /** `read` = the user-level folders were read after consent; `not-read` = no consent, nothing outside the project was read. */
  userState: 'read' | 'not-read'
  user: (Counts & { npmrc: NpmrcFacts }) | null
  skipped: Skipped
}

export const emptyCounts = (): Counts => ({ settings: 0, skills: 0, plugins: 0, mcpFiles: 0, mcpServers: 0, instructions: 0 })
export const emptySkipped = (): Skipped => ({ symlinks: 0, tooLarge: 0, unreadable: 0, unparsed: 0, partlyRead: 0, partlyReadTables: 0, overCap: 0 })

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

function countsLine(c: Counts, withInstructions = false): string {
  return [
    plural(c.skills, 'skill', 'skills'),
    plural(c.plugins, 'plugin', 'plugins'),
    plural(c.mcpServers, 'MCP server', 'MCP servers') + ` in ${plural(c.mcpFiles, 'MCP file', 'MCP files')}`,
    plural(c.settings, 'settings file', 'settings files'),
    ...(withInstructions ? [plural(c.instructions, 'instruction file', 'instruction files')] : []),
  ].join(', ')
}

/** The plain lines of the human screen. Same numbers as the JSON (`inventory` is the JSON). */
export function inventoryLines(inv: Inventory): string[] {
  const lines = [`Agent setup in this project${inv.project.partial ? ' (changed files only)' : ''}: ${countsLine(inv.project, true)}.`]
  if (inv.userState === 'read' && inv.user) {
    lines.push(`Agent setup on this machine: ${countsLine(inv.user)}.`)
    const n = inv.user.npmrc
    if (n.present) {
      lines.push(`~/.npmrc: ${[n.registryOverride ? 'registry override' : null, n.tokenLine ? 'token line present' : null, n.insecure ? 'strict-ssl off' : null].filter((x) => x !== null).join(', ') || 'nothing risky'}.`)
    }
  } else {
    lines.push('Agent setup on this machine: not read (no consent). Nothing outside this project was read.')
  }
  const s = inv.skipped
  const notes = [
    s.symlinks > 0 ? plural(s.symlinks, 'symlink was not followed', 'symlinks were not followed') : null,
    s.tooLarge > 0 ? plural(s.tooLarge, 'file was too large to read', 'files were too large to read') : null,
    s.unreadable > 0 ? plural(s.unreadable, 'file could not be read', 'files could not be read') : null,
    s.unparsed > 0 ? plural(s.unparsed, 'file did not parse (its servers are not counted)', 'files did not parse (their servers are not counted)') : null,
    s.partlyRead > 0 ? `partly read: ${plural(s.partlyReadTables, 'table', 'tables')} could not be parsed in ${plural(s.partlyRead, 'file', 'files')} (the rest was read)` : null,
    s.overCap > 0 ? plural(s.overCap, 'item is over the size or count cap and was not checked', 'items are over the size or count cap and were not checked') : null,
  ].filter((x): x is string => x !== null)
  if (notes.length > 0) lines.push(`Not fully checked: ${notes.join('; ')}.`)
  return lines
}
