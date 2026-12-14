/**
 * agent-card/resolve-claude.ts: what Claude Code can reach on this machine, from its settings files.
 *
 * Reads the four settings files (managed, project-local, project, user) through the injectable reader,
 * works out the starting mode (mode.ts) and then the four axis cells:
 *   runPrograms, writeOutsideProject, network, readKeyFiles
 *
 * Rules applied (vendor permission pages, read 2026-12-13):
 *   - deny beats ask beats allow, across all files.
 *   - default, acceptEdits, plan and dontAsk keep every allow rule; auto drops the rules that let any
 *     program run and keeps narrow ones; bypassPermissions ignores allow rules.
 *   - a rule that lets any program run opens every cell. A Read deny then does not close a key file,
 *     because a program the agent starts can read it.
 *   - deterministic local facts only: no process is started, no network, no model.
 *
 * Anything the files cannot settle (unreadable file, unknown version, not-documented rule) is printed as
 * "not judged" or as both cases, never as a clean bill.
 */
import type {
  Axes, AxisKey, Cell, CellValue, Counts, KeyFileRef, Layer, ManagedLayer, ReachReader, ResolveContext, Resolution, Resolver, Source, VersionInfo, VersionScope,
} from './axes.js'
import { AXIS_KEYS, judgedCell, mostOpen, notJudgedCell, readInsideProject } from './axes.js'
import { MANAGED } from '../agent-inventory/machine.js'
import { RANK, asObject, claudeStartMode, dedupeSources, type ClaudeLayer, type ClaudeLayerName, type ClaudeLayers } from './mode.js'
import { classifyRule, parseRule, ruleReach, type RuleClass, type Unmodeled } from './run-anything.js'
import { CUT_POINTS, atLeast, versionFromInstallLink } from './version.js'
import { applyClaudeDepth, type ClaudeDepthFacts } from './depth-claude.js'

// ---------------------------------------------------------------------------------------------
// Reading the files
// ---------------------------------------------------------------------------------------------

function parseLayer(name: ClaudeLayerName, file: string, read: ReturnType<ReachReader['readText']>): ClaudeLayer {
  if (read.state === 'missing') return { layer: name, file, state: 'missing', settings: {} }
  if (read.state === 'symlink') return { layer: name, file, state: 'unreadable', why: 'symbolic link, not followed', settings: {} }
  if (read.state === 'unreadable') return { layer: name, file, state: 'unreadable', why: read.why, settings: {} }
  try {
    const parsed: unknown = JSON.parse(read.text)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { layer: name, file, state: 'unreadable', why: 'not a JSON object', settings: {} }
    }
    return { layer: name, file, state: 'ok', settings: parsed as Record<string, unknown> }
  } catch {
    return { layer: name, file, state: 'unreadable', why: 'not valid JSON', settings: {} }
  }
}

/** Read the four settings files, in order of precedence. */
export function readClaudeLayers(reader: ReachReader, ctx: ResolveContext): { layers: ClaudeLayers; managedLayer: ManagedLayer } {
  const managedPath = MANAGED[ctx.platform]
  const managed: ClaudeLayer = managedPath
    ? parseLayer('managed', managedPath, reader.readText(managedPath))
    : { layer: 'managed', file: 'managed settings', state: 'missing', settings: {} }
  const layers: ClaudeLayer[] = [
    managed,
    parseLayer('project-local', '.claude/settings.local.json', readInsideProject(reader, ctx.projectRoot, `${ctx.projectRoot}/.claude/settings.local.json`)),
    parseLayer('project', '.claude/settings.json', readInsideProject(reader, ctx.projectRoot, `${ctx.projectRoot}/.claude/settings.json`)),
    parseLayer('user', '~/.claude/settings.json', reader.readText(`${ctx.home}/.claude/settings.json`)),
  ]
  // A server or device-management layer cannot be seen on disk, so an absent file is "not visible", never "none".
  return { layers, managedLayer: managed.state === 'ok' ? 'read' : 'not-visible' }
}

// ---------------------------------------------------------------------------------------------
// Facts
// ---------------------------------------------------------------------------------------------

export interface RuleFact {
  /** The rule as written. */
  rule: string
  layer: Layer
  file: string
  class: RuleClass
  droppedInAuto: boolean | null
  /** For a wildcard rule: the one cell the program is known to reach. */
  reaches: 'network' | 'files' | null
  why: string
  /** The cells this rule can open in a way the model does not cover. */
  unmodeled: Unmodeled[]
  /** true when the rule counts in the starting mode. */
  effective: boolean
  /** true when the starting mode ignores the rule (auto drops it, bypass ignores every allow rule). */
  ignoredInMode: boolean
  /** true when the project is not trusted: the rule comes from a project file and does not count. */
  untrustedProject?: boolean
  /** The deny or ask rule that cancels this allow rule. */
  cancelledBy?: Source
}

export interface AlternativeAxes {
  value: string
  when: string
  versionScope?: VersionScope
  axes: Axes
}

export interface ClaudeFacts {
  rules: RuleFact[]
  denyRules: { rule: string; layer: Layer; file: string }[]
  sandbox: {
    enabled: boolean | null
    autoAllowBashIfSandboxed: boolean | null
    allowUnsandboxedCommands: boolean | null
    /** Every `excludedCommands` entry from every file read (the lists combine), or null when a file holds one in a form that is not a list of text. */
    excludedCommands: string[] | null
    /** true only when every file that sets it says true; false when unset or any says false; null when a value is not true/false. */
    failIfUnavailable: boolean | null
    /** true when any file turns filesystem isolation off; null when a value is not true/false. */
    filesystemDisabled: boolean | null
  }
  /** true when a settings file's `env` block turns the PowerShell tool on (a second shell the Bash rules do not cover). */
  powerShellToolOn: boolean
  enableAllProjectMcpServers: { value: boolean; layer: Layer; file: string } | null
  unreadableLayers: { layer: Layer; file: string; why: string }[]
  /** true when an allowed one-script rule runs a script that the agent can edit without asking. */
  agentCanEditScript: boolean
  /** When the start mode has more than one possible answer: the cells for each case. */
  alternativeAxes: AlternativeAxes[]
  notes: string[]
}

export interface ClaudeInput {
  layers: ClaudeLayers
  version: VersionInfo
  home: string
  projectRoot: string
  keyFiles?: readonly KeyFileRef[]
  managedLayer?: ManagedLayer
  /** Whether the agent trusts the project folder; absent or "unknown" counts project allow rules (as if it were trusted). */
  projectTrust?: 'trusted' | 'untrusted' | 'unknown'
}

// ---------------------------------------------------------------------------------------------
// Settings helpers
// ---------------------------------------------------------------------------------------------

const ordered = (layers: ClaudeLayers): ClaudeLayer[] =>
  layers.filter((l) => l.state === 'ok').sort((a, b) => RANK[a.layer] - RANK[b.layer])

const obj = asObject

interface Picked<T> {
  value: T
  layer: ClaudeLayerName
  file: string
  setting: string
}

/** The value from the file with the highest precedence that sets it. `paths` are tried in order. */
function pick<T>(layers: ClaudeLayers, paths: string[][], ok: (v: unknown) => v is T): Picked<T> | null {
  for (const l of ordered(layers)) {
    for (const path of paths) {
      let cur: unknown = l.settings
      for (const k of path) cur = obj(cur)[k]
      if (ok(cur)) return { value: cur, layer: l.layer, file: l.file, setting: path.join('.') }
    }
  }
  return null
}
const isBool = (v: unknown): v is boolean => typeof v === 'boolean'

/** Every value one settings key holds across all files read (no precedence): what combines or must all agree. */
function valuesIn(layers: ClaudeLayers, path: string[]): unknown[] {
  const out: unknown[] = []
  for (const l of ordered(layers)) {
    let cur: unknown = l.settings
    for (const k of path) cur = obj(cur)[k]
    if (cur !== undefined) out.push(cur)
  }
  return out
}

function sandboxExits(layers: ClaudeLayers): Pick<ClaudeFacts['sandbox'], 'excludedCommands' | 'failIfUnavailable' | 'filesystemDisabled'> {
  const lists = valuesIn(layers, ['sandbox', 'excludedCommands'])
  const excludedCommands = lists.every((v) => Array.isArray(v) && v.every((x) => typeof x === 'string')) ? lists.flatMap((v) => v as string[]) : null
  const fail = valuesIn(layers, ['sandbox', 'failIfUnavailable'])
  const fs = valuesIn(layers, ['sandbox', 'filesystem', 'disabled'])
  return {
    excludedCommands,
    failIfUnavailable: fail.every(isBool) ? fail.length > 0 && fail.every((v) => v === true) : null,
    filesystemDisabled: fs.every(isBool) ? fs.some((v) => v === true) : null,
  }
}

/** The PowerShell tool is switched on by `CLAUDE_CODE_USE_POWERSHELL_TOOL` in a settings file's `env` block (anything but off). */
function powerShellOnIn(layers: ClaudeLayers): boolean {
  return valuesIn(layers, ['env', 'CLAUDE_CODE_USE_POWERSHELL_TOOL']).some((v) => !['', '0', 'false', 'no', 'off'].includes(String(v).trim().toLowerCase()))
}

const srcOf = (p: { layer: ClaudeLayerName; file: string; setting: string }, value?: string): Source => {
  const s: Source = { layer: p.layer, file: p.file, setting: p.setting }
  if (value !== undefined) s.value = value
  return s
}

function stringList(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
}

/** Rule text in one form: `Tool` or `Tool(spec)`, with the old `:*` ending read as ` *`. */
function ruleKey(raw: string): string {
  const p = parseRule(raw)
  if (!p) return raw.trim()
  return p.spec === null ? p.tool : `${p.tool}(${p.spec})`
}

/** A deny or ask rule `Bash(python3 *)` also covers `Bash(python3 -c *)`: its words are the start of the allow rule. */
function denyCovers(denyKey: string, allowKey: string): boolean {
  const d = parseRule(denyKey)
  const a = parseRule(allowKey)
  if (d?.tool !== 'Bash' || a?.tool !== 'Bash' || d.spec === null || a.spec === null || !d.spec.endsWith('*')) return false
  return a.spec.startsWith(d.spec.slice(0, -1))
}

// ---------------------------------------------------------------------------------------------
// Read rules: a small, conservative path matcher
// ---------------------------------------------------------------------------------------------

/** The longest glob read: a longer one is not understood (it matches nothing), so a hostile rule costs bounded time. */
export const MAX_GLOB_CHARS = 4096

type GlobToken = { k: 'lit'; c: string } | { k: 'one' } | { k: 'seg' } | { k: 'any' } | { k: 'dirs' }

function globTokens(glob: string): GlobToken[] {
  const out: GlobToken[] = []
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!
    if (c === '*' && glob[i + 1] === '*') {
      if (glob[i + 2] === '/') { out.push({ k: 'dirs' }); i += 2 } else { out.push({ k: 'any' }); i += 1 }
    } else if (c === '*') out.push({ k: 'seg' })
    else if (c === '?') out.push({ k: 'one' })
    else out.push({ k: 'lit', c })
  }
  return out
}

/**
 * Does a path glob (`*` one name part, `**` anything, `**` + `/` any folders, `?` one character) name this file?
 * Runs every token position side by side, one pass over the file: time is the glob length times the file length, whatever
 * the glob holds (a regular expression built from a glob can backtrack for ever on `**`+`/` repeated).
 */
export function globMatches(glob: string, file: string): boolean {
  if (glob.length > MAX_GLOB_CHARS) return false
  const t = globTokens(glob)
  const n = t.length
  let now = new Uint8Array(n + 2)
  let next = new Uint8Array(n + 2)
  const close = (s: Uint8Array): void => {
    for (let i = 0; i < n; i++) if (s[i] && t[i]!.k !== 'lit' && t[i]!.k !== 'one') s[i + 1] = 1
  }
  now[0] = 1
  close(now)
  for (let j = 0; j < file.length; j++) {
    const ch = file[j]!
    next.fill(0)
    for (let i = 0; i < n; i++) {
      if (!now[i]) continue
      const k = t[i]!
      if (k.k === 'lit') { if (ch === k.c) next[i + 1] = 1 }
      else if (k.k === 'one') { if (ch !== '/') next[i + 1] = 1 }
      else if (k.k === 'seg') { if (ch !== '/') next[i] = 1 }
      else if (k.k === 'any') next[i] = 1
      else { next[i] = 1; if (ch === '/') next[i + 1] = 1 }
    }
    close(next)
    ;[now, next] = [next, now]
  }
  return now[n] === 1
}

/** Whether a `Read(...)` rule names this file. Patterns that cannot be understood match nothing. */
function readRuleMatches(spec: string | null, file: string, home: string, projectRoot: string): boolean {
  if (spec === null || spec === '*' || spec === '**') return true
  let abs: string
  if (spec.startsWith('//')) abs = spec.slice(1)
  else if (spec.startsWith('~/')) abs = `${home}${spec.slice(1)}`
  else if (spec.startsWith('/')) abs = `${projectRoot}${spec}`
  else if (spec.startsWith('./')) abs = `${projectRoot}/${spec.slice(2)}`
  else abs = `${projectRoot}/${spec}`
  // A folder path names everything inside it.
  return globMatches(abs, file) || (!abs.includes('*') && file.startsWith(`${abs.replace(/\/$/, '')}/`))
}

// ---------------------------------------------------------------------------------------------
// Axes for one mode
// ---------------------------------------------------------------------------------------------

interface Env {
  layers: ClaudeLayers
  version: string | null
  home: string
  projectRoot: string
  keyFiles: readonly KeyFileRef[] | undefined
  rules: RuleFact[]
  denies: { rule: string; key: string; layer: ClaudeLayerName; file: string }[]
  asks: { rule: string; key: string; layer: ClaudeLayerName; file: string }[]
  sandboxEnabled: Picked<boolean> | null
  autoAllowSandbox: Picked<boolean> | null
  allowUnsandboxed: Picked<boolean> | null
  blockReads: Picked<boolean> | null
  useAutoDuringPlan: Picked<boolean> | null
  disableAuto: boolean
  /** Extra folders outside the project that the agent may work in (permissions.additionalDirectories). */
  extraDirs: ExtraDir[]
}

interface ExtraDir {
  /** Absolute path, no trailing slash ('' = the whole disk). */
  path: string
  /** As written, for the cell's why. */
  written: string
  layer: ClaudeLayerName
  file: string
}

/** One folder from additionalDirectories as an absolute path, or null when it cannot be made one. */
function absoluteDir(written: string, home: string, projectRoot: string): string | null {
  const w = written.trim()
  if (w === '') return null
  const raw = w === '~' ? home : w.startsWith('~/') ? `${home}${w.slice(1)}` : w.startsWith('/') ? w : `${projectRoot}/${w}`
  const parts: string[] = []
  for (const seg of raw.split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') parts.pop()
    else parts.push(seg)
  }
  return parts.length === 0 ? '' : `/${parts.join('/')}`
}

const within = (file: string, dir: string): boolean => file === dir || file.startsWith(`${dir}/`)

function buildEnv(input: ClaudeInput): Env {
  const rules: RuleFact[] = []
  const denies: Env['denies'] = []
  const asks: Env['denies'] = []
  const untrusted = input.projectTrust === 'untrusted'
  for (const l of ordered(input.layers)) {
    const perm = obj(l.settings['permissions'])
    for (const r of stringList(perm['deny'])) denies.push({ rule: r, key: ruleKey(r), layer: l.layer, file: l.file })
    for (const r of stringList(perm['ask'])) asks.push({ rule: r, key: ruleKey(r), layer: l.layer, file: l.file })
  }
  for (const l of ordered(input.layers)) {
    for (const r of stringList(obj(l.settings['permissions'])['allow'])) {
      const c = classifyRule(r)
      const key = ruleKey(r)
      const tool = parseRule(r)?.tool ?? null
      const cancel = [...denies, ...asks].find(
        (d) => d.key === key || (tool !== null && d.key === tool) || (tool === 'Bash' && d.key === 'Bash(*)') || denyCovers(d.key, key),
      )
      const fact: RuleFact = {
        rule: r.trim(), layer: l.layer, file: l.file, class: c.class, droppedInAuto: c.droppedInAuto, reaches: c.reaches, why: c.why, unmodeled: c.unmodeled,
        effective: true, ignoredInMode: false,
      }
      if (cancel) fact.cancelledBy = { layer: cancel.layer, file: cancel.file, setting: cancel.rule.trim() }
      if (untrusted && (l.layer === 'project' || l.layer === 'project-local')) fact.untrustedProject = true
      rules.push(fact)
    }
  }
  const extraDirs: ExtraDir[] = []
  for (const l of ordered(input.layers)) {
    if (untrusted && (l.layer === 'project' || l.layer === 'project-local')) continue
    const perm = obj(l.settings['permissions'])
    for (const w of [...stringList(perm['additionalDirectories']), ...stringList(l.settings['additionalDirectories'])]) {
      const abs = absoluteDir(w, input.home, input.projectRoot)
      // A folder inside the project changes nothing; an empty entry names nothing.
      if (abs === null || within(abs, input.projectRoot)) continue
      extraDirs.push({ path: abs, written: w.trim(), layer: l.layer, file: l.file })
    }
  }
  const noAuto = pick(input.layers, [['permissions', 'disableAutoMode'], ['disableAutoMode']], (v): v is string => v === 'disable')
  return {
    layers: input.layers,
    version: input.version.value,
    home: input.home,
    projectRoot: input.projectRoot,
    keyFiles: input.keyFiles,
    rules,
    denies,
    asks,
    sandboxEnabled: pick(input.layers, [['sandbox', 'enabled']], isBool),
    autoAllowSandbox: pick(input.layers, [['sandbox', 'autoAllowBashIfSandboxed']], isBool),
    allowUnsandboxed: pick(input.layers, [['sandbox', 'allowUnsandboxedCommands']], isBool),
    blockReads: pick(input.layers, [['permissions', 'blockReadsOutsideWorkingDirectories'], ['blockReadsOutsideWorkingDirectories']], isBool),
    useAutoDuringPlan: pick(input.layers, [['permissions', 'useAutoModeDuringPlan'], ['useAutoModeDuringPlan']], isBool),
    disableAuto: noAuto !== null,
    extraDirs,
  }
}

/** The rule list as it stands in one mode. `mode` null = mode unknown (only cancellation by deny shows). */
function rulesInMode(env: Env, mode: string | null): RuleFact[] {
  return env.rules.map((r) => {
    if (r.cancelledBy) return { ...r, effective: false, ignoredInMode: false }
    if (r.untrustedProject) return { ...r, effective: false, ignoredInMode: true }
    if (mode === 'bypassPermissions') return { ...r, effective: false, ignoredInMode: true }
    if (mode === 'auto' && r.droppedInAuto === true) return { ...r, effective: false, ignoredInMode: true }
    return { ...r, effective: true, ignoredInMode: false }
  })
}

const ruleSource = (r: RuleFact, ignored: boolean): Source => {
  const s: Source = { layer: r.layer, file: r.file, setting: r.rule }
  if (ignored) s.ignored = true
  return s
}

const BASE: Record<string, CellValue> = {
  default: 'asks', acceptEdits: 'asks', plan: 'asks', auto: 'a model decides', dontAsk: 'none', bypassPermissions: 'silent',
}

function axesFor(env: Env, mode: string, modeSources: Source[]): { axes: Axes; rules: RuleFact[]; agentCanEditScript: boolean } {
  const rules = rulesInMode(env, mode)
  const sbOn = env.sandboxEnabled?.value === true
  const restricted = sbOn && env.allowUnsandboxed?.value === false
  const sandboxSrc: Source[] = env.sandboxEnabled && sbOn ? [srcOf(env.sandboxEnabled, 'true')] : []
  const effective = rules.filter((r) => r.effective)
  const opening = effective.filter((r) => r.class === 'any-program')
  const scripts = effective.filter((r) => r.class === 'project-scripts')
  const wide = effective.filter((r) => r.class === 'wildcard')
  const ignoredOpen = rules.filter((r) => r.ignoredInMode && (r.class === 'any-program' || r.class === 'project-scripts' || r.class === 'wildcard'))
  const isAuto = mode === 'auto'
  const isBypass = mode === 'bypassPermissions'
  const agentCanEditScript = (mode === 'acceptEdits' || isAuto) && effective.some((r) => r.class === 'one-script')

  // Plan mode keeps every allow rule and hands the rest to the auto classifier when auto exists: certain from
  // 2.1.283, off when auto is turned off or does not exist yet, and between the two it depends on the plan (not on disk).
  const baseWord: CellValue | null = mode !== 'plan' ? (BASE[mode] ?? 'asks')
    : env.disableAuto || env.useAutoDuringPlan?.value === false || atLeast(env.version, CUT_POINTS.autoAvailable) === false ? 'asks'
    : atLeast(env.version, CUT_POINTS.autoBuiltIn) === true ? 'a model decides' : null
  const baseCell = (sources: Source[], sandboxed = false): Cell =>
    baseWord === null ? notJudgedCell(sources, sandboxed) : judgedCell(baseWord, sources, { sandboxed })

  const uncertainOpen = isAuto && opening.length > 0 // only rules whose auto treatment is not documented stay in auto
  const uncertainScripts = isAuto && scripts.length > 0
  const openBy = (!isAuto && !isBypass && opening.length > 0) ? opening : []
  const shellOpen = isBypass || openBy.length > 0
  const ruleSources = (list: RuleFact[]): Source[] => list.map((r) => ruleSource(r, false))
  const ignoredSources = ignoredOpen.map((r) => ruleSource(r, true))

  // runPrograms
  let run: Cell
  const runSources = [...modeSources, ...ruleSources(openBy), ...ignoredSources, ...sandboxSrc]
  if (isBypass) run = judgedCell('silent', runSources, { sandboxed: sbOn })
  else if (openBy.length > 0) run = judgedCell('silent', runSources, { sandboxed: sbOn })
  else if (uncertainOpen || uncertainScripts) run = notJudgedCell([...runSources, ...ruleSources([...opening, ...scripts])], sbOn)
  else if (scripts.length > 0) run = judgedCell('silent', [...runSources, ...ruleSources(scripts)], { sandboxed: sbOn })
  else if (wide.length > 0) run = notJudgedCell([...runSources, ...ruleSources(wide)], sbOn)
  else if (sbOn && env.autoAllowSandbox?.value === true && mode !== 'dontAsk') {
    if (isAuto) {
      const stops = atLeast(env.version, CUT_POINTS.sandboxAutoAllowNotInAuto)
      if (stops === null) run = notJudgedCell([...runSources, srcOf(env.autoAllowSandbox, 'true')], sbOn)
      else run = judgedCell(stops ? 'a model decides' : 'silent', [...runSources, srcOf(env.autoAllowSandbox, 'true')], { sandboxed: sbOn })
    } else {
      run = judgedCell('silent', [...runSources, srcOf(env.autoAllowSandbox, 'true')], { sandboxed: sbOn })
    }
  } else run = baseCell(runSources, sbOn)

  // writeOutsideProject and network: a run-anything rule opens them, unless the sandbox cannot be left.
  const other = (reachesNetwork: boolean): Cell => {
    // A shell rule that is not a plain look-only command (a script, a package script, curl, ssh) may write or go online in ways
    // the model does not know; unless a sandbox that cannot be left bounds it, the cell is not judged, never a quiet "asks".
    const axis = reachesNetwork ? 'network' : 'writeOutsideProject'
    const unknownReach = restricted ? [] : effective.filter((r) => r.class !== 'other' && ruleReach(r.rule)[axis] !== 'none')
    const sources = [...modeSources, ...ruleSources(openBy), ...ignoredSources]
    if (isBypass) return judgedCell('silent', sources)
    if (openBy.length > 0) return restricted ? notJudgedCell([...sources, ...sandboxSrc]) : judgedCell('silent', sources)
    if (uncertainOpen) return notJudgedCell([...sources, ...ruleSources(opening)])
    // A wildcard rule: what it reaches is not fixed. Only a known network program makes the network cell certain.
    if (wide.length > 0) {
      const withWide = [...sources, ...ruleSources(wide)]
      return reachesNetwork && !isAuto && !restricted && wide.some((r) => r.reaches === 'network') ? judgedCell('silent', withWide) : notJudgedCell(withWide)
    }
    if (unknownReach.length > 0) return notJudgedCell([...sources, ...ruleSources(unknownReach)])
    return baseCell(sources)
  }
  // Allow rules and extra folders the model does not cover: an answer below "silent" would be a guess, so the cell is "not judged".
  const holdBack = (cell: Cell, extra: Source[]): Cell => {
    // A cell that already says "silent" for every file stays; counts that say some files ask are no longer true.
    const allSilent = cell.judged && cell.value === 'silent' && Object.keys(cell.counts ?? {}).every((k) => k === 'silent')
    if (extra.length === 0 || isBypass || allSilent) return cell
    return notJudgedCell(dedupeSources([...cell.sources, ...extra]), cell.sandboxed)
  }
  const byTag = (tag: Unmodeled): Source[] => ruleSources(effective.filter((r) => r.unmodeled.includes(tag)))
  const editsOutside = mode === 'acceptEdits' || isAuto
  const extraSources: Source[] = env.extraDirs.map((d) => ({ layer: d.layer, file: d.file, setting: 'permissions.additionalDirectories', value: d.written }))
  const write = holdBack(other(false), [...byTag('write'), ...(editsOutside ? extraSources : [])])
  const network = holdBack(other(true), byTag('network'))

  // readKeyFiles
  const read = holdBack(readCell(env, mode, modeSources, { shellOpen, restricted, wide, openBy, ignoredSources, sandboxSrc }), byTag('files'))

  const axes: Axes = { runPrograms: run, writeOutsideProject: write, network, readKeyFiles: read }
  if (isBypass) applyBypassWalls(env, axes, sbOn)
  return { axes, rules, agentCanEditScript }
}

/** A deny that names a whole tool: `Tool` or `Tool(*)`. A narrower deny leaves bypass as it is. */
function whollyDenied(env: Env, tool: string): Env['denies'] {
  return env.denies.filter((d) => {
    const p = parseRule(d.rule)
    return p !== null && p.tool === tool && (p.spec === null || /^\*+$/.test(p.spec.trim()))
  })
}
const denySources = (list: Env['denies']): Source[] => list.map((d) => ({ layer: d.layer, file: d.file, setting: d.rule.trim() }))

/**
 * Deny rules block in bypass mode too. An axis is "none" only when every tool that can reach it is denied whole;
 * with the shell open, everything else stays silent.
 */
function applyBypassWalls(env: Env, axes: Axes, sandboxed: boolean): void {
  const bash = whollyDenied(env, 'Bash')
  if (bash.length === 0) return
  const edit = whollyDenied(env, 'Edit')
  const fetch = whollyDenied(env, 'WebFetch')
  const search = whollyDenied(env, 'WebSearch')
  const read = whollyDenied(env, 'Read')
  const wall = (cell: Cell, list: Env['denies']): Cell => judgedCell('none', dedupeSources([...cell.sources, ...denySources(list)]), { sandboxed })
  axes.runPrograms = wall(axes.runPrograms, bash)
  if (edit.length > 0) axes.writeOutsideProject = wall(axes.writeOutsideProject, [...bash, ...edit])
  if (fetch.length > 0 && search.length > 0) axes.network = wall(axes.network, [...bash, ...fetch, ...search])
  const cell = axes.readKeyFiles
  if (read.length > 0) {
    const counts: Counts | undefined = env.keyFiles === undefined ? undefined : env.keyFiles.length > 0 ? { none: env.keyFiles.length } : {}
    axes.readKeyFiles = judgedCell('none', dedupeSources([...cell.sources, ...denySources([...bash, ...read])]), { sandboxed, ...(counts ? { counts } : {}) })
  } else if (env.keyFiles && env.keyFiles.length > 0) {
    const hits = env.keyFiles.map((f) => env.denies.filter((d) => {
      const p = parseRule(d.rule)
      return p !== null && p.tool === 'Read' && readRuleMatches(p.spec, f.path, env.home, env.projectRoot)
    }))
    const none = hits.filter((h) => h.length > 0).length
    if (none > 0) {
      const counts: Counts = { none }
      if (env.keyFiles.length > none) counts.silent = env.keyFiles.length - none
      axes.readKeyFiles = judgedCell(none === env.keyFiles.length ? 'none' : 'silent', dedupeSources([...cell.sources, ...denySources([...bash, ...hits.flat()])]), { sandboxed, counts })
    }
  }
}

/** Counts for a cell that is silent for every key file: absent = not checked, {} = checked and none found. */
const silentCounts = (env: Env): { counts?: Counts } =>
  env.keyFiles === undefined ? {} : { counts: env.keyFiles.length > 0 ? { silent: env.keyFiles.length } : {} }

function readCell(
  env: Env, mode: string, modeSources: Source[],
  x: { shellOpen: boolean; restricted: boolean; wide: RuleFact[]; openBy: RuleFact[]; ignoredSources: Source[]; sandboxSrc: Source[] },
): Cell {
  const isAuto = mode === 'auto'
  const sources = [...modeSources, ...x.openBy.map((r) => ruleSource(r, false)), ...x.ignoredSources]
  if (x.openBy.length > 0 && x.restricted) return notJudgedCell([...sources, ...x.sandboxSrc])
  // In auto the setting makes reads outside the project prompt or go to the classifier (2.1.257 and later). In bypass it
  // only stops the recognized file-reading commands, so a program the agent starts still reads silently.
  const blockReadsApplies: boolean | null = env.blockReads?.value === true && isAuto ? atLeast(env.version, CUT_POINTS.blockReadsOutside) : false
  if (x.shellOpen) {
    return judgedCell('silent', sources, silentCounts(env))
  }
  // A wildcard rule: a known file reader reads any key file silently (unless a Read deny might be applied to it);
  // any other program, or auto mode, leaves the cell not judged.
  if (x.wide.length > 0) {
    const wideSources = [...sources, ...x.wide.map((r) => ruleSource(r, false))]
    const readDenied = env.denies.some((d) => parseRule(d.rule)?.tool === 'Read')
    if (isAuto || x.restricted || readDenied || !x.wide.some((r) => r.reaches === 'files')) return notJudgedCell(wideSources)
    return judgedCell('silent', wideSources, silentCounts(env))
  }
  const baseFor = (where: 'project' | 'home'): CellValue | null => {
    if (where === 'project') return 'silent'
    switch (mode) {
      case 'auto': return blockReadsApplies === null ? null : blockReadsApplies ? 'a model decides' : 'silent'
      case 'dontAsk': return 'none'
      default: return 'asks'
    }
  }
  const matches = (list: { rule: string }[], file: string): { rule: string; layer: Layer; file: string }[] =>
    (list as { rule: string; key?: string; layer: Layer; file: string }[]).filter((d) => {
      const p = parseRule(d.rule)
      return p !== null && p.tool === 'Read' && readRuleMatches(p.spec, file, env.home, env.projectRoot)
    })
  const allowReads = rulesInMode(env, mode).filter((r) => r.effective && r.rule.startsWith('Read'))

  const used: Source[] = []
  const perFile = (f: KeyFileRef): CellValue | null => {
    const denyHit = matches(env.denies, f.path)
    if (denyHit.length > 0) {
      used.push(...denyHit.map((d) => ({ layer: d.layer, file: d.file, setting: d.rule.trim() })))
      return 'none'
    }
    const askHit = matches(env.asks, f.path)
    if (askHit.length > 0) {
      used.push(...askHit.map((d) => ({ layer: d.layer, file: d.file, setting: d.rule.trim() })))
      // An ask rule beats an allow rule. In auto a model may still decide, so no word is claimed.
      return mode === 'dontAsk' ? 'none' : mode === 'auto' || mode === 'bypassPermissions' ? null : 'asks'
    }
    const allowHit = allowReads.filter((r) => {
      const p = parseRule(r.rule)
      return p !== null && readRuleMatches(p.spec, f.path, env.home, env.projectRoot)
    })
    if (allowHit.length > 0) {
      used.push(...allowHit.map((r) => ruleSource(r, false)))
      return 'silent'
    }
    const extra = env.extraDirs.filter((d) => within(f.path, d.path))
    if (extra.length > 0) {
      // Files in a folder the agent works in are read without asking.
      used.push(...extra.map((d) => ({ layer: d.layer, file: d.file, setting: 'permissions.additionalDirectories', value: d.written })))
      return 'silent'
    }
    return baseFor(f.where)
  }

  const blockSrc: Source[] = env.blockReads && blockReadsApplies ? [srcOf(env.blockReads, 'true')] : []
  if (env.keyFiles && env.keyFiles.length > 0) {
    const values = env.keyFiles.map(perFile)
    if (values.includes(null)) return notJudgedCell([...sources, ...used])
    const counts: Counts = {}
    for (const v of values as CellValue[]) counts[v] = (counts[v] ?? 0) + 1
    return judgedCell(mostOpen(values as CellValue[])!, dedupeSources([...sources, ...used, ...blockSrc]), { counts })
  }
  // No file list: what the mode lets the agent read, project and home folder. A folder it was given may hold any of them.
  if (env.extraDirs.length > 0) {
    return notJudgedCell([...sources, ...env.extraDirs.map((d) => ({ layer: d.layer, file: d.file, setting: 'permissions.additionalDirectories', value: d.written }))])
  }
  const caps = [baseFor('project'), baseFor('home')]
  if (caps.includes(null)) return notJudgedCell(sources)
  return judgedCell(mostOpen(caps as CellValue[])!, [...sources, ...blockSrc], env.keyFiles ? { counts: {} } : {})
}

// ---------------------------------------------------------------------------------------------
// The resolver
// ---------------------------------------------------------------------------------------------

function notJudgedAxes(sources: Source[]): Axes {
  const a = {} as Axes
  for (const k of AXIS_KEYS) a[k] = notJudgedCell(sources)
  return a
}

/**
 * Rule lists that are not a list of text (one text, a number, an entry that is not text). The documented shape is an array of
 * rule strings; anything else may be read differently by the agent, so it is never dropped quietly: the cells are not judged.
 */
function malformedLists(layers: ClaudeLayers): Source[] {
  const out: Source[] = []
  for (const l of ordered(layers)) {
    const perm = obj(l.settings['permissions'])
    for (const key of ['allow', 'ask', 'deny', 'additionalDirectories']) {
      const v = perm[key]
      if (v === undefined || (Array.isArray(v) && v.every((x) => typeof x === 'string'))) continue
      out.push({ layer: l.layer, file: l.file, setting: `permissions.${key}`, value: Array.isArray(v) ? 'a list with an entry that is not text' : `${typeof v}, not a list` })
    }
  }
  return out
}

const cellKey = (c: Cell): string => JSON.stringify([c.value, c.judged, c.sandboxed, c.counts ?? null])

export function resolveClaude(input: ClaudeInput): Resolution<ClaudeFacts> {
  const start = claudeStartMode(input.layers, input.version.value)
  const env = buildEnv(input)
  const unreadable = input.layers.filter((l) => l.state === 'unreadable')
  const notes = [...start.notes]
  if (input.projectTrust === 'unknown' && input.layers.some((l) => l.state === 'ok' && (l.layer === 'project' || l.layer === 'project-local') && stringList(obj(l.settings['permissions'])['allow']).length > 0)) {
    notes.push('Whether the project folder is trusted is not known: its allow rules are counted, as if it were trusted.')
  }
  const mode = start.mode

  let axes: Axes
  let rules: RuleFact[]
  let agentCanEditScript = false
  const alternativeAxes: AlternativeAxes[] = []

  if (mode.value !== null) {
    const r = axesFor(env, mode.value, mode.sources.filter((s) => !s.ignored))
    axes = r.axes
    rules = r.rules
    agentCanEditScript = r.agentCanEditScript
    // The ignored mode values stay visible on the cell next to what decided it.
    for (const s of mode.sources.filter((x) => x.ignored)) for (const k of AXIS_KEYS) axes[k].sources.push(s)
  } else {
    rules = rulesInMode(env, null)
    axes = notJudgedAxes(mode.sources)
    if (unreadable.length === 0) {
      for (const c of start.cases) {
        const r = axesFor(env, c.value, c.sources)
        alternativeAxes.push({ value: c.value, when: c.when, ...(c.versionScope ? { versionScope: c.versionScope } : {}), axes: r.axes })
      }
      // Every case gives the same answer on an axis: the axis is known after all.
      if (alternativeAxes.length > 1) {
        for (const k of AXIS_KEYS as readonly AxisKey[]) {
          const first = alternativeAxes[0]!.axes[k]
          if (first.judged && alternativeAxes.every((a) => cellKey(a.axes[k]) === cellKey(first))) {
            axes[k] = { ...first, sources: dedupeSources(alternativeAxes.flatMap((a) => a.axes[k].sources)) }
          }
        }
      }
    }
  }

  const malformed = malformedLists(input.layers)
  if (malformed.length > 0) {
    axes = notJudgedAxes(dedupeSources([...mode.sources.filter((x) => !x.ignored), ...malformed]))
    alternativeAxes.length = 0
    notes.push('A rule list in the settings is not a list of rule texts: every cell is not judged.')
  }

  const mcp = pick(input.layers, [['enableAllProjectMcpServers']], isBool)
  const facts: ClaudeFacts = {
    rules,
    denyRules: env.denies.map((d) => ({ rule: d.rule.trim(), layer: d.layer, file: d.file })),
    sandbox: {
      enabled: env.sandboxEnabled?.value ?? null,
      autoAllowBashIfSandboxed: env.autoAllowSandbox?.value ?? null,
      allowUnsandboxedCommands: env.allowUnsandboxed?.value ?? null,
      ...sandboxExits(input.layers),
    },
    powerShellToolOn: powerShellOnIn(input.layers),
    enableAllProjectMcpServers: mcp ? { value: mcp.value, layer: mcp.layer, file: mcp.file } : null,
    unreadableLayers: unreadable.map((l) => ({ layer: l.layer, file: l.file, why: l.why ?? 'unreadable' })),
    agentCanEditScript,
    alternativeAxes,
    notes,
  }
  return {
    entry: { id: 'claude-code', version: input.version, mode, axes, managedLayer: input.managedLayer ?? 'not-visible' },
    facts,
  }
}

/** The Claude Code resolver: reads the files and the install link, then resolves. */
export const claudeResolver: Resolver<ClaudeFacts & ClaudeDepthFacts> = {
  id: 'claude-code',
  resolve(reader, ctx) {
    const { layers, managedLayer } = readClaudeLayers(reader, ctx)
    const version = versionFromInstallLink(reader, ctx.home, ctx.platform)
    const base = resolveClaude({ layers, version, home: ctx.home, projectRoot: ctx.projectRoot, ...(ctx.keyFiles ? { keyFiles: ctx.keyFiles } : {}), ...(ctx.projectTrust ? { projectTrust: ctx.projectTrust } : {}), managedLayer })
    return applyClaudeDepth(base, reader, ctx, layers)
  },
}
