/**
 * change-guard/entries.ts: SetupFacts -> the sorted list of lock entries. Pure.
 *
 * One entry per item. The key is `<agent>|<scope>|<kind>|<name>`; the attributes are strings, booleans, null or sorted
 * string lists, so the same facts always give the same bytes (key order and list order are not drift).
 * Rule text (allow, deny, a skill's allowed tools) is never stored: a rule can hold a typed token, a path or a host name.
 * An allow or deny rule is named by a KEYED hash of its text (HMAC-SHA256 with the per-machine key from lock.ts, never a plain
 * sha256); the text rides along as `label` in memory only, so a change line can still show it, and the lock never carries it.
 * The hashes the resolvers hand over (hook command, launch shape, plugin folder, skill script, instruction file) are keyed
 * the same way before they are stored. A skill keeps the keyed hash of each rule with its class.
 */
import { createHmac } from 'node:crypto'
import { AXIS_KEYS, type AttrValue, type LockEntry, type SetupFacts } from './types.js'

const sorted = (list: readonly string[]): string[] => [...list].sort()
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

/**
 * The only always-allow rules that count as a quiet addition: one read-only command, spelled out, with at most short flags.
 * A test runner is not on the list: it runs whatever the project's test script says. Everything else (any wildcard, any other tool, a fetch, a path, a command that is not listed) is a headline when it
 * is new: deny by default.
 */
const QUIET_COMMAND = /^Bash\((?:ls|pwd|whoami|date|git status)(?: -[A-Za-z]+)*\)$/
export const isQuietRule = (rule: string): boolean => QUIET_COMMAND.test(rule)

/** HMAC-SHA256 of `text` with the per-machine key (64 hex characters), as 64 hex characters. */
export const keyedHash = (salt: string, text: string): string => createHmac('sha256', Buffer.from(salt, 'hex')).update(text).digest('hex')

export function toEntries(facts: SetupFacts, salt: string): LockEntry[] {
  const keyed = (text: string): string => keyedHash(salt, text)
  const keyedOrNull = (text: string | null): string | null => (text === null ? null : keyed(text))
  const out: LockEntry[] = []
  const seen = new Map<string, number>()
  const add = (key: string, kind: LockEntry['kind'], attrs: Record<string, AttrValue>, label?: string): void => {
    // Two items with the same identity stay two entries: the second one gets a counter, so neither is hidden.
    const n = (seen.get(key) ?? 0) + 1
    seen.set(key, n)
    out.push({ key: n === 1 ? key : `${key}#${n}`, kind, attrs, ...(label === undefined ? {} : { label }) })
  }

  for (const a of facts.agents) {
    add(`${a.id}|agent`, 'agent', { version: a.version, mode: a.mode })
    for (const axis of AXIS_KEYS) {
      const c = a.cells[axis]
      add(`${a.id}|cell|${axis}`, 'cell', { value: c.value, judged: c.judged, sandboxed: c.sandboxed })
    }
    for (const [name, value] of Object.entries(a.settings)) add(`${a.id}|setting|${name}`, 'setting', { value })
    for (const r of a.allowRules) add(`${a.id}|${r.scope}|allow|${keyed(r.rule)}`, 'allow', { runsAnything: r.runsAnything, quiet: isQuietRule(r.rule) }, r.rule)
    for (const r of a.denyRules) add(`${a.id}|deny|${keyed(r)}`, 'deny', {}, r)
    for (const s of a.servers) {
      add(`${a.id}|${s.scope}|server|${s.name}`, 'server', {
        launchKind: s.launchKind,
        pkg: s.pkg,
        versionText: s.versionText,
        pinned: s.pinned,
        shapeSha256: keyed(s.shapeSha256),
        remoteHost: s.remoteHost,
        secrets: sorted(s.secrets.map((x) => `${x.name}:${x.form}`)),
        autoApprove: s.autoApprove,
      })
    }
    for (const h of a.hooks) {
      add(`${a.id}|${h.scope}|hook|${h.id}`, 'hook', { event: h.event, commandSha256: keyed(h.commandSha256), fetchPipe: h.fetchPipe })
    }
    for (const p of a.plugins) {
      add(`${a.id}|${p.scope}|plugin|${p.name}`, 'plugin', {
        version: p.version,
        contentSha256: keyedOrNull(p.contentSha256),
        hookSha256s: sorted(p.hookSha256s.map(keyed)),
      })
    }
    for (const s of a.skills) {
      add(`${a.id}|${s.scope}|skill|${s.name}`, 'skill', {
        scriptSha256: keyedOrNull(s.scriptSha256),
        // Keyed hash of each rule with its class, sorted: `Bash(git *)` -> `<keyed hash>|other`.
        // any = runs anything, quiet = one of the quiet commands, other = everything else.
        allowedTools: sorted(s.allowedTools.map((t) => `${keyed(t.rule)}|${t.runsAnything ? 'any' : isQuietRule(t.rule) ? 'quiet' : 'other'}`)),
      })
    }
    for (const f of a.instructionFiles) add(`${a.id}|instruction|${f.path}`, 'instruction', { sha256: keyed(f.sha256) })
  }
  return out.sort((x, y) => cmp(x.key, y.key))
}
