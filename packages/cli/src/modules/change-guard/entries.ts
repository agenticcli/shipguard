/**
 * change-guard/entries.ts: SetupFacts -> the sorted list of lock entries. Pure.
 *
 * One entry per item. The key is `<agent>|<scope>|<kind>|<name>`; the attributes are strings, booleans, null or sorted
 * string lists, so the same facts always give the same bytes (key order and list order are not drift).
 */
import { AXES, type AttrValue, type LockEntry, type SetupFacts } from './types.js'

const sorted = (list: readonly string[]): string[] => [...list].sort()
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

export function toEntries(facts: SetupFacts): LockEntry[] {
  const out: LockEntry[] = []
  const seen = new Map<string, number>()
  const add = (key: string, kind: LockEntry['kind'], attrs: Record<string, AttrValue>): void => {
    // Two items with the same identity stay two entries: the second one gets a counter, so neither is hidden.
    const n = (seen.get(key) ?? 0) + 1
    seen.set(key, n)
    out.push({ key: n === 1 ? key : `${key}#${n}`, kind, attrs })
  }

  for (const a of facts.agents) {
    add(`${a.id}|agent`, 'agent', { version: a.version, mode: a.mode })
    for (const axis of AXES) {
      const c = a.cells[axis]
      add(`${a.id}|cell|${axis}`, 'cell', { value: c.value, judged: c.judged, sandboxed: c.sandboxed })
    }
    for (const [name, value] of Object.entries(a.settings)) add(`${a.id}|setting|${name}`, 'setting', { value })
    for (const r of a.allowRules) add(`${a.id}|${r.scope}|allow|${r.rule}`, 'allow', { runsAnything: r.runsAnything })
    for (const r of a.denyRules) add(`${a.id}|deny|${r}`, 'deny', {})
    for (const s of a.servers) {
      add(`${a.id}|${s.scope}|server|${s.name}`, 'server', {
        launchKind: s.launchKind,
        pkg: s.pkg,
        versionText: s.versionText,
        pinned: s.pinned,
        shapeSha256: s.shapeSha256,
        defSha256: s.defSha256,
        remoteHost: s.remoteHost,
        hostClass: s.hostClass,
        scheme: s.scheme,
        secrets: sorted(s.secrets.map((x) => `${x.name}:${x.form}`)),
        autoApprove: s.autoApprove,
        toolsAllowed: s.toolsAllowed === '*' ? '*' : s.toolsAllowed === null ? [] : sorted(s.toolsAllowed),
      })
    }
    for (const h of a.hooks) {
      add(`${a.id}|${h.scope}|hook|${h.id}`, 'hook', { event: h.event, commandSha256: h.commandSha256, fetchPipe: h.fetchPipe })
    }
    for (const p of a.plugins) {
      add(`${a.id}|${p.scope}|plugin|${p.name}`, 'plugin', {
        version: p.version,
        contentSha256: p.contentSha256,
        hookSha256s: sorted(p.hookSha256s),
        binSha256s: sorted(p.binSha256s),
        commandSource: p.commandSource,
        autoUpdate: p.autoUpdate,
        marketplaceRef: p.marketplaceRef,
      })
    }
    for (const s of a.skills) {
      add(`${a.id}|${s.scope}|skill|${s.name}`, 'skill', {
        scriptSha256: s.scriptSha256,
        contentSha256: s.contentSha256,
        // Rule text with its class, sorted: `Bash(git *)` -> `Bash(git *)|narrow`.
        allowedTools: sorted(s.allowedTools.map((t) => `${t.rule}|${t.runsAnything ? 'any' : 'narrow'}`)),
      })
    }
    for (const f of a.instructionFiles) add(`${a.id}|instruction|${f.path}`, 'instruction', { sha256: f.sha256 })
  }
  return out.sort((x, y) => cmp(x.key, y.key))
}
