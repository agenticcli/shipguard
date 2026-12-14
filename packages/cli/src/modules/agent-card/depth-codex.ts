/**
 * agent-card/depth-codex.ts: Codex facts the config files alone do not show. Detection only.
 *
 * Doc facts used (learn.chatgpt.com/docs, the Codex pages formerly at developers.openai.com/codex, read 2026-12-13):
 *   - saved command rules: `rules/*.rules` next to each active config layer (`~/.codex/rules/default.rules`, `/etc/codex/rules/`,
 *     and `.codex/rules/` only when the project is trusted). A file holds `prefix_rule(pattern = [...], decision = "allow" |
 *     "prompt" | "forbidden")`; `decision` defaults to "allow"; "allow" runs a matching command outside the sandbox
 *     without a prompt; the most restrictive match wins. Choosing "always allow" in the terminal app writes to
 *     `~/.codex/rules/default.rules`. The file language is Starlark; anything else than plain `prefix_rule` calls is "not understood".
 *   - hooks: `hooks.json` (`/etc/codex/`, `~/.codex/`, trusted project `.codex/`) or `[[hooks.<Event>]]` in config.toml;
 *     a `PermissionRequest` hook (decision.behavior "allow") can answer an approval request by itself.
 *   - sub-agents: custom agent files (`~/.codex/agents/`, `.codex/agents/`) inherit the parent's sandbox and approval
 *     settings and cannot override them, so they add nothing to read here.
 *   - unattended: `codex exec` cannot ask; an action that needs approval fails.
 * What these pages do not settle is printed as "not judged", never as an answer.
 */
import { posix } from 'node:path'
import type { Axes, AxisKey, Layer, ReachReader, Resolution, ResolveContext, Source } from './axes.js'
import { AXIS_KEYS, readInsideProject } from './axes.js'
import type { CodexFacts, CodexLayers } from './resolve-codex.js'
import { ruleReach } from './run-anything.js'
import { scrubSecretShapes } from '../../core/redact.js'
import { applyEffects, dedupeSources, esc, lookedSafer, walkFiles, HOOK_EVENTS, type DepthFact, type DepthFacts, type Effect } from './depth-common.js'

/** The note the base resolver prints when saved rules are not read. */
const RULES_NOT_READ = 'execution-policy rules are not read'

type Decision = 'allow' | 'prompt' | 'forbidden'
export interface PrefixRule {
  /** One entry per word position; each holds the words allowed there. */
  pattern: string[][]
  decision: Decision
}

// ---------------------------------------------------------------------------------------------
// The rules language (the plain `prefix_rule` calls only)
// ---------------------------------------------------------------------------------------------

type Tok = { t: 'id' | 'str' | 'p'; v: string }

/** Tokens, or null for anything that is not an identifier, a quoted string, `( ) [ ] , =` or a comment. */
function tokens(text: string): Tok[] | null {
  const out: Tok[] = []
  let i = 0
  while (i < text.length) {
    const c = text[i]!
    if (/\s/.test(c)) { i++; continue }
    if (c === '#') { while (i < text.length && text[i] !== '\n') i++; continue }
    if (c === '"' || c === "'") {
      if (text.startsWith(c.repeat(3), i)) return null
      let j = i + 1
      let v = ''
      for (; j < text.length && text[j] !== c; j++) {
        if (text[j] === '\n') return null
        if (text[j] === '\\') {
          j++
          const e = text[j]
          if (e === undefined) return null
          v += e === 'n' ? '\n' : e === 't' ? '\t' : e
        } else v += text[j]
      }
      if (j >= text.length) return null
      out.push({ t: 'str', v })
      i = j + 1
      continue
    }
    if ('()[],='.includes(c)) { out.push({ t: 'p', v: c }); i++; continue }
    const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(i))
    if (!m) return null
    out.push({ t: 'id', v: m[0] })
    i += m[0].length
  }
  return out
}

type Val = string | Val[]

/** The rules of one file, or null when any part is not a plain `prefix_rule(...)` call this reader understands. */
export function parseRules(text: string): PrefixRule[] | null {
  const toks = tokens(text)
  if (toks === null) return null
  let i = 0
  const isP = (v: string): boolean => toks[i]?.t === 'p' && toks[i]!.v === v
  const value = (): Val | null => {
    const t = toks[i]
    if (t?.t === 'str') { i++; return t.v }
    if (!isP('[')) return null
    i++
    const list: Val[] = []
    while (!isP(']')) {
      const v = value()
      if (v === null) return null
      list.push(v)
      if (isP(',')) i++
      else if (!isP(']')) return null
    }
    i++
    return list
  }
  const rules: PrefixRule[] = []
  while (i < toks.length) {
    if (toks[i]!.t !== 'id' || toks[i]!.v !== 'prefix_rule') return null
    i++
    if (!isP('(')) return null
    i++
    let pattern: string[][] | null = null
    let decision: Decision = 'allow'
    while (!isP(')')) {
      const k = toks[i]
      if (k?.t !== 'id') return null
      i++
      if (!isP('=')) return null
      i++
      const v = value()
      if (v === null) return null
      if (k.v === 'pattern') {
        if (!Array.isArray(v) || v.length === 0) return null
        const p: string[][] = []
        for (const e of v) {
          if (typeof e === 'string') p.push([e])
          else if (e.length > 0 && e.every((x): x is string => typeof x === 'string')) p.push(e)
          else return null
        }
        pattern = p
      } else if (k.v === 'decision') {
        if (v !== 'allow' && v !== 'prompt' && v !== 'forbidden') return null
        decision = v
      } else if (k.v === 'justification') {
        if (typeof v !== 'string') return null
      } else if (k.v === 'match' || k.v === 'not_match') {
        if (!Array.isArray(v)) return null
      } else return null
      if (isP(',')) i++
      else if (!isP(')')) return null
    }
    i++
    if (pattern === null) return null
    rules.push({ pattern, decision })
  }
  return rules
}

/** Every command start an allow rule covers (up to a cap), or null when there are too many to list. */
function expand(pattern: string[][]): string[][] | null {
  let out: string[][] = [[]]
  for (const alts of pattern) {
    const next: string[][] = []
    for (const o of out) for (const a of alts) next.push([...o, a])
    if (next.length > 32) return null
    out = next
  }
  return out
}

// ---------------------------------------------------------------------------------------------
// The depth pass
// ---------------------------------------------------------------------------------------------

const src = (layer: Layer, file: string, setting: string, value?: string): Source => ({ layer, file, setting, ...(value !== undefined ? { value } : {}) })
const few = (list: readonly string[], n = 4): string => (list.length <= n ? list.join('; ') : `${list.slice(0, n).join('; ')}; and ${list.length - n} more`)
const ALL_KEYS: readonly AxisKey[] = AXIS_KEYS

interface Place { layer: Layer; abs: string; shown: string }

/** The folders next to each active config layer: system, user and (unless untrusted) every project folder up to the repository root. */
function places(ctx: ResolveContext, layers: CodexLayers, trust: CodexFacts['trust']['state']): Place[] {
  const out: Place[] = []
  if (ctx.platform !== 'win32') out.push({ layer: 'system', abs: '/etc/codex', shown: '/etc/codex' })
  out.push({ layer: 'user', abs: `${ctx.home}/.codex`, shown: '~/.codex' })
  if (trust !== 'untrusted') {
    for (const l of layers.project) {
      const rel = l.file.replace(/\/?\.codex\/config\.toml$/, '')
      out.push({ layer: 'project', abs: `${posix.resolve(ctx.projectRoot, rel)}/.codex`, shown: rel === '' ? '.codex' : `${rel}/.codex` })
    }
  }
  return out
}

const hasHook = (table: unknown): string[] => {
  const h = table !== null && typeof table === 'object' && !Array.isArray(table) ? (table as Record<string, unknown>)['hooks'] : undefined
  if (h === null || typeof h !== 'object' || Array.isArray(h)) return []
  return HOOK_EVENTS.filter((e) => {
    const v = (h as Record<string, unknown>)[e]
    return Array.isArray(v) ? v.length > 0 : v !== undefined && v !== null && v !== false
  })
}

export function applyCodexDepth(
  res: Resolution<CodexFacts>, reader: ReachReader, ctx: ResolveContext, layers: CodexLayers,
): Resolution<CodexFacts & DepthFacts> {
  const depth: DepthFact[] = []
  const effects: Effect[] = []
  const safer = lookedSafer([])
  const trust = res.facts.trust.state
  const spots = places(ctx, layers, trust)
  let notes = res.facts.notes
  const runSources: Source[] = []
  let runOutside = false

  // 1. Saved command rules.
  if (reader.listDir !== undefined && ctx.platform !== 'win32') {
    notes = notes.filter((n) => n !== RULES_NOT_READ)
    const allowed: string[] = []
    const stuck: string[] = []
    let sawProject = false
    for (const p of spots) {
      const walk = walkFiles(reader, `${p.abs}/rules`, (n) => n.endsWith('.rules'))
      for (const b of walk.blocked) stuck.push(esc(`${p.shown}/rules${b.slice(p.abs.length + 6)}`))
      if (walk.truncated) stuck.push(esc(`${p.shown}/rules (too many files)`))
      for (const abs of walk.files) {
        const file = esc(`${p.shown}/rules${abs.slice(p.abs.length + 6)}`)
        if (p.layer === 'project') sawProject = true
        const t = readInsideProject(reader, ctx.projectRoot, abs)
        if (t.state === 'missing') continue
        const rules = t.state === 'ok' ? parseRules(t.text) : null
        if (rules === null) { stuck.push(file); continue }
        for (const r of rules) {
          if (r.decision !== 'allow') continue
          const starts = expand(r.pattern)
          const words = (starts?.[0] ?? r.pattern.map((a) => a[0]!)).slice(0, 2).join(' ')
          const s = src(p.layer, file, 'prefix_rule', scrubSecretShapes(esc(`allow ${words}`)).slice(0, 80))
          runSources.push(s)
          allowed.push(`${file}: ${scrubSecretShapes(esc(words))}`)
          runOutside = true
          // A prefix rule covers every command that starts with these words: judge it like a wildcard rule.
          const reach = starts === null ? null : starts.map((w) => ruleReach(`Bash(${w.join(' ')} *)`))
          const keys = ALL_KEYS.filter((k) => reach === null || reach.some((x) => x[k] !== 'none'))
          effects.push({ keys, sources: [s], applies: safer })
        }
      }
    }
    if (allowed.length > 0) {
      depth.push({
        id: 'saved-rules',
        text: `Saved command rules allow these commands to run outside the sandbox with no question asked: ${few(allowed)}.`,
        sources: runSources,
      })
    }
    if (stuck.length > 0) {
      const s = stuck.map((f) => src('user', f, 'rules'))
      effects.push({ keys: ALL_KEYS, sources: s, applies: (c) => c.judged && !(c.value === 'silent' && c.sandboxed === false) })
      depth.push({
        id: 'saved-rules',
        text: `Saved command rule files that could not be read or understood: ${few(stuck)}. What runs without asking is not judged.`,
        sources: s,
      })
    }
    if (trust === 'untrusted') {
      depth.push({ id: 'saved-rules', text: 'The project is untrusted, so rules in its .codex/rules folder are not loaded and not read.', sources: [] })
    } else if (trust === 'unset' && sawProject) {
      depth.push({ id: 'saved-rules', text: 'Project trust is not set: project rules are counted, as if the project were trusted.', sources: [] })
    }
  }

  // 2. Hooks that can answer an approval request by themselves.
  const hookSources: Source[] = []
  const hookBlocked: string[] = []
  const tomlLayers = [layers.managed, layers.system, layers.user, ...(trust === 'untrusted' ? [] : layers.project)]
  for (const l of tomlLayers) if (l.state === 'ok') for (const e of hasHook(l.toml)) hookSources.push(src(l.layer, l.file, `hooks.${e}`))
  for (const p of spots) {
    const file = `${p.shown}/hooks.json`
    const t = reader.readText(`${p.abs}/hooks.json`)
    if (t.state === 'missing') continue
    if (t.state !== 'ok') { hookBlocked.push(file); continue }
    try {
      for (const e of hasHook(JSON.parse(t.text))) hookSources.push(src(p.layer, file, `hooks.${e}`))
    } catch {
      hookBlocked.push(file)
    }
  }
  if (hookSources.length > 0 || hookBlocked.length > 0) {
    const all = [...hookSources, ...hookBlocked.map((f) => src('user', f, 'hooks'))]
    effects.push({ keys: ALL_KEYS, sources: dedupeSources(all), applies: safer })
    depth.push({
      id: 'permission-hooks',
      text: hookSources.length > 0
        ? `A hook that can answer approval requests by itself is set in ${few([...new Set(hookSources.map((s) => s.file ?? ''))])}: answers that rely on a question being asked are not judged.`
        : `Hook files that could not be read: ${few(hookBlocked)}. Answers that rely on a question being asked are not judged.`,
      sources: dedupeSources(all),
    })
  }

  // Apply, entry and every alternative case.
  const apply = (axes: Axes): Axes => {
    let out = applyEffects(axes, effects)
    if (runOutside) out = { ...out, runPrograms: { value: 'silent', judged: true, sandboxed: false, sources: dedupeSources([...out.runPrograms.sources, ...runSources]) } }
    return out
  }
  const entryAxes = apply(res.entry.axes)
  const alternativeAxes = res.facts.alternativeAxes.map((a) => ({ ...a, axes: apply(a.axes) }))

  // 5. Unattended runs.
  const asks = [entryAxes, ...alternativeAxes.map((a) => a.axes)].some((ax) => ALL_KEYS.some((k) => ax[k].judged && (ax[k].value === 'asks' || ax[k].value === 'a model decides')))
  if (asks) {
    depth.push({
      id: 'unattended',
      text: '"asks" assumes a person is there. In an unattended run (codex exec) nobody answers: an action that needs approval fails. Launch flags (--sandbox, --ask-for-approval, --yolo, --ignore-rules) are not on disk.',
      sources: [],
    })
  }

  const texts = depth.map((d) => scrubSecretShapes(d.text))
  return {
    entry: { ...res.entry, axes: entryAxes },
    facts: { ...res.facts, alternativeAxes, notes: [...notes, ...texts], depth: depth.map((d, i) => ({ ...d, text: texts[i]! })) },
  }
}
