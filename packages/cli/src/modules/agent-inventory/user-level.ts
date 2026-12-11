/**
 * agent-inventory/user-level.ts: the user-level collector. Runs only after consent (the module and the seam both check).
 *
 * Reads (read-only, never a symlink, size-capped, see read.ts):
 *   ~/.claude, ~/.codex, ~/.cursor and the ~/.config/{claude,codex,cursor} equivalents: settings, skills (`<name>/SKILL.md`),
 *   plugin manifests (under `plugins/`), MCP files; `~/.claude.json` (only the top-level `mcpServers`); `~/.npmrc`
 *   (presence and risky settings only).
 * Returns virtual files `@agent-home/<kind>/<n>`: the kind is a fixed word, `n` is the position in a sorted list, so no home
 * path and no user-level item name reaches a path, a finding or a report. The text is masked first (mask.ts).
 * Starts nothing, contacts nothing.
 */
import { join } from 'node:path'
import type { Dirent } from 'node:fs'
import type { FileInfo } from '@agenticcli/shared'
import { logger } from '../../utils/logger.js'
import { makeVirtualFile } from '../virtual-path.js'
import { countServers, type ItemKind as RepoItemKind } from './classify.js'

/** User-level items: the same kinds as a project's, but instruction files are a project count only (nothing outside the project is read for them). */
type ItemKind = Exclude<RepoItemKind, 'instruction-md' | 'plugin-hooks'>
import { emptyCounts, emptySkipped, type Counts, type NpmrcFacts, type Skipped } from './inventory.js'
import { claudeJsonSummary, maskFile, npmrcSummary } from './mask.js'
import { listRealDir, MAX_CLAUDE_JSON_BYTES, MAX_ITEM_BYTES, MAX_NPMRC_BYTES, readRegularFile, realDirState } from './read.js'

/** Per kind: items beyond this are counted, not handed to the rules. */
export const MAX_ITEMS_PER_KIND = 300
/** Bytes handed to the rules in one run (the seam's own cap is 8 MB for all modules). */
export const MAX_EMIT_BYTES = 4 * 1024 * 1024
const MAX_WALK_ENTRIES = 5000
const MAX_PLUGIN_DEPTH = 6

interface Vendor {
  settings: readonly string[]
  settingsKind: ItemKind
  mcp: readonly string[]
  plugins: { dir: string; marker: string } | null
}
/** Layouts as the vendor docs name them (checked from memory on 6 Dec: re-check each release). The same layout is tried under `~/.config/<name>`. */
const VENDORS: ReadonlyArray<{ names: readonly string[]; layout: Vendor }> = [
  { names: ['.claude', '.config/claude'], layout: { settings: ['settings.json', 'settings.local.json'], settingsKind: 'settings-json', mcp: [], plugins: { dir: 'plugins', marker: '.claude-plugin' } } },
  { names: ['.codex', '.config/codex'], layout: { settings: ['config.toml'], settingsKind: 'settings-toml', mcp: [], plugins: null } },
  { names: ['.cursor', '.config/cursor'], layout: { settings: ['hooks.json', 'cli-config.json'], settingsKind: 'settings-json', mcp: ['mcp.json'], plugins: { dir: 'plugins', marker: '.cursor-plugin' } } },
]

export interface UserLevelResult {
  files: FileInfo[]
  counts: Counts
  npmrc: NpmrcFacts
  skipped: Skipped
}

type VirtualKind = 'settings-json' | 'settings-toml' | 'skill-md' | 'plugin-json' | 'mcp-json' | 'claude-json' | 'npmrc'

export function collectUserLevelFiles(home: string): UserLevelResult {
  const counts = emptyCounts()
  const skipped = emptySkipped()
  const npmrc: NpmrcFacts = { present: false, registryOverride: false, tokenLine: false, insecure: false }
  const pending: Array<{ kind: VirtualKind; text: string }> = []
  const perKind: Partial<Record<VirtualKind, number>> = {}
  let emitted = 0
  let walked = 0

  const emit = (kind: VirtualKind, text: string): void => {
    perKind[kind] = (perKind[kind] ?? 0) + 1
    if (perKind[kind]! > MAX_ITEMS_PER_KIND || emitted + text.length > MAX_EMIT_BYTES) {
      skipped.overCap++
      return
    }
    emitted += text.length
    pending.push({ kind, text })
  }

  const note = (state: { state: string }): void => {
    if (state.state === 'symlink') skipped.symlinks++
    else if (state.state === 'too-large') skipped.tooLarge++
    else if (state.state === 'not-file' || state.state === 'unreadable') skipped.unreadable++
  }

  /** One real item file: count it (a too-large file still counts), then mask and emit its text. */
  const takeFile = (abs: string, kind: ItemKind, rel: string): void => {
    const read = readRegularFile(abs, MAX_ITEM_BYTES)
    if (read.state === 'missing') return
    if (read.state !== 'ok') {
      note(read)
      if (read.state === 'too-large') countKind(kind)
      return
    }
    countKind(kind)
    let countedUnparsed = false
    if (kind === 'mcp-json' || kind === 'settings-toml') {
      const c = countServers(kind, rel, read.text)
      counts.mcpServers += c.servers
      if (c.unparsed) {
        skipped.unparsed++
        countedUnparsed = true
      }
    }
    const masked = maskFile(read.text, kind === 'settings-toml' ? 'toml' : kind === 'skill-md' ? 'md' : 'json', home)
    if (masked === null) {
      // A JSON file that does not parse is never handed to the rules (its text could not be masked safely).
      if (!countedUnparsed) skipped.unparsed++
      return
    }
    emit(kind, masked)
  }
  const countKind = (kind: ItemKind): void => {
    if (kind === 'skill-md') counts.skills++
    else if (kind === 'plugin-json') counts.plugins++
    else if (kind === 'mcp-json') counts.mcpFiles++
    else counts.settings++
  }

  const list = (abs: string): Dirent[] => {
    const l = listRealDir(abs)
    if (l.state === 'symlink') skipped.symlinks++
    else if (l.state === 'not-dir' || l.state === 'unreadable') skipped.unreadable++
    if (l.state !== 'ok') return []
    walked += l.entries.length
    return l.entries
  }

  const takeSkills = (skillsDir: string): void => {
    const visit = (dir: string, depth: number): void => {
      for (const e of list(dir)) {
        if (walked > MAX_WALK_ENTRIES) return
        if (e.isSymbolicLink()) {
          skipped.symlinks++
        } else if (e.isDirectory()) {
          takeFile(join(dir, e.name, 'SKILL.md'), 'skill-md', 'SKILL.md')
          if (depth === 0 && e.name.startsWith('.')) visit(join(dir, e.name), 1)
        }
      }
    }
    visit(skillsDir, 0)
  }

  const takePlugins = (pluginsDir: string, marker: string): void => {
    const visit = (dir: string, depth: number): void => {
      if (depth > MAX_PLUGIN_DEPTH) return
      for (const e of list(dir)) {
        if (walked > MAX_WALK_ENTRIES) return
        if (e.isSymbolicLink()) skipped.symlinks++
        else if (e.isDirectory() && e.name !== 'node_modules' && e.name !== '.git') {
          if (e.name === marker) takeFile(join(dir, e.name, 'plugin.json'), 'plugin-json', 'plugin.json')
          else visit(join(dir, e.name), depth + 1)
        }
      }
    }
    visit(pluginsDir, 0)
  }

  // `~/.config` itself must be a real folder, or none of the `~/.config/<vendor>` roots is looked at.
  const configState = realDirState(join(home, '.config'))
  if (configState === 'symlink') skipped.symlinks++
  for (const { names, layout } of VENDORS) {
    for (const name of names) {
      if (name.startsWith('.config/') && configState !== 'dir') continue
      const root = join(home, name)
      const rootState = listRealDir(root)
      if (rootState.state === 'missing') continue
      if (rootState.state === 'symlink') {
        skipped.symlinks++
        continue
      }
      if (rootState.state !== 'ok') {
        skipped.unreadable++
        continue
      }
      for (const f of layout.settings) takeFile(join(root, f), layout.settingsKind, f)
      for (const f of layout.mcp) takeFile(join(root, f), 'mcp-json', f)
      takeSkills(join(root, 'skills'))
      if (layout.plugins) takePlugins(join(root, layout.plugins.dir), layout.plugins.marker)
    }
  }

  const claude = readRegularFile(join(home, '.claude.json'), MAX_CLAUDE_JSON_BYTES)
  if (claude.state === 'ok') {
    const s = claudeJsonSummary(claude.text, home)
    counts.mcpServers += s.servers
    if (s.unparsed) skipped.unparsed++
    if (s.text !== '') emit('claude-json', s.text)
  } else if (claude.state !== 'missing') note(claude)

  const rc = readRegularFile(join(home, '.npmrc'), MAX_NPMRC_BYTES)
  if (rc.state === 'ok') {
    const s = npmrcSummary(rc.text)
    npmrc.present = true
    npmrc.registryOverride = s.registryOverride
    npmrc.tokenLine = s.tokenLine
    npmrc.insecure = s.insecure
    if (s.text !== '') emit('npmrc', s.text)
  } else if (rc.state !== 'missing') {
    note(rc)
  }

  if (walked > MAX_WALK_ENTRIES) {
    skipped.overCap++
    logger.warn('[shipguard] agent-inventory: user-level folders are very large; the walk stopped at its entry cap and some items were not counted')
  }

  const seen: Partial<Record<VirtualKind, number>> = {}
  const files = pending.map((p) => {
    seen[p.kind] = (seen[p.kind] ?? 0) + 1
    return makeVirtualFile(`@agent-home/${p.kind}/${seen[p.kind]}`, p.text)
  })
  return { files, counts, npmrc, skipped }
}
