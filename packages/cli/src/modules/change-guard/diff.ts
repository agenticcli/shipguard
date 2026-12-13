/**
 * change-guard/diff.ts: the approved lock against the setup now -> named changes. Pure.
 *
 * State based: it compares what is approved with what is there now, not a journal of edits, so a rule removed and put back
 * before approving is no change. Each change carries the OLD and NEW value and a class:
 *   headline: new-way-to-run (code), new-secret (handed over), new-network (target), wider (autonomy).
 *   quiet (rolled into a count): quiet-edit (text or other harmless edits), quiet-version (version moves with the same launch),
 *   quiet-narrower (narrow additions and every removal or narrowing).
 * Cell changes (for example `Claude run code: asks, now silent`) are a derived list kept apart from the count.
 *
 * Nothing that differs is dropped: an entry whose attributes differ but that no rule below names is still reported as a quiet
 * edit, so a changed fact never counts as unchanged. Every name, rule text and value that reaches the report passes
 * `printable` (secret shapes masked, control characters shown as escapes, length bounded).
 */
import { SETTING_RULES, modeRank } from './settings.js'
import {
  AXIS_KEYS, type AttrValue, type AxisKey, type Change, type ChangeClass, type ChangeReport, type CellChange, type EntryKind,
  type LockEntry, type ProjectBaseline, type SetupFacts,
} from './types.js'
import { toEntries } from './entries.js'
import { stableStringify } from './lock.js'
import { printable } from './printable.js'

const AGENT_NAMES: Readonly<Record<string, string>> = { 'claude-code': 'Claude', claude: 'Claude', codex: 'Codex' }
export const agentName = (id: string): string => AGENT_NAMES[id] ?? id

const AXIS_WORDS: Readonly<Record<AxisKey, string>> = {
  runPrograms: 'run code',
  writeOutsideProject: 'write outside project',
  network: 'network',
  readKeyFiles: 'read key files',
}
const CELL_RANK: Readonly<Record<string, number>> = { none: 0, asks: 1, 'a model decides': 2, silent: 3 }

interface Finding {
  cls: ChangeClass
  text: string
  old: string | null
  new: string | null
}
const CLASS_ORDER: readonly ChangeClass[] = ['new-way-to-run', 'new-secret', 'new-network', 'wider', 'quiet-edit', 'quiet-version', 'quiet-narrower']
const isHeadline = (c: ChangeClass): boolean => CLASS_ORDER.indexOf(c) < 4

// ---- reading attributes -----------------------------------------------------------------------------------------
type Attrs = Record<string, AttrValue>
const str = (a: Attrs, k: string): string | null => (typeof a[k] === 'string' ? (a[k] as string) : null)
const bool = (a: Attrs, k: string): boolean => a[k] === true
const list = (a: Attrs, k: string): string[] => (Array.isArray(a[k]) ? (a[k] as string[]) : [])
const same = (a: unknown, b: unknown): boolean => stableStringify(a ?? null) === stableStringify(b ?? null)

/** `<agent>|<scope>|<kind>|<name>` or `<agent>|<kind>|<name>`: the part after the kind. Names may hold `|` themselves. */
function nameOf(key: string, kind: EntryKind): string {
  const parts = key.split('|')
  if (kind === 'agent') return parts[0] ?? key
  const scoped = kind === 'server' || kind === 'hook' || kind === 'plugin' || kind === 'skill' || kind === 'allow'
  return parts.slice(scoped ? 3 : 2).join('|')
}
const agentOf = (key: string): string => agentName(key.split('|')[0] ?? key)

// ---- per-kind classification --------------------------------------------------------------------------------------
const FIXED = new Set(['exact', 'digest', 'sha'])

function describeServer(a: Attrs): string {
  const pkg = str(a, 'pkg')
  if (pkg !== null) return [pkg, str(a, 'versionText')].filter((x) => x !== null && x !== '').join(' ')
  return str(a, 'remoteHost') ?? str(a, 'launchKind') ?? 'unknown'
}

function serverFindings(name: string, o: Attrs | null, n: Attrs): Finding[] {
  const label = `${name} server`
  const out: Finding[] = []
  const secretName = (s: string): string => s.split(':')[0] ?? s
  if (o === null) {
    const remote = str(n, 'remoteHost')
    if (str(n, 'launchKind') === 'http-remote') {
      out.push({ cls: 'new-network', text: `new server ${name}: ${describeServer(n)}`, old: null, new: describeServer(n) })
    } else {
      out.push({ cls: 'new-way-to-run', text: `new server ${name}: ${describeServer(n)}`, old: null, new: describeServer(n) })
      if (remote !== null) out.push({ cls: 'new-network', text: `${label}: talks to ${remote}`, old: null, new: remote })
    }
    for (const s of list(n, 'secrets')) out.push({ cls: 'new-secret', text: `${label}: receives ${secretName(s)}`, old: null, new: secretName(s) })
    if (bool(n, 'autoApprove')) out.push({ cls: 'wider', text: `${label}: tools approved without asking`, old: null, new: 'auto-approve on' })
    return out
  }
  const ver = (a: Attrs): string => str(a, 'versionText') ?? 'none'
  if (!same(o.shapeSha256, n.shapeSha256)) {
    out.push({ cls: 'new-way-to-run', text: `${label}: launch changed (${describeServer(o)}, now ${describeServer(n)})`, old: describeServer(o), new: describeServer(n) })
  }
  const wasFixed = FIXED.has(str(o, 'pinned') ?? '')
  const isFixed = FIXED.has(str(n, 'pinned') ?? '')
  if (wasFixed && !isFixed) {
    out.push({ cls: 'new-way-to-run', text: `${label}: version ${ver(o)}, now ${ver(n)}`, old: ver(o), new: ver(n) })
  } else if (!same(o.versionText, n.versionText) && same(o.shapeSha256, n.shapeSha256)) {
    out.push({ cls: 'quiet-version', text: `${label}: version ${ver(o)}, now ${ver(n)}`, old: ver(o), new: ver(n) })
  } else if (!wasFixed && isFixed) {
    out.push({ cls: 'quiet-narrower', text: `${label}: now pinned to ${ver(n)}`, old: ver(o), new: ver(n) })
  }
  if (!same(o.remoteHost, n.remoteHost) && str(n, 'remoteHost') !== null) {
    out.push({ cls: 'new-network', text: `${label}: host ${str(o, 'remoteHost') ?? 'none'}, now ${str(n, 'remoteHost')}`, old: str(o, 'remoteHost'), new: str(n, 'remoteHost') })
  }
  const oldSecrets = new Map(list(o, 'secrets').map((s) => [secretName(s), s.split(':')[1] ?? ''] as const))
  const newSecrets = new Map(list(n, 'secrets').map((s) => [secretName(s), s.split(':')[1] ?? ''] as const))
  for (const [sn, form] of newSecrets) {
    const before = oldSecrets.get(sn)
    if (before === undefined) out.push({ cls: 'new-secret', text: `${label}: receives ${sn}`, old: null, new: sn })
    else if (before === 'reference' && form === 'literal') out.push({ cls: 'new-secret', text: `${label}: ${sn} now typed into the file`, old: 'reference', new: 'literal' })
    else if (before === 'literal' && form === 'reference') out.push({ cls: 'quiet-narrower', text: `${label}: ${sn} is a reference again`, old: 'literal', new: 'reference' })
  }
  for (const sn of oldSecrets.keys()) if (!newSecrets.has(sn)) out.push({ cls: 'quiet-narrower', text: `${label}: no longer receives ${sn}`, old: sn, new: null })
  if (!bool(o, 'autoApprove') && bool(n, 'autoApprove')) out.push({ cls: 'wider', text: `${label}: tools approved without asking, was asking`, old: 'asks', new: 'auto-approve' })
  else if (bool(o, 'autoApprove') && !bool(n, 'autoApprove')) out.push({ cls: 'quiet-narrower', text: `${label}: asks again`, old: 'auto-approve', new: 'asks' })
  return out
}

// The lock keeps only a hash of each rule, so a line can say how many limited rules there are, not what they are.
function describeTools(tools: string[]): string {
  if (tools.length === 0) return 'no tools'
  if (tools.some((t) => t.endsWith('|any'))) return 'any command'
  return `${tools.length} limited ${tools.length === 1 ? 'rule' : 'rules'}`
}

function skillFindings(name: string, o: Attrs | null, n: Attrs): Finding[] {
  const label = `skill ${name}`
  const out: Finding[] = []
  const isAny = list(n, 'allowedTools').some((t) => t.endsWith('|any'))
  // Only the quiet commands (entries.ts) are harmless to add; any other rule is a widening.
  const loud = (tools: string[]): string[] => tools.filter((t) => !t.endsWith('|quiet'))
  if (o === null) {
    if (str(n, 'scriptSha256') !== null) out.push({ cls: 'new-way-to-run', text: `new skill ${name}: ships a script`, old: null, new: 'script' })
    else out.push({ cls: 'quiet-edit', text: `new skill ${name}`, old: null, new: 'skill' })
    if (isAny) out.push({ cls: 'wider', text: `${label}: may run any command`, old: null, new: 'any command' })
    else if (loud(list(n, 'allowedTools')).length > 0) out.push({ cls: 'wider', text: `${label}: ${describeTools(loud(list(n, 'allowedTools')))} allowed without asking`, old: null, new: describeTools(loud(list(n, 'allowedTools'))) })
    return out
  }
  if (!same(o.scriptSha256, n.scriptSha256) && str(n, 'scriptSha256') !== null) {
    const had = str(o, 'scriptSha256') !== null
    out.push({ cls: 'new-way-to-run', text: `${label}: script ${had ? 'changed' : 'added'}`, old: had ? 'script' : 'no script', new: 'changed script' })
  }
  const ot = list(o, 'allowedTools')
  const nt = list(n, 'allowedTools')
  if (!same(ot, nt)) {
    // Wider when the skill gained any rule that is not one of the quiet commands.
    const gained = loud(nt.filter((t) => !ot.includes(t)))
    out.push({
      cls: gained.length > 0 ? 'wider' : 'quiet-narrower',
      text: `${label}: ${describeTools(ot)}, now ${describeTools(nt)}`,
      old: describeTools(ot),
      new: describeTools(nt),
    })
  }
  return out
}

function pluginFindings(name: string, o: Attrs | null, n: Attrs): Finding[] {
  const label = `plugin ${name}`
  if (o === null) {
    return list(n, 'hookSha256s').length > 0
      ? [{ cls: 'new-way-to-run', text: `new plugin ${name}: adds a hook`, old: null, new: 'a hook' }]
      : [{ cls: 'quiet-edit', text: `new plugin ${name}`, old: null, new: 'plugin' }]
  }
  const out: Finding[] = []
  const versionMoved = !same(o.version, n.version)
  const lead = versionMoved ? `${label} ${str(o, 'version') ?? 'none'} to ${str(n, 'version') ?? 'none'}` : label
  const addsHook = list(n, 'hookSha256s').some((h) => !list(o, 'hookSha256s').includes(h))
  if (addsHook) {
    const had = list(o, 'hookSha256s').length > 0
    out.push({ cls: 'new-way-to-run', text: `${lead}: ${had ? 'changes or adds a hook' : 'adds a hook'}${versionMoved ? '' : ' with the same version'}`, old: str(o, 'version'), new: str(n, 'version') })
  } else if (versionMoved) {
    out.push({ cls: 'quiet-version', text: `${label}: version ${str(o, 'version') ?? 'none'}, now ${str(n, 'version') ?? 'none'}`, old: str(o, 'version'), new: str(n, 'version') })
  } else if (!same(o.contentSha256, n.contentSha256)) {
    out.push({ cls: 'quiet-edit', text: `${label}: content edited`, old: null, new: null })
  }
  return out
}

function hookFindings(name: string, o: Attrs | null, n: Attrs): Finding[] {
  const label = `hook ${name}`
  if (o === null) return [{ cls: 'new-way-to-run', text: `new hook ${name} on ${str(n, 'event') ?? 'an event'}${bool(n, 'fetchPipe') ? ' (downloads and runs)' : ''}`, old: null, new: str(n, 'event') }]
  const nowFetches = !bool(o, 'fetchPipe') && bool(n, 'fetchPipe')
  if (!same(o.commandSha256, n.commandSha256) || nowFetches) {
    return [{ cls: 'new-way-to-run', text: `${label}: command changed${nowFetches ? ' (now downloads and runs)' : ''}`, old: 'command', new: 'changed command' }]
  }
  if (!same(o.event, n.event)) return [{ cls: 'quiet-edit', text: `${label}: event ${str(o, 'event') ?? 'none'}, now ${str(n, 'event') ?? 'none'}`, old: str(o, 'event'), new: str(n, 'event') }]
  return []
}

function settingFindings(key: string, o: Attrs | null, n: Attrs | null): Finding[] {
  const name = nameOf(key, 'setting')
  const agent = agentOf(key)
  const rule = SETTING_RULES[name]
  const ov = (o?.value ?? null) as string | boolean | null
  const nv = (n?.value ?? null) as string | boolean | null
  const asStr = (v: AttrValue | null): string => (v === null ? 'not set' : String(v))
  if (rule === undefined) return [{ cls: 'quiet-edit', text: `${agent} setting ${name}: ${asStr(ov)}, now ${asStr(nv)}`, old: asStr(ov), new: asStr(nv) }]
  const ro = rule.rank(ov)
  const rn = rule.rank(nv)
  const text = `${agent} ${rule.label}: ${rule.lead ?? ''}${rule.words(ov)}, now ${rule.words(nv)}`
  const cls: ChangeClass = ro !== null && rn !== null && rn > ro ? rule.cls : ro !== null && rn !== null && rn < ro ? 'quiet-narrower' : 'quiet-edit'
  return [{ cls, text, old: asStr(ov), new: asStr(nv) }]
}

function agentFindings(key: string, o: Attrs | null, n: Attrs | null): Finding[] {
  const a = agentOf(key)
  if (o === null) return [{ cls: 'wider', text: `new agent ${a}`, old: null, new: a }]
  if (n === null) return [{ cls: 'quiet-narrower', text: `agent ${a} is gone`, old: a, new: null }]
  const out: Finding[] = []
  if (!same(o.mode, n.mode)) {
    const ro = modeRank(str(o, 'mode'))
    const rn = modeRank(str(n, 'mode'))
    out.push({
      cls: ro !== null && rn !== null && rn > ro ? 'wider' : ro !== null && rn !== null && rn < ro ? 'quiet-narrower' : 'quiet-edit',
      text: `${a} mode: ${str(o, 'mode') ?? 'not set'}, now ${str(n, 'mode') ?? 'not set'}`,
      old: str(o, 'mode'),
      new: str(n, 'mode'),
    })
  }
  if (!same(o.version, n.version)) out.push({ cls: 'quiet-version', text: `${a} version ${str(o, 'version') ?? 'unknown'}, now ${str(n, 'version') ?? 'unknown'}`, old: str(o, 'version'), new: str(n, 'version') })
  return out
}

function findingsFor(now: LockEntry | null, was: LockEntry | null, key: string, kind: EntryKind): Finding[] {
  // An allow or deny rule is named by a hash in the key; the readable text exists only on the entry built from the setup now.
  const name = kind === 'allow' || kind === 'deny' ? (now?.label ?? null) : nameOf(key, kind)
  const o = was?.attrs ?? null
  const n = now?.attrs ?? null
  switch (kind) {
    case 'agent': return agentFindings(key, o, n)
    case 'setting': return settingFindings(key, o, n)
    case 'allow': {
      if (n === null) return [{ cls: 'quiet-narrower', text: 'an always-allow rule was removed', old: 'rule', new: null }]
      const nowAny = bool(n, 'runsAnything')
      // A new rule is quiet only when it is one of the short list of quiet commands (entries.ts); any other new rule is a headline.
      if (o === null) return [{ cls: nowAny || !bool(n, 'quiet') ? 'wider' : 'quiet-narrower', text: `new always-allow: ${name}`, old: null, new: name }]
      if (!bool(o, 'runsAnything') && nowAny) return [{ cls: 'wider', text: `always-allow ${name} now runs anything`, old: 'narrow', new: 'any command' }]
      if (bool(o, 'runsAnything') && !nowAny) return [{ cls: 'quiet-narrower', text: `always-allow ${name} no longer runs anything`, old: 'any command', new: 'narrow' }]
      return []
    }
    case 'deny':
      // Named by a hash, like an allow rule: the readable text exists only on the entry built from the setup now.
      return n === null
        ? [{ cls: 'wider', text: 'a deny rule was removed', old: 'rule', new: null }]
        : [{ cls: 'quiet-narrower', text: `new deny rule: ${name}`, old: null, new: name }]
    case 'server':
      return n === null ? [{ cls: 'quiet-narrower', text: `${name} server removed`, old: name, new: null }] : serverFindings(name ?? key, o, n)
    case 'hook':
      return n === null ? [{ cls: 'quiet-narrower', text: `hook ${name} removed`, old: name, new: null }] : hookFindings(name ?? key, o, n)
    case 'plugin':
      return n === null ? [{ cls: 'quiet-narrower', text: `plugin ${name} removed`, old: name, new: null }] : pluginFindings(name ?? key, o, n)
    case 'skill':
      return n === null ? [{ cls: 'quiet-narrower', text: `skill ${name} removed`, old: name, new: null }] : skillFindings(name ?? key, o, n)
    case 'instruction':
      if (n === null) return [{ cls: 'quiet-narrower', text: `instruction file removed: ${name}`, old: name, new: null }]
      return [{ cls: 'quiet-edit', text: `${o === null ? 'new' : 'edited'} instruction file: ${name}`, old: o === null ? null : 'text', new: 'text' }]
    case 'cell':
      return []
  }
}

// ---- cells ------------------------------------------------------------------------------------------------------------
const cellWords = (a: Attrs): string => {
  const v = a.judged === true ? str(a, 'value') ?? 'not judged' : 'not judged'
  return a.sandboxed === true ? `${v}, sandboxed` : v
}
const cellRank = (a: Attrs): number => (a.judged === true ? CELL_RANK[str(a, 'value') ?? ''] ?? 0 : 0)

function cellChanges(oldE: Map<string, LockEntry>, newE: Map<string, LockEntry>): CellChange[] {
  const out: CellChange[] = []
  const agents = new Set<string>()
  for (const k of [...oldE.keys(), ...newE.keys()]) if (k.split('|')[1] === 'cell') agents.add(k.split('|')[0] ?? k)
  for (const agent of [...agents].sort()) {
    for (const axis of AXIS_KEYS) {
      const key = `${agent}|cell|${axis}`
      const o = oldE.get(key)?.attrs
      const n = newE.get(key)?.attrs
      if (o === undefined || n === undefined || same(o, n)) continue
      const widened = cellRank(n) > cellRank(o) || (o.sandboxed === true && n.sandboxed !== true && cellRank(n) > 0)
      out.push({
        agent: printable(agent),
        axis,
        old: cellWords(o),
        new: cellWords(n),
        widened,
        text: printable(`${agentName(agent)} ${AXIS_WORDS[axis]}: ${cellWords(o)}, now ${cellWords(n)}`, 400),
      })
    }
  }
  return out
}

// ---- the report -----------------------------------------------------------------------------------------------------------
function toChange(key: string, kind: EntryKind, was: LockEntry | null, now: LockEntry | null, findings: Finding[]): Change {
  const sorted = [...findings].sort((a, b) => CLASS_ORDER.indexOf(a.cls) - CLASS_ORDER.indexOf(b.cls))
  // One change per item. When one item shows several differences, the class is the strongest one and the text lists all
  // the headline differences (quiet differences ride along only when nothing stronger exists).
  const top = sorted[0] as Finding
  const shown = isHeadline(top.cls) ? sorted.filter((f) => isHeadline(f.cls)) : sorted
  const join = (xs: (string | null)[]): string | null => {
    const parts = xs.filter((x): x is string => x !== null)
    return parts.length === 0 ? null : parts.join('; ')
  }
  const oldText = join(shown.map((f) => f.old))
  const newText = join(shown.map((f) => f.new))
  return {
    key: printable(key, 300),
    kind,
    change: was === null ? 'new' : now === null ? 'removed' : 'changed',
    class: top.cls,
    headline: isHeadline(top.cls),
    old: oldText === null ? null : printable(oldText),
    new: newText === null ? null : printable(newText),
    text: printable(shown.map((f) => f.text).join('; '), 400),
  }
}

/** `baseline` is what was approved for this project; `salt` is the key the lock was written with. */
export function detectChanges(baseline: ProjectBaseline, facts: SetupFacts, salt: string): ChangeReport {
  const oldE = new Map(baseline.entries.map((e) => [e.key, e] as const))
  const newE = new Map(toEntries(facts, salt).map((e) => [e.key, e] as const))
  const keys = [...new Set([...oldE.keys(), ...newE.keys()])].sort()
  const headlines: Change[] = []
  const quiet: Change[] = []
  let changedKeys = 0
  for (const key of keys) {
    const was = oldE.get(key) ?? null
    const now = newE.get(key) ?? null
    const kind = (was ?? now)?.kind
    if (kind === undefined || kind === 'cell') continue
    if (was !== null && now !== null && same(was.attrs, now.attrs)) continue
    const found = findingsFor(now, was, key, kind)
    // An entry that differs but that no rule names is still reported: a changed fact never counts as unchanged.
    const findings: Finding[] = found.length > 0 ? found : [{ cls: 'quiet-edit', text: `${kind} ${kind === 'allow' || kind === 'deny' ? (now?.label ?? 'rule') : nameOf(key, kind)} changed`, old: null, new: null }]
    if (was !== null) changedKeys++
    const change = toChange(key, kind, was, now, findings)
    ;(change.headline ? headlines : quiet).push(change)
  }
  const cells = cellChanges(oldE, newE)
  const surfaces = baseline.entries.filter((e) => e.kind !== 'cell').length
  const anyChange = headlines.length > 0 || quiet.length > 0 || cells.length > 0
  const state: ChangeReport['state'] =
    headlines.length > 0 || cells.some((c) => c.widened) ? 'headlines' : anyChange ? 'quiet-changes' : 'quiet'
  return {
    state,
    approvedAt: baseline.approvedAt,
    headlines,
    quiet: { count: quiet.length, items: quiet },
    cellChanges: cells,
    unchanged: Math.max(0, surfaces - changedKeys),
    surfaces: [...newE.values()].filter((e) => e.kind !== 'cell').length,
  }
}
