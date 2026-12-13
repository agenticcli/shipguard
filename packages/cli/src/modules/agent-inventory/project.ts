/**
 * agent-inventory/project.ts: the counts for the project itself. Pure over entries; the walker (command only) reads
 * through read.ts, so a symlinked file is refused and counted, never followed.
 */
import fg from 'fast-glob'
import { join } from 'node:path'
import { classifyRepoPaths, countServers } from './classify.js'
import { emptyCounts, emptySkipped, type Counts, type Skipped } from './inventory.js'
import { MAX_ITEM_BYTES, readRegularFile } from './read.js'

export interface RepoEntry {
  rel: string
  /** The file text, or null when it could not be read (then `skip` says why). */
  text: string | null
  skip?: 'symlink' | 'too-large' | 'unreadable'
}

export function countProject(entries: readonly RepoEntry[]): { counts: Counts; skipped: Skipped } {
  const counts = emptyCounts()
  const skipped = emptySkipped()
  const byRel = new Map(entries.map((e) => [e.rel, e]))
  for (const item of classifyRepoPaths(entries.map((e) => e.rel))) {
    const entry = byRel.get(item.rel)!
    if (entry.skip === 'symlink') {
      skipped.symlinks++
      continue
    }
    if (entry.skip === 'unreadable') {
      skipped.unreadable++
      continue
    }
    if (item.kind === 'plugin-hooks') continue // read for the change alert (facts.ts), not a counted item
    if (item.kind === 'skill-md') counts.skills++
    else if (item.kind === 'plugin-json') counts.plugins++
    else if (item.kind === 'mcp-json') counts.mcpFiles++
    else if (item.kind === 'instruction-md') counts.instructions++
    else counts.settings++
    if (entry.skip === 'too-large') {
      skipped.tooLarge++
      continue
    }
    if (entry.text !== null) {
      const c = countServers(item.kind, item.rel, entry.text)
      counts.mcpServers += c.servers
      if (c.unparsed) skipped.unparsed++
    }
  }
  return { counts, skipped }
}

const PROJECT_GLOBS = [
  '**/.claude-plugin/plugin.json', '**/.cursor-plugin/plugin.json', '**/SKILL.md', '**/.mcp.json', '**/hooks/hooks.json',
  '.claude/settings.json', '.claude/settings.local.json', '.codex/config.toml', '.cursor/hooks.json', '.cursor/cli.json',
  '.cursor/mcp.json', '.vscode/mcp.json',
  '**/CLAUDE.md', '**/CLAUDE.local.md', '**/AGENTS.md', '.cursorrules', '.cursor/rules/*.md', '.cursor/rules/*.mdc', '.claude/agents/*.md',
]
const MAX_PROJECT_CANDIDATES = 5000

/** Candidate files of a project folder (for the command; a scan uses the files it already read). Throws on a folder error. */
export async function walkProject(root: string): Promise<RepoEntry[]> {
  const found = await fg(PROJECT_GLOBS, {
    cwd: root, dot: true, onlyFiles: true, followSymbolicLinks: false, deep: 12,
    ignore: ['**/node_modules/**', '**/.git/**', '**/dist/**'],
  })
  const rels = found.sort().slice(0, MAX_PROJECT_CANDIDATES)
  const entries: RepoEntry[] = []
  for (const rel of rels) {
    const read = readRegularFile(join(root, rel), MAX_ITEM_BYTES)
    if (read.state === 'ok') entries.push({ rel, text: read.text })
    else if (read.state === 'symlink') entries.push({ rel, text: null, skip: 'symlink' })
    else if (read.state === 'too-large') entries.push({ rel, text: null, skip: 'too-large' })
    else if (read.state !== 'missing') entries.push({ rel, text: null, skip: 'unreadable' })
  }
  return entries
}
