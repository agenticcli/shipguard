/**
 * agent-inventory/read-project.ts: what the project's agent files say, from the files a scan already read: the counts, the
 * MCP servers and the exact facts (facts.ts). One source for the inventory module (Pro) and the free agent-checks module.
 * Pure: no fs, no process, no network.
 */
import type { CollectContext } from '../types.js'
import { classifyRepoPaths, listServers } from './classify.js'
import { extractFacts, unreadParts, type Fact } from './facts.js'
import { emptySkipped, type Inventory } from './inventory.js'
import { countProject, type RepoEntry } from './project.js'
import type { ProjectServer } from './setup.js'

export interface ProjectRead {
  inventory: Inventory
  servers: ProjectServer[]
  facts: Fact[]
}

export function readProject(ctx: CollectContext): ProjectRead {
  const items = classifyRepoPaths(ctx.files.map((f) => f.relativePath))
  const wanted = new Set(items.map((i) => i.rel))
  const entries: RepoEntry[] = ctx.files.filter((f) => wanted.has(f.relativePath)).map((f) => ({ rel: f.relativePath, text: f.content }))
  const { counts, skipped } = countProject(entries)
  const byRel = new Map(entries.map((e) => [e.rel, e]))
  const servers: ProjectServer[] = []
  const facts: Fact[] = []
  let partlyRead = 0
  let partlyReadTables = 0
  for (const item of items) {
    const text = byRel.get(item.rel)?.text
    if (text == null) continue
    for (const name of listServers(item.kind, item.rel, text).names) servers.push({ name, file: item.rel })
    facts.push(...extractFacts(item.kind, item.rel, text))
    const unread = unreadParts(item.kind, item.rel, text)
    if (unread > 0) {
      partlyRead++
      partlyReadTables += unread
    }
  }
  return {
    inventory: { project: { ...counts, partial: ctx.mode === 'changed' }, userState: 'not-read', user: null, skipped: { ...emptySkipped(), ...skipped, partlyRead, partlyReadTables } },
    servers,
    facts,
  }
}
