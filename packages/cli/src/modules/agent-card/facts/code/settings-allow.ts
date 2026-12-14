/** Facts from the always-allow rules of the Claude Code settings: program flags, wildcard shape, wildcard programs, how many risky doors are open. */
import type { PlainFact } from '../../../fact-rows/index.js'
import { plainValue } from '../../row-facts.js'
import { parseRule, ruleReach } from '../../run-anything.js'
import type { FactInputs, FactProducer } from '../inputs.js'
import { rulesAt } from './settings-read.js'

const base = (s: string): string => s.split('/').pop() ?? s

/**
 * A program name as it is passed on: lower case, short, few digits. Anything else (a pasted token, a long mixed-case word)
 * is never echoed; the caller then gives no "none" answer either, since a rule went unread.
 */
function programName(word: string): string | null {
  const b = base(word)
  if (!/^[a-z][a-z0-9._+-]{0,31}$/.test(b)) return null
  if ((b.match(/[0-9]/g) ?? []).length > 4) return null
  return plainValue(b)
}

/** The words inside `Bash(...)` (the old `:*` ending read as ` *`), or null for any other rule. */
function bashWords(raw: string): string[] | null {
  const p = parseRule(raw)
  if (p === null || p.tool !== 'Bash' || p.spec === null) return null
  const t = p.spec.trim()
  return t === '' ? [] : t.split(/\s+/)
}

/** One value per `program:flag` pair seen in a Bash allow rule. The list of bad pairs lives in the served rows. */
function programFlag(i: FactInputs): PlainFact[] {
  const r = rulesAt(i, 'allow')
  const pairs = new Set<string>()
  let skipped = false
  for (const raw of r.items) {
    const w = bashWords(raw)
    if (w === null || w.length === 0 || w[0]!.includes('*')) continue
    const prog = programName(w[0]!)
    if (prog === null) { skipped = true; continue }
    for (const t of w.slice(1)) {
      if (!t.startsWith('-') || t.length < 2) continue
      const flag = t.split('=')[0]!
      // A flag is a short dashed word; a longer or mixed-case one may be a pasted value and is not passed on.
      const pair = /^--?[a-zA-Z0-9][a-zA-Z0-9-]{0,24}$/.test(flag) ? plainValue(`${prog}:${flag}`) : null
      if (pair !== null) pairs.add(pair)
      else skipped = true
    }
  }
  if (pairs.size > 0) return [...pairs].sort().map((value) => ({ kind: 'fact', key: 'perm.allow.program-flag', value }))
  return r.complete && !skipped ? [{ kind: 'fact', key: 'perm.allow.program-flag', value: ':none' }] : []
}

/** A Bash allow rule that ends in a wildcard stuck to a word (`git commit*`): it also matches longer words. */
function prefixNoSpace(i: FactInputs): PlainFact[] {
  const r = rulesAt(i, 'allow')
  const hit = r.items.some((raw) => {
    const p = parseRule(raw)
    return p !== null && p.tool === 'Bash' && p.spec !== null && /[^\s*/]\*$/.test(p.spec.trim())
  })
  if (hit) return [{ kind: 'fact', key: 'perm.allow.prefix-no-space', value: 'true' }]
  return r.complete ? [{ kind: 'fact', key: 'perm.allow.prefix-no-space', value: 'false' }] : []
}

/** The programs that have a Bash allow rule with a wildcard in it. */
function wildcardProgram(i: FactInputs): PlainFact[] {
  const r = rulesAt(i, 'allow')
  const progs = new Set<string>()
  let skipped = false
  for (const raw of r.items) {
    const p = parseRule(raw)
    if (p === null || p.tool !== 'Bash' || p.spec === null || !p.spec.includes('*')) continue
    const first = p.spec.trim().split(/\s+/)[0] ?? ''
    if (first.includes('*')) continue
    const prog = programName(first)
    if (prog !== null) progs.add(prog)
    else skipped = true
  }
  if (progs.size > 0) return [...progs].sort().map((value) => ({ kind: 'fact', key: 'net.allow.wildcard-program', value }))
  return r.complete && !skipped ? [{ kind: 'fact', key: 'net.allow.wildcard-program', value: ':none' }] : []
}

/**
 * How many of three doors are open at once: untrusted input (a web tool allowed, or a remote tool server), private data
 * (a rule that reads any file) and sending outside (a rule that goes online anywhere). Only a door that is plainly open counts.
 * A count is given when every source was read in full, or when all three are already open.
 */
function ruleOfTwo(i: FactInputs): PlainFact[] {
  const r = rulesAt(i, 'allow')
  let web = false
  let data = false
  let out = false
  for (const raw of r.items) {
    const p = parseRule(raw)
    if (p !== null && (p.tool === 'WebFetch' || p.tool === 'WebSearch')) web = true
    const reach = ruleReach(raw)
    if (reach.readKeyFiles === 'open') data = true
    if (reach.network === 'open') out = true
  }
  if (i.servers.items.some((s) => typeof s.entry.url === 'string')) web = true
  const n = [web, data, out].filter(Boolean).length
  if (n < 3 && !(r.complete && i.servers.complete)) return []
  return [{ kind: 'fact', key: 'perm.rule-of-two.legs', value: String(n) }]
}

export const ALLOW_PRODUCERS: readonly FactProducer[] = [programFlag, prefixNoSpace, wildcardProgram, ruleOfTwo]
