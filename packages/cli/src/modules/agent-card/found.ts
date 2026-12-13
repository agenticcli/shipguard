/**
 * agent-card/found.ts: the "found" fact for the screen: how many tool servers, hooks, skills, plugins, sub-agent files and
 * key files this run read, by where they sit (the project, the person's home folder, or one project's own setting).
 *
 * Counts only; names and values are never kept. A count that could not be read is `null` (printed as "not read"), never 0.
 * Skill and sub-agent files are counted from folder listings (no file is opened).
 */
import type { ReachReader } from './axes.js'
import type { KeyFilePresence } from './cred-presence.js'
import { isObject, readParsed } from './home-adds.js'
import { wrap } from './screen.js'
import type { ReportHook, ReportServer } from '../report/types.js'

export type FoundKind = 'tool servers' | 'hooks' | 'skills' | 'plugins' | 'sub-agent files' | 'key files'

export interface FoundRow {
  kind: FoundKind
  /** Found in the project's own files. null = could not be read. */
  project: number | null
  /** Found in the person's home folder. null = the home folder was not read, or the place could not be read. */
  user: number | null
  /** Tool servers the person set for this one project in their home folder (tool servers only). */
  local?: number
}

export interface FoundInput {
  reader: ReachReader
  projectRoot: string
  homeDir: string
  homeRead: boolean
  servers: readonly ReportServer[]
  hooks: readonly ReportHook[]
  keyFiles: { project: readonly KeyFilePresence[]; home: readonly KeyFilePresence[] | null }
}

const by = (list: readonly { scope?: 'project' | 'user' | 'local' }[], scope: 'project' | 'user' | 'local'): number => list.filter((x) => (x.scope ?? 'project') === scope).length

/** Entries of one folder that pass `want`, or null when the folder could not be listed. A folder that does not exist holds none. */
function countEntries(reader: ReachReader, abs: string, want: (name: string, kind: string) => boolean): number | null {
  if (reader.listDir === undefined) return null
  const l = reader.listDir(abs)
  if (l.state === 'missing') return 0
  if (l.state !== 'ok' || l.cut === true) return null
  return l.entries.filter((e) => want(e.name, e.kind)).length
}

const isSkill = (_n: string, kind: string): boolean => kind === 'dir'
const isAgentFile = (n: string, kind: string): boolean => kind === 'file' && n.endsWith('.md')

/** Plugins switched on in one settings file (`enabledPlugins` entries set to true). */
function enabledPlugins(reader: ReachReader, file: string): number | null {
  const p = readParsed(reader, file, 'json')
  if (p.state === 'missing') return 0
  if (p.state === 'bad') return null
  const ep = p.value['enabledPlugins']
  if (ep === undefined) return 0
  return isObject(ep) ? Object.values(ep).filter((v) => v === true).length : null
}

const sum = (list: readonly (number | null)[]): number | null => (list.includes(null) ? null : list.reduce<number>((a, b) => a + (b ?? 0), 0))

export function collectFound(i: FoundInput): FoundRow[] {
  const userOf = (f: () => number | null): number | null => (i.homeRead ? f() : null)
  const present = (rows: readonly KeyFilePresence[]): number => rows.filter((k) => k.exists === true).length
  const root = i.projectRoot
  return [
    { kind: 'tool servers', project: by(i.servers, 'project'), user: i.homeRead ? by(i.servers, 'user') : null, local: i.homeRead ? by(i.servers, 'local') : 0 },
    { kind: 'hooks', project: by(i.hooks, 'project'), user: i.homeRead ? by(i.hooks, 'user') : null },
    { kind: 'skills', project: countEntries(i.reader, `${root}/.claude/skills`, isSkill), user: userOf(() => countEntries(i.reader, `${i.homeDir}/.claude/skills`, isSkill)) },
    {
      kind: 'plugins',
      project: sum([enabledPlugins(i.reader, `${root}/.claude/settings.json`), enabledPlugins(i.reader, `${root}/.claude/settings.local.json`)]),
      user: userOf(() => enabledPlugins(i.reader, `${i.homeDir}/.claude/settings.json`)),
    },
    { kind: 'sub-agent files', project: countEntries(i.reader, `${root}/.claude/agents`, isAgentFile), user: userOf(() => countEntries(i.reader, `${i.homeDir}/.claude/agents`, isAgentFile)) },
    { kind: 'key files', project: present(i.keyFiles.project), user: i.keyFiles.home === null ? null : present(i.keyFiles.home) },
  ]
}

/**
 * The lines of the "found" fact, at most `columns` wide. A kind found nowhere is left out. A place that could not be read is named
 * on a closing line, never counted as none. Nothing found and nothing unread gives one plain line.
 */
export function foundLines(rows: readonly FoundRow[], columns = 46): string[] {
  const out: string[] = []
  for (const r of rows) {
    const home = r.kind === 'key files' ? 'in home' : 'user'
    const parts = [
      r.project !== null && r.project > 0 ? `${r.project} in project` : null,
      r.user !== null && r.user > 0 ? `${r.user} ${home}` : null,
      r.local !== undefined && r.local > 0 ? `${r.local} for this project` : null,
    ].filter((p): p is string => p !== null)
    if (parts.length > 0) out.push(...wrap(`${r.kind}: ${parts.join(', ')}`, columns - 2, 0, 2).map((l) => `  ${l}`))
  }
  const homeUnread = rows.filter((r) => r.user === null).map((r) => r.kind)
  const projectUnread = rows.filter((r) => r.project === null).map((r) => r.kind)
  if (out.length === 0) out.push('  nothing found where it was read')
  if (projectUnread.length > 0) out.push(...wrap(`Project not read: ${projectUnread.join(', ')}.`, columns, 0, 2))
  if (homeUnread.length === rows.length) out.push('Home folder not read.')
  else if (homeUnread.length > 0) out.push(...wrap(`Home not read: ${homeUnread.join(', ')}.`, columns, 0, 2))
  return ['Found:', ...out]
}
