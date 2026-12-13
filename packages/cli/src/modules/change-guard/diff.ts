/**
 * change-guard/diff.ts: the approved lock against the setup now -> named changes. Pure.
 *
 * State based: it compares what is approved with what is there now, not a journal of edits, so a rule removed and put back
 * before approving is no change. Each change carries the OLD and NEW value and a class:
 *   headline: R5-90 a new way to run code, R5-91 a new secret handed over, R5-92 a new network target, R5-93 autonomy widened.
 *   quiet (rolled into a count): R5-94 text or other harmless edits, R5-95 version moves with the same launch, R5-96 additions
 *   that are narrow and every removal or narrowing.
 * Cell changes (for example `Claude run code: asks, now silent`) are a derived list kept apart from the count.
 */
import { SETTING_RULES, modeRank } from './settings.js'
import {
  AXES, type AttrValue, type Axis, type Change, type ChangeClass, type ChangeReport, type CellChange, type EntryKind, type LockEntry,
  type LockFile, type SetupFacts,
} from './types.js'
import { toEntries } from './entries.js'
import { stableStringify } from './lock.js'

const AGENT_NAMES: Readonly<Record<string, string>> = { 'claude-code': 'Claude', claude: 'Claude', codex: 'Codex' }
export const agentName = (id: string): string => AGENT_NAMES[id] ?? id

const AXIS_WORDS: Readonly<Record<Axis, string>> = {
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
const isHeadline = (c: ChangeClass): boolean => c === 'R5-90' || c === 'R5-91' || c === 'R5-92' || c === 'R5-93'
const CLASS_ORDER: readonly ChangeClass[] = ['R5-90', 'R5-91', 'R5-92', 'R5-93', 'R5-94', 'R5-95', 'R5-96']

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
  if (o === null) {
    const out: Finding[] = []
    const remote = str(n, 'remoteHost')
    if (str(n, 'launchKind') === 'http-remote') {
      out.push({ cls: 'R5-92', text: `new server ${name}: ${describeServer(n)}`, old: null, new: describeServer(n) })
    } else {
      out.push({ cls: 'R5-90', text: `new server ${name}: ${describeServer(n)}`, old: null, new: describeServer(n) })
      if (remote !== null) out.push({ cls: 'R5-92', text: `${label}: talks to ${remote}`, old: null, new: remote })
    }
    for (const s of list(n, 'secrets')) out.push({ cls: 'R5-91', text: `${label}: receives ${s.split(':')[0]}`, old: null, new: s.split(':')[0] ?? s })
    if (bool(n, 'autoApprove')) out.push({ cls: 'R5-93', text: `${label}: tools approved without asking`, old: null, new: 'auto-approve on' })
    return out
  }
  const out: Finding[] = []
  const ver = (a: Attrs): string => str(a, 'versionText') ?? 'none'
  if (!same(o.shapeSha256, n.shapeSha256)) {
    out.push({ cls: 'R5-90', text: `${label}: launch changed (${describeServer(o)}, now ${describeServer(n)})`, old: describeServer(o), new: describeServer(n) })
  }
  const wasFixed = FIXED.has(str(o, 'pinned') ?? '')
  const isFixed = FIXED.has(str(n, 'pinned') ?? '')
  if (wasFixed && !isFixed) {
    out.push({ cls: 'R5-90', text: `${label}: version ${ver(o)}, now ${ver(n)}`, old: ver(o), new: ver(n) })
  } else if (!same(o.versionText, n.versionText) && same(o.shapeSha256, n.shapeSha256)) {
    out.push({ cls: 'R5-95', text: `${label}: version ${ver(o)}, now ${ver(n)}`, old: ver(o), new: ver(n) })
  } else if (!wasFixed && isFixed) {
    out.push({ cls: 'R5-96', text: `${label}: now pinned to ${ver(n)}`, old: ver(o), new: ver(n) })
  }
  if (!same(o.remoteHost, n.remoteHost) && str(n, 'remoteHost') !== null) {
    out.push({ cls: 'R5-92', text: `${label}: host ${str(o, 'remoteHost') ?? 'none'}, now ${str(n, 'remoteHost')}`, old: str(o, 'remoteHost'), new: str(n, 'remoteHost') })
  } else if (!same(o.hostClass, n.hostClass) && str(n, 'hostClass') !== null) {
    out.push({ cls: 'R5-92', text: `${label}: host kind ${str(o, 'hostClass') ?? 'none'}, now ${str(n, 'hostClass')}`, old: str(o, 'hostClass'), new: str(n, 'hostClass') })
  }
  if (str(o, 'scheme') === 'https' && str(n, 'scheme') === 'http') {
    out.push({ cls: 'R5-92', text: `${label}: https, now http`, old: 'https', new: 'http' })
  }
  const oldSecrets = new Map(list(o, 'secrets').map((s) => [s.split(':')[0] ?? s, s.split(':')[1] ?? ''] as const))
  const newSecrets = new Map(list(n, 'secrets').map((s) => [s.split(':')[0] ?? s, s.split(':')[1] ?? ''] as const))
  for (const [sn, form] of newSecrets) {
    const before = oldSecrets.get(sn)
    if (before === undefined) out.push({ cls: 'R5-91', text: `${label}: receives ${sn}`, old: null, new: sn })
    else if (before === 'reference' && form === 'literal') out.push({ cls: 'R5-91', text: `${label}: ${sn} now typed into the file`, old: 'reference', new: 'literal' })
  }
  for (const sn of oldSecrets.keys()) if (!newSecrets.has(sn)) out.push({ cls: 'R5-96', text: `${label}: no longer receives ${sn}`, old: sn, new: null })
  if (!bool(o, 'autoApprove') && bool(n, 'autoApprove')) out.push({ cls: 'R5-93', text: `${label}: tools approved without asking, was asking`, old: 'asks', new: 'auto-approve' })
  else if (bool(o, 'autoApprove') && !bool(n, 'autoApprove')) out.push({ cls: 'R5-96', text: `${label}: asks again`, old: 'auto-approve', new: 'asks' })
  const ot = o.toolsAllowed
  const nt = n.toolsAllowed
  if (!same(ot, nt)) {
    const grew = nt === '*' ? ot !== '*' : ot !== '*' && list(n, 'toolsAllowed').some((t) => !list(o, 'toolsAllowed').includes(t))
    const words = (v: AttrValue | undefined): string => (v === '*' ? 'all tools' : Array.isArray(v) && v.length > 0 ? v.join(', ') : 'none')
    out.push({ cls: grew ? 'R5-93' : 'R5-96', text: `${label}: pre-approved tools ${words(ot)}, now ${words(nt)}`, old: words(ot), new: words(nt) })
  }
  if (out.length === 0 && !same(o.defSha256, n.defSha256)) {
    out.push({ cls: 'R5-94', text: `${label}: settings edited`, old: null, new: null })
  }
  return out
}

const commandWord = (rule: string): string => {
  const m = /^[A-Za-z]+\(\s*([^\s):*]+)/.exec(rule)
  return m?.[1] ?? rule
}
function describeTools(tools: string[]): string {
  if (tools.length === 0) return 'no tools'
  if (tools.some((t) => t.endsWith('|any'))) return 'any command'
  return `${tools.map((t) => commandWord(t.split('|')[0] ?? t)).join(', ')} only`
}

function skillFindings(name: string, o: Attrs | null, n: Attrs): Finding[] {
  const label = `skill ${name}`
  if (o === null) {
    const out: Finding[] = []
    if (str(n, 'scriptSha256') !== null) out.push({ cls: 'R5-90', text: `new skill ${name}: ships a script`, old: null, new: 'script' })
    else out.push({ cls: 'R5-94', text: `new skill ${name}`, old: null, new: 'skill' })
    if (list(n, 'allowedTools').some((t) => t.endsWith('|any'))) out.push({ cls: 'R5-93', text: `${label}: may run any command`, old: null, new: 'any command' })
    return out
  }
  const out: Finding[] = []
  if (!same(o.scriptSha256, n.scriptSha256) && str(n, 'scriptSha256') !== null) {
    out.push({ cls: 'R5-90', text: `${label}: script ${str(o, 'scriptSha256') === null ? 'added' : 'changed'}`, old: str(o, 'scriptSha256') === null ? 'no script' : 'script', new: 'changed script' })
  }
  const ot = list(o, 'allowedTools')
  const nt = list(n, 'allowedTools')
  if (!same(ot, nt)) {
    const wasAny = ot.some((t) => t.endsWith('|any'))
    const isAny = nt.some((t) => t.endsWith('|any'))
    const grewNarrow = nt.some((t) => !ot.includes(t))
    out.push({
      cls: isAny && !wasAny ? 'R5-93' : grewNarrow ? 'R5-96' : 'R5-96',
      text: `${label}: ${describeTools(ot)}, now ${describeTools(nt)}`,
      old: describeTools(ot),
      new: describeTools(nt),
    })
  }
  if (out.length === 0 && !same(o.contentSha256, n.contentSha256)) out.push({ cls: 'R5-94', text: `${label}: text edited`, old: null, new: null })
  return out
}

function pluginFindings(name: string, o: Attrs | null, n: Attrs): Finding[] {
  const label = `plugin ${name}`
  if (o === null) {
    const adds: string[] = []
    if (list(n, 'hookSha256s').length > 0) adds.push('a hook')
    if (list(n, 'binSha256s').length > 0) adds.push('a program')
    if (bool(n, 'commandSource')) adds.push('content made by running a command')
    if (adds.length > 0) return [{ cls: 'R5-90', text: `new plugin ${name}: adds ${adds.join(' and ')}`, old: null, new: adds.join(' and ') }]
    return [{ cls: 'R5-94', text: `new plugin ${name}`, old: null, new: 'plugin' }]
  }
  const out: Finding[] = []
  const ver = `${str(o, 'version') ?? 'none'} to ${str(n, 'version') ?? 'none'}`
  const versionMoved = !same(o.version, n.version)
  const lead = versionMoved ? `${label} ${ver}` : label
  const newHooks = list(n, 'hookSha256s').filter((h) => !list(o, 'hookSha256s').includes(h))
  const newBins = list(n, 'binSha256s').filter((h) => !list(o, 'binSha256s').includes(h))
  const adds: string[] = []
  if (newHooks.length > 0) adds.push(list(o, 'hookSha256s').length === 0 ? 'adds a hook' : 'changes or adds a hook')
  if (newBins.length > 0) adds.push('adds a program')
  if (!bool(o, 'commandSource') && bool(n, 'commandSource')) adds.push('now builds content by running a command')
  if (adds.length > 0) {
    out.push({ cls: 'R5-90', text: `${lead}: ${adds.join(', ')}${versionMoved ? '' : ' with the same version'}`, old: str(o, 'version'), new: str(n, 'version') })
  } else if (versionMoved) {
    out.push({ cls: 'R5-95', text: `${label}: version ${str(o, 'version') ?? 'none'}, now ${str(n, 'version') ?? 'none'}`, old: str(o, 'version'), new: str(n, 'version') })
  }
  if (!same(o.autoUpdate, n.autoUpdate)) out.push({ cls: 'R5-95', text: `${label}: auto-update ${bool(o, 'autoUpdate') ? 'on' : 'off'}, now ${bool(n, 'autoUpdate') ? 'on' : 'off'}`, old: String(bool(o, 'autoUpdate')), new: String(bool(n, 'autoUpdate')) })
  if (!same(o.marketplaceRef, n.marketplaceRef)) out.push({ cls: 'R5-95', text: `${label}: source ref moved`, old: str(o, 'marketplaceRef'), new: str(n, 'marketplaceRef') })
  if (out.length === 0 && !same(o.contentSha256, n.contentSha256)) out.push({ cls: 'R5-94', text: `${label}: content edited`, old: null, new: null })
  return out
}

function hookFindings(name: string, o: Attrs | null, n: Attrs): Finding[] {
  const label = `hook ${name}`
  if (o === null) return [{ cls: 'R5-90', text: `new hook ${name} on ${str(n, 'event') ?? 'an event'}${bool(n, 'fetchPipe') ? ' (downloads and runs)' : ''}`, old: null, new: str(n, 'event') }]
  const out: Finding[] = []
  if (!same(o.commandSha256, n.commandSha256) || (!bool(o, 'fetchPipe') && bool(n, 'fetchPipe'))) {
    out.push({ cls: 'R5-90', text: `${label}: command changed${!bool(o, 'fetchPipe') && bool(n, 'fetchPipe') ? ' (now downloads and runs)' : ''}`, old: 'command', new: 'changed command' })
  }
  if (out.length === 0 && !same(o.event, n.event)) out.push({ cls: 'R5-94', text: `${label}: event ${str(o, 'event') ?? 'none'}, now ${str(n, 'event') ?? 'none'}`, old: str(o, 'event'), new: str(n, 'event') })
  return out
}

function settingFindings(key: string, o: Attrs | null, n: Attrs | null): Finding[] {
  const name = nameOf(key, 'setting')
  const agent = agentOf(key)
  const rule = SETTING_RULES[name]
  const ov = o?.value ?? null
  const nv = n?.value ?? null
  const asStr = (v: AttrValue | null): string => (v === null ? 'not set' : String(v))
  if (rule === undefined) return [{ cls: 'R5-94', text: `${agent} setting ${name}: ${asStr(ov)}, now ${asStr(nv)}`, old: asStr(ov), new: asStr(nv) }]
  const ro = rule.rank(ov as string | boolean | null)
  const rn = rule.rank(nv as string | boolean | null)
  const text = `${agent} ${rule.label}: ${rule.lead ?? ''}${rule.words(ov as string | boolean | null)}, now ${rule.words(nv as string | boolean | null)}`
  const widened = ro !== null && rn !== null && rn > ro
  const narrowed = ro !== null && rn !== null && rn < ro
  return [{ cls: widened ? rule.cls : narrowed ? 'R5-96' : 'R5-94', text, old: asStr(ov), new: asStr(nv) }]
}

function agentFindings(key: string, o: Attrs | null, n: Attrs | null): Finding[] {
  const a = agentOf(key)
  if (o === null) return [{ cls: 'R5-94', text: `new agent ${a}`, old: null, new: a }]
  if (n === null) return [{ cls: 'R5-96', text: `agent ${a} is gone`, old: a, new: null }]
  const out: Finding[] = []
  if (!same(o.mode, n.mode)) {
    const ro = modeRank(str(o, 'mode'))
    const rn = modeRank(str(n, 'mode'))
    out.push({
      cls: ro !== null && rn !== null && rn > ro ? 'R5-93' : ro !== null && rn !== null && rn < ro ? 'R5-96' : 'R5-94',
      text: `${a} mode: ${str(o, 'mode') ?? 'not set'}, now ${str(n, 'mode') ?? 'not set'}`,
      old: str(o, 'mode'),
      new: str(n, 'mode'),
    })
  }
  if (!same(o.version, n.version)) out.push({ cls: 'R5-95', text: `${a} version ${str(o, 'version') ?? 'unknown'}, now ${str(n, 'version') ?? 'unknown'}`, old: str(o, 'version'), new: str(n, 'version') })
  return out
}

function findingsFor(e: LockEntry | null, was: LockEntry | null, key: string, kind: EntryKind): Finding[] {
  const name = nameOf(key, kind)
  const o = was?.attrs ?? null
  const n = e?.attrs ?? null
  switch (kind) {
    case 'agent': return agentFindings(key, o, n)
    case 'setting': return settingFindings(key, o, n)
    case 'allow': {
      if (n === null) return [{ cls: 'R5-96', text: `allow rule removed: ${name}`, old: name, new: null }]
      const nowAny = bool(n, 'runsAnything')
      if (o === null) return [{ cls: nowAny ? 'R5-93' : 'R5-96', text: `new always-allow: ${name}`, old: null, new: name }]
      if (!bool(o, 'runsAnything') && nowAny) return [{ cls: 'R5-93', text: `always-allow ${name} now runs anything`, old: 'narrow', new: 'any command' }]
      return []
    }
    case 'deny':
      return n === null
        ? [{ cls: 'R5-93', text: `deny rule removed: ${name}`, old: name, new: null }]
        : [{ cls: 'R5-96', text: `new deny rule: ${name}`, old: null, new: name }]
    case 'server':
      return n === null ? [{ cls: 'R5-96', text: `${name} server removed`, old: name, new: null }] : serverFindings(name, o, n)
    case 'hook':
      return n === null ? [{ cls: 'R5-96', text: `hook ${name} removed`, old: name, new: null }] : hookFindings(name, o, n)
    case 'plugin':
      return n === null ? [{ cls: 'R5-96', text: `plugin ${name} removed`, old: name, new: null }] : pluginFindings(name, o, n)
    case 'skill':
      return n === null ? [{ cls: 'R5-96', text: `skill ${name} removed`, old: name, new: null }] : skillFindings(name, o, n)
    case 'instruction':
      if (n === null) return [{ cls: 'R5-96', text: `instruction file removed: ${name}`, old: name, new: null }]
      return [{ cls: 'R5-94', text: `${o === null ? 'new' : 'edited'} instruction file: ${name}`, old: o === null ? null : 'text', new: 'text' }]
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
    for (const axis of AXES) {
      const key = `${agent}|cell|${axis}`
      const o = oldE.get(key)?.attrs
      const n = newE.get(key)?.attrs
      if (o === undefined || n === undefined || same(o, n)) continue
      const widened = cellRank(n) > cellRank(o) || (o.sandboxed === true && n.sandboxed !== true && cellRank(n) > 0)
      out.push({ agent, axis, old: cellWords(o), new: cellWords(n), widened, text: `${agentName(agent)} ${AXIS_WORDS[axis]}: ${cellWords(o)}, now ${cellWords(n)}` })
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
  return {
    key,
    kind,
    change: was === null ? 'new' : now === null ? 'removed' : 'changed',
    class: top.cls,
    headline: isHeadline(top.cls),
    old: join(shown.map((f) => f.old)),
    new: join(shown.map((f) => f.new)),
    text: shown.map((f) => f.text).join('; '),
  }
}

export function detectChanges(lock: LockFile, facts: SetupFacts): ChangeReport {
  const oldE = new Map(lock.entries.map((e) => [e.key, e] as const))
  const newE = new Map(toEntries(facts).map((e) => [e.key, e] as const))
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
    const findings = findingsFor(now, was, key, kind)
    if (findings.length === 0) continue
    if (was !== null) changedKeys++
    const change = toChange(key, kind, was, now, findings)
    ;(change.headline ? headlines : quiet).push(change)
  }
  const cells = cellChanges(oldE, newE)
  const surfaces = lock.entries.filter((e) => e.kind !== 'cell').length
  const anyChange = headlines.length > 0 || quiet.length > 0 || cells.length > 0
  const state: ChangeReport['state'] =
    headlines.length > 0 || cells.some((c) => c.widened) ? 'headlines' : anyChange ? 'quiet-changes' : 'quiet'
  return {
    state,
    approvedAt: lock.approvedAt,
    headlines,
    quiet: { count: quiet.length, items: quiet },
    cellChanges: cells,
    unchanged: Math.max(0, surfaces - changedKeys),
    surfaces: newE.size === 0 ? surfaces : [...newE.values()].filter((e) => e.kind !== 'cell').length,
  }
}
