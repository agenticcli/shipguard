/**
 * agent-card/depth-claude.ts: Claude Code facts the settings files alone do not show. Detection only.
 *
 * Doc facts used (code.claude.com/docs/en, read 2026-12-13):
 *   - hooks: `hooks.<Event>[]` in a settings file; a `PermissionRequest` hook (decision.behavior "allow") or a `PreToolUse`
 *     hook (permissionDecision "allow") can approve a call without a prompt. Deny rules still apply.
 *   - skills: `~/.claude/skills/<name>/SKILL.md`, `.claude/skills/<name>/SKILL.md`, `.claude/commands/*.md`; the front
 *     matter field `allowed-tools` lets those tools run without a prompt while the skill runs.
 *   - sub-agents: `~/.claude/agents/*.md` and `.claude/agents/*.md`; front matter `tools`, `permissionMode`, `hooks`. Under a
 *     default or dontAsk main session the sub-agent uses its own mode; under bypassPermissions, acceptEdits, auto or plan
 *     it runs in the main session's mode. bypassPermissions of a sub-agent is honored before 2.1.267 only.
 *   - unattended: `permissions.denyInsteadOfPrompting` (user or managed file) refuses what would ask; `claude -p` starts in
 *     Manual from 2.1.302 and refuses a call that needs approval unless a hook or permission tool approves it. A project's
 *     hooks and `.mcp.json` servers load in `claude -p` with no trust prompt.
 *   - plugins: `enabledPlugins` (`name@marketplace`: true) in any settings file.
 * What these pages do not settle is printed as "not judged", never as an answer.
 */
import type { Axes, AxisKey, CellValue, Layer, ReachReader, Resolution, ResolveContext, Source } from './axes.js'
import { AXIS_KEYS, readInsideProject } from './axes.js'
import type { ClaudeFacts } from './resolve-claude.js'
import { asObject, type ClaudeLayers } from './mode.js'
import { ruleReach, parseRule } from './run-anything.js'
import { CUT_POINTS, atLeast } from './version.js'
import { scrubSecretShapes } from '../../core/redact.js'
import {
  HOOK_EVENTS, applyEffects, dedupeSources, denyBacked, esc, fmKnown, lookedSafer, openness, parseFrontmatter, toolName, toolTokens, walkFiles,
  type DepthFact, type DepthFacts, type Effect, type Frontmatter,
} from './depth-common.js'

export interface ClaudeDepthFacts extends DepthFacts {
  /** true when any settings file turns a plugin on (a plugin can bring its own hooks and tool servers; those are not read). */
  pluginsEnabled: boolean
  /** true when a project or project-local settings file turns a plugin on. */
  projectPluginsEnabled: boolean
}

/** What a sub-agent mode answers on each cell (the same words as the main session's mode table). */
const MODE_WORD: Record<string, CellValue> = {
  default: 'asks', manual: 'asks', acceptEdits: 'asks', plan: 'asks', auto: 'a model decides', dontAsk: 'none', bypassPermissions: 'silent',
}
/** Under these main-session modes a sub-agent runs in the main session's mode and its own is ignored. */
const PARENT_KEEPS = new Set(['bypassPermissions', 'acceptEdits', 'auto', 'plan'])

const ALL_KEYS: readonly AxisKey[] = AXIS_KEYS

interface Item {
  kind: 'skill' | 'command' | 'agent'
  layer: Layer
  /** The file as a person would write it. */
  file: string
  name: string
  fm: Frontmatter
}

/** Something that could shape an answer but was not read: a link (never followed), an unreadable file, a cut-off walk, a front matter shape not understood. */
interface Unread {
  layer: Layer
  file: string
  why: string
}

interface Gathered {
  items: Item[]
  unread: Unread[]
}

/** The front matter keys that can change an answer, per kind of file. */
const WATCHED: Record<Item['kind'], readonly string[]> = {
  skill: ['allowed-tools', 'hooks'], command: ['allowed-tools', 'hooks'], agent: ['permissionMode', 'hooks'],
}

function gather(reader: ReachReader, ctx: ResolveContext): Gathered {
  const out: Gathered = { items: [], unread: [] }
  const roots: { kind: Item['kind']; layer: Layer; abs: string; shown: string; match: (n: string) => boolean }[] = []
  for (const [layer, abs, shown] of [['user', ctx.home, '~'], ['project', ctx.projectRoot, '.']] as const) {
    roots.push({ kind: 'skill', layer, abs: `${abs}/.claude/skills`, shown: `${shown}/.claude/skills`, match: (n) => n === 'SKILL.md' })
    roots.push({ kind: 'command', layer, abs: `${abs}/.claude/commands`, shown: `${shown}/.claude/commands`, match: (n) => n.endsWith('.md') })
    roots.push({ kind: 'agent', layer, abs: `${abs}/.claude/agents`, shown: `${shown}/.claude/agents`, match: (n) => n.endsWith('.md') })
  }
  if (reader.listDir === undefined) {
    out.unread.push({ layer: 'user', file: '~/.claude', why: 'this reader cannot list folders' }, { layer: 'project', file: '.claude', why: 'this reader cannot list folders' })
    return out
  }
  for (const r of roots) {
    const walk = walkFiles(reader, r.abs, r.match)
    for (const b of walk.blocked) out.unread.push({ layer: r.layer, file: esc(`${r.shown}${b.slice(r.abs.length)}`), why: 'a link, an unreadable folder or too deep; links are not followed' })
    if (walk.truncated) out.unread.push({ layer: r.layer, file: esc(r.shown), why: 'too many files' })
    for (const abs of walk.files) {
      const rel = abs.slice(r.abs.length + 1)
      const t = readInsideProject(reader, ctx.projectRoot, abs)
      if (t.state === 'missing') continue
      if (t.state !== 'ok') { out.unread.push({ layer: r.layer, file: esc(`${r.shown}/${rel}`), why: t.state === 'symlink' ? 'a link, not followed' : 'unreadable' }); continue }
      const parts = rel.split('/')
      const name = r.kind === 'skill' ? (parts.length > 1 ? parts[parts.length - 2]! : 'skill') : (parts[parts.length - 1] ?? rel).replace(/\.md$/, '')
      const file = esc(`${r.shown}/${rel}`)
      const fm = parseFrontmatter(t.text)
      if (WATCHED[r.kind].some((k) => (k === 'hooks' ? fm.broken || fm.unclear.includes(k) : !fmKnown(fm, k)))) { out.unread.push({ layer: r.layer, file, why: 'its front matter is written in a form this reader does not understand' }); continue }
      out.items.push({ kind: r.kind, layer: r.layer, file, name: esc(name), fm })
    }
  }
  return out
}

const src = (layer: Layer, file: string, setting: string, value?: string): Source => ({ layer, file, setting, ...(value !== undefined ? { value } : {}) })

/** Short list for a sentence: the first few, then a count. */
const few = (list: readonly string[], n = 4): string => (list.length <= n ? list.join('; ') : `${list.slice(0, n).join('; ')}; and ${list.length - n} more`)

function hooksIn(settings: Record<string, unknown>): string[] {
  const h = asObject(settings['hooks'])
  return HOOK_EVENTS.filter((e) => {
    const v = h[e]
    return Array.isArray(v) ? v.length > 0 : v !== undefined && v !== null && v !== false
  })
}

/** An approving hook event named anywhere in a `hooks` field, in block or flow style. */
const HOOK_WORD = new RegExp(`(^|[^A-Za-z])(${HOOK_EVENTS.join('|')})([^A-Za-z]|$)`)

const PLUGIN_ON = (settings: Record<string, unknown>): boolean => Object.values(asObject(settings['enabledPlugins'])).some((v) => v === true)

export function applyClaudeDepth(
  res: Resolution<ClaudeFacts>, reader: ReachReader, ctx: ResolveContext, layers: ClaudeLayers,
): Resolution<ClaudeFacts & ClaudeDepthFacts> {
  const depth: DepthFact[] = []
  const denies = res.facts.denyRules
  const safer = lookedSafer(denies)
  const effects: Effect[] = []
  const version = res.entry.version.value

  // 2. Hooks that can answer a permission question by themselves.
  const hookSources: Source[] = []
  for (const l of layers) {
    if (l.state !== 'ok') continue
    for (const e of hooksIn(l.settings)) hookSources.push(src(l.layer, l.file, `hooks.${e}`))
  }
  const gathered = gather(reader, ctx)
  const fmHooks = gathered.items.filter((i) => HOOK_WORD.test(i.fm.raw['hooks'] ?? ''))
  for (const i of fmHooks) hookSources.push(src(i.layer, i.file, 'hooks'))
  if (hookSources.length > 0) {
    effects.push({ keys: ALL_KEYS, sources: dedupeSources(hookSources), applies: safer })
    depth.push({
      id: 'permission-hooks',
      text: `A hook that can answer permission questions by itself is set in ${few([...new Set(hookSources.map((s) => s.file ?? ''))])}: answers that rely on a question being asked are not judged.`,
      sources: dedupeSources(hookSources),
    })
  }

  // 3. Skills that pre-approve tools.
  const skillLines: string[] = []
  const skillSources: Source[] = []
  for (const i of gathered.items.filter((x) => x.kind !== 'agent')) {
    const tokens = toolTokens(i.fm.fields['allowed-tools'])
    if (tokens.length === 0) continue
    const names = [...new Set(tokens.map(toolName))]
    const keys = new Set<AxisKey>()
    for (const t of tokens) {
      if (parseRule(t) === null) { for (const k of ALL_KEYS) keys.add(k); continue }
      const reach = ruleReach(t)
      for (const k of ALL_KEYS) if (reach[k] !== 'none') keys.add(k)
    }
    const s = src(i.layer, i.file, 'allowed-tools', names.join(', '))
    skillSources.push(s)
    skillLines.push(`${i.file} (${names.join(', ')})`)
    if (keys.size > 0) effects.push({ keys: [...keys], sources: [s], applies: safer })
  }
  if (skillLines.length > 0) {
    depth.push({
      id: 'skill-tools',
      text: `Skills pre-approve tools while they run, with no question asked: ${few(skillLines)}.`,
      sources: skillSources,
    })
  }
  if (gathered.unread.length > 0) {
    // Anything not read could pre-approve a tool, so every answer that relies on a question being asked is not judged.
    const s = gathered.unread.map((u) => src(u.layer, u.file, 'not read', u.why))
    effects.push({ keys: ALL_KEYS, sources: dedupeSources(s), applies: safer })
    depth.push({
      id: 'skill-tools',
      text: `Skill, command and sub-agent files that could not be read in full: ${few(gathered.unread.map((u) => `${u.file} (${u.why})`))}. What they pre-approve is not judged.`,
      sources: dedupeSources(s),
    })
  }

  // 4. Sub-agent files (home folder and project).
  const agents = gathered.items.filter((i) => i.kind === 'agent')
  const own = agents.flatMap((a) => {
    const raw = a.fm.fields['permissionMode']
    return typeof raw === 'string' && raw.trim() !== '' ? [{ a, mode: raw.trim() }] : Array.isArray(raw) ? [{ a, mode: '(not understood)' }] : []
  })
  if (agents.length > 0) {
    const home = agents.filter((a) => a.layer === 'user').length
    const tools = (a: Item): string => {
      if (!fmKnown(a.fm, 'tools')) return 'not understood'
      const t = toolTokens(a.fm.fields['tools'])
      return t.length === 0 ? 'all tools' : [...new Set(t.map(toolName))].join(', ')
    }
    const modes = own.map(({ a, mode }) => `${a.name} sets its own mode, ${esc(mode)} (tools: ${tools(a)})`)
    depth.push({
      id: 'sub-agents',
      text: `Sub-agent files read: ${agents.length} (${home} in ~/.claude/agents, ${agents.length - home} in .claude/agents)${modes.length > 0 ? `; ${few(modes)}` : ''}.`,
      sources: own.map(({ a, mode }) => src(a.layer, a.file, 'permissionMode', esc(mode))),
    })
  }
  const agentEffects = (parent: string | null): Effect[] => {
    if (parent !== null && PARENT_KEEPS.has(parent)) return []
    const out: Effect[] = []
    for (const { a, mode } of own) {
      const word = MODE_WORD[mode]
      let opens: CellValue | null
      if (word === undefined) opens = 'silent' // a value the docs do not list: not judged
      else if (mode === 'bypassPermissions') opens = atLeast(version, CUT_POINTS.subagentBypassIgnored) === true ? null : 'silent'
      else opens = word
      if (opens === null) continue
      const above = openness(opens)
      out.push({
        keys: ALL_KEYS,
        sources: [src(a.layer, a.file, 'permissionMode', esc(mode))],
        applies: (c) => c.judged && openness(c.value!) < above && !denyBacked(c, denies),
      })
    }
    return out
  }

  // 5. Settings that skip prompts.
  const denyInstead = layers.find((l) => l.state === 'ok' && (l.layer === 'user' || l.layer === 'managed') && asObject(l.settings['permissions'])['denyInsteadOfPrompting'] === true)
  if (denyInstead) {
    const s = src(denyInstead.layer, denyInstead.file, 'permissions.denyInsteadOfPrompting', 'true')
    effects.push({ keys: ALL_KEYS, sources: [s], applies: (c) => c.judged && c.value === 'asks' })
    depth.push({ id: 'unattended', text: 'permissions.denyInsteadOfPrompting is on: a call that would ask is refused (or answered by a hook), so "asks" is not judged.', sources: [s] })
  }

  // 6. Plugins.
  const withPlugins = layers.filter((l) => l.state === 'ok' && PLUGIN_ON(l.settings))
  const pluginsEnabled = withPlugins.length > 0
  const projectPluginsEnabled = withPlugins.some((l) => l.layer === 'project' || l.layer === 'project-local')
  if (pluginsEnabled) {
    depth.push({
      id: 'plugins',
      text: 'A plugin is turned on in the settings: the hooks and tool servers it brings are not read.',
      sources: withPlugins.map((l) => src(l.layer, l.file, 'enabledPlugins')),
    })
  }

  // Apply, entry and every alternative case.
  const axesFor = (axes: Axes, parent: string | null): Axes => applyEffects(axes, [...effects, ...agentEffects(parent)])
  const entryAxes = axesFor(res.entry.axes, res.entry.mode.value)
  const alternativeAxes = res.facts.alternativeAxes.map((a) => ({ ...a, axes: axesFor(a.axes, a.value) }))

  // 5. Unattended runs: "asks" assumes a person is there.
  const asks = [entryAxes, ...alternativeAxes.map((a) => a.axes)].some((ax) => ALL_KEYS.some((k) => ax[k].judged && ax[k].value === 'asks'))
  if (asks) {
    depth.push({
      id: 'unattended',
      text: '"asks" assumes a person is there. In an unattended run (claude -p, a scheduled job) nobody answers: a call that needs approval is refused unless a hook or a permission tool approves it, and a project\'s hooks and tool servers load without a trust prompt. Launch flags are not on disk.',
      sources: [],
    })
  }

  const texts = depth.map((d) => scrubSecretShapes(d.text))
  return {
    entry: { ...res.entry, axes: entryAxes },
    facts: {
      ...res.facts,
      alternativeAxes,
      notes: [...res.facts.notes, ...texts],
      depth: depth.map((d, i) => ({ ...d, text: texts[i]! })),
      pluginsEnabled,
      projectPluginsEnabled,
    },
  }
}
