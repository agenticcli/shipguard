/**
 * chat-logs/facts.ts: "used vs granted access". What the agent's settings GRANT (allow rules, tool servers, skills on disk) set
 * against what the session history shows was USED (tool, server and skill names and counts, from history.ts). A grant with no
 * use in the history read is a surface the person can tighten.
 *
 *   history.sessions-at-least        steps 0, 1, 5, 20: how many sessions were read (a row holds back until enough)
 *   history.allow-rule-never-used    an allow rule whose tool (or shell command word) shows no use
 *   history.server-never-called      a configured Claude Code tool server with no call
 *   history.skill-never-used         a skill on disk that was never started
 *
 * Facts are yes or no and carry no name. "true" on a hit; "false" only when every grant of that kind was matched against a
 * complete read; nothing when the history was not read, was cut short, or has no session.
 * The names for the person go in `usedVsGranted`, plain names only (never a rule's arguments, never a path).
 */
import { basename, dirname } from 'node:path'
import type { PlainFact } from '../fact-rows/index.js'
import type { FactInputs } from '../agent-card/facts/inputs.js'
import { UPGRADE_COMMAND } from '../report/account.js'
import { cleanName, type HistoryCounts } from './history.js'

const STEPS = [1, 5, 20] as const
/** Fewer sessions than this say too little: nothing is called never used (no fact, so the row reads "not checked"). */
export const MIN_SESSIONS = 5
const MAX_NAMES = 50

/** Tools that one rule word covers. */
const COVERS: Readonly<Record<string, readonly string[]>> = {
  Edit: ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'],
  Write: ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'],
  Read: ['Read', 'Grep', 'Glob', 'NotebookRead'],
}

export interface GrantUse { granted: number; neverUsed: string[]; judged: boolean }
export interface UsedVsGranted {
  read: true
  sessions: number
  /** false: some history could not be read in full, so nothing is called never used. */
  complete: boolean
  unreadable: number
  allowRules: GrantUse
  servers: GrantUse
  skills: GrantUse
}
export type UsedVsGrantedJson = UsedVsGranted | { read: false; reason: string }

const fact = (key: string, value: boolean): PlainFact[] => [{ kind: 'fact', key, value: value ? 'true' : 'false' }]

/** The allow rules of every settings layer, as one label each: the tool word, or `Bash(<first word>)`. */
function allowRules(i: FactInputs): { used: (h: HistoryCounts) => Map<string, boolean>; ok: boolean } {
  const rules: Array<{ label: string; tool: string; word: string | null }> = []
  let ok = true
  for (const l of i.claudeLayers) {
    if (l.state === 'unreadable') { ok = false; continue }
    if (l.state !== 'ok') continue
    const perms = l.settings['permissions']
    const allow = perms !== null && typeof perms === 'object' ? (perms as Record<string, unknown>)['allow'] : undefined
    if (!Array.isArray(allow)) continue
    for (const r of allow) {
      const m = typeof r === 'string' ? /^([A-Za-z0-9_.:-]+)(?:\(([\s\S]*)\))?$/.exec(r) : null
      if (m === null) continue
      const tool = m[1] as string
      if (cleanName(tool) === null) continue
      let word: string | null = null
      if (tool === 'Bash' && m[2] !== undefined) {
        const w = /^([A-Za-z0-9_.-]+)/.exec(m[2].trim())
        word = w?.[1] ?? null
        // The word is typed by the person and may be a key: it passes the same name filter as every other name, or the rule is dropped.
        if (word !== null && cleanName(word) === null) continue
      }
      rules.push({ label: word !== null ? `Bash(${word})` : tool, tool, word })
    }
  }
  const used = (h: HistoryCounts): Map<string, boolean> => {
    const out = new Map<string, boolean>()
    for (const r of rules) {
      let u: boolean
      if (r.tool === 'Bash') u = r.word !== null ? h.commands.has(r.word) : h.tools.has('Bash')
      else if (r.tool.startsWith('mcp__')) {
        const parts = r.tool.split('__')
        u = parts.length <= 2 ? h.servers.has(parts[1] ?? '') : h.tools.has(r.tool)
      } else u = (COVERS[r.tool] ?? [r.tool]).some((t) => h.tools.has(t))
      out.set(r.label, (out.get(r.label) ?? false) || u)
    }
    return out
  }
  return { used, ok }
}

const unusedOf = (m: Map<string, boolean>): string[] => [...m].filter(([, u]) => !u).map(([k]) => k)

/** The skill name of a skill file on disk: its folder for a SKILL.md, else the file name. */
const skillName = (abs: string): string => (basename(abs).toLowerCase() === 'skill.md' ? basename(dirname(abs)) : basename(abs).replace(/\.md$/i, ''))

export function usedVsGranted(i: FactInputs, h: HistoryCounts): UsedVsGranted {
  const full = h.complete && h.sessions >= MIN_SESSIONS
  const rules = allowRules(i)
  const ruleUse = rules.used(h)
  const serverUse = new Map<string, boolean>()
  for (const s of i.servers.items) {
    if (s.agent !== 'claude-code') continue
    const label = cleanName(s.name) ?? 'unnamed-server'
    const norm = s.name.replace(/[^A-Za-z0-9_-]/g, '_')
    serverUse.set(label, (serverUse.get(label) ?? false) || h.servers.has(norm))
  }
  const skillUse = new Map<string, boolean>()
  for (const m of i.markdown.items) {
    if (m.kind !== 'skill' || m.agent !== 'claude-code') continue
    const n = skillName(m.abs)
    const label = cleanName(n) ?? 'unnamed-skill'
    skillUse.set(label, (skillUse.get(label) ?? false) || h.skills.has(n))
  }
  const grant = (m: Map<string, boolean>, listComplete: boolean): GrantUse => ({
    granted: m.size,
    neverUsed: full && listComplete ? unusedOf(m).slice(0, MAX_NAMES) : [],
    judged: full && listComplete && m.size > 0,
  })
  return {
    read: true, sessions: h.sessions, complete: h.complete, unreadable: h.unreadable,
    allowRules: grant(ruleUse, rules.ok), servers: grant(serverUse, i.servers.complete), skills: grant(skillUse, i.markdown.complete),
  }
}

/** The facts for the served rows. Empty when the history was not read. */
export function historyFacts(u: UsedVsGranted): PlainFact[] {
  const reached = STEPS.filter((n) => u.sessions >= n)
  const out: PlainFact[] = (reached.length === 0 ? [0] : reached).map((n) => ({ kind: 'fact', key: 'history.sessions-at-least', value: String(n) }))
  const one = (key: string, g: GrantUse): PlainFact[] => (g.judged ? fact(key, g.neverUsed.length > 0) : [])
  return [...out, ...one('history.allow-rule-never-used', u.allowRules), ...one('history.server-never-called', u.servers), ...one('history.skill-never-used', u.skills)]
}

/** What a Free run gets in place of the names: the counts are there; the names are not. */
export interface UsedVsGrantedFreeJson {
  read: true
  sessions: number
  complete: boolean
  unreadable: number
  neverUsed: { allowRules: number; servers: number; skills: number }
  details: { included: false; how: string }
}

/** The Free view of the used versus granted block: counts only, no tool, server or skill name. */
export function freeUsedVsGranted(u: UsedVsGrantedJson): UsedVsGrantedFreeJson | { read: false; reason: string } {
  if (!u.read) return u
  return {
    read: true, sessions: u.sessions, complete: u.complete, unreadable: u.unreadable,
    neverUsed: { allowRules: u.allowRules.neverUsed.length, servers: u.servers.neverUsed.length, skills: u.skills.neverUsed.length },
    details: { included: false, how: UPGRADE_COMMAND },
  }
}

/** What the findings file keeps of the used versus granted block: counts only, no rule, server or skill name. */
export function usedVsGrantedForDisk(u: UsedVsGrantedJson): unknown {
  if (!u.read) return u
  const counts = (g: GrantUse): { granted: number; neverUsed: number; judged: boolean } => ({ granted: g.granted, neverUsed: g.neverUsed.length, judged: g.judged })
  return { read: true, sessions: u.sessions, complete: u.complete, unreadable: u.unreadable, allowRules: counts(u.allowRules), servers: counts(u.servers), skills: counts(u.skills) }
}

/** One plain line for the screen: counts only. A Free run (`pro` false) names no detail and says how to get it. */
export function historyNote(u: UsedVsGranted, pro = true): string {
  const never = u.allowRules.neverUsed.length + u.servers.neverUsed.length + u.skills.neverUsed.length
  const parts = [`Session history: ${u.sessions} session${u.sessions === 1 ? '' : 's'} read (${pro ? 'names and counts shown here' : 'counts only'}; only counts are kept in the findings file, nothing is sent).`]
  if (!u.complete) parts.push(`${u.unreadable > 0 ? `${u.unreadable} history file${u.unreadable === 1 ? '' : 's'} could not be read` : 'The history was too large to read in full'}, so nothing is called never used.`)
  else if (u.sessions < MIN_SESSIONS) parts.push(`Fewer than ${MIN_SESSIONS} sessions read: granted but never used is not checked.`)
  else parts.push(`Granted but never used: ${u.allowRules.neverUsed.length} allow rules, ${u.servers.neverUsed.length} tool servers, ${u.skills.neverUsed.length} skills${never > 0 ? (pro ? ' (names in --json)' : `. Pro shows the details: ${UPGRADE_COMMAND}`) : ''}.`)
  return parts.join(' ')
}
