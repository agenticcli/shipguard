/**
 * row-facts.ts: what the CLI has already read, as the plain facts the fact-rows engine matches rows against.
 * Pure: no file, no network, no clock. One fact per (kind, key, value) that was actually read, the value as text
 * ('true', 'false' or the setting's own word). A value that was not read, or not understood, gives NO fact, so the
 * engine can say neither "open" nor "clear" for it. No judgment lives here: no severity, no "bad" value, no wording.
 * Every setting the resolvers parse is emitted, whether or not any row names it.
 *
 * Kinds:
 *   setting      vendor setting names (permissions.defaultMode, sandbox.enabled, sandbox_mode, ...)
 *   agentFile    front matter values of sub-agent files (permissionMode)
 *   ruleClass    which kinds of always-allow rules are present (true) or absent (false, only when every file was read)
 *   changeClass  which kinds of change exist since the approved setup (true or false, only with an approved setup)
 *   fact         key files, tool servers and hooks
 */
import type { Resolution } from './axes.js'
import type { ClaudeFacts, RuleFact } from './resolve-claude.js'
import type { CodexFacts } from './resolve-codex.js'
import type { DepthFacts } from './depth-common.js'
import { parseRule } from './run-anything.js'
import { RANK, asObject, type ClaudeLayer, type ClaudeLayers } from './mode.js'
import type { PlainFact } from '../fact-rows/index.js'
import type { ChangeClass, ChangeReport, HookFacts, ServerFacts } from '../change-guard/types.js'

type Facts<T> = T & Partial<DepthFacts>

export interface RowFactsInput {
  /** The Claude Code resolution, or null when that agent is not read. */
  claude?: Resolution<Facts<ClaudeFacts>> | null
  /** The parsed Claude settings files the resolution was made from (readClaudeLayers). */
  claudeLayers?: ClaudeLayers | null
  /** The Codex resolution, or null when that agent is not read. */
  codex?: Resolution<Facts<CodexFacts>> | null
  /** Key file presence rows; `home` is null when the home folder was not looked at. */
  keyFiles?: { project: readonly { exists: boolean | null }[]; home: readonly { exists: boolean | null }[] | null } | null
  /** Tool servers and hooks read from the project files; `complete` is true only when every file was read in full. */
  adds?: {
    servers: readonly Pick<ServerFacts, 'pkg' | 'pinned' | 'secrets'>[]
    hooks: readonly Pick<HookFacts, 'fetchPipe'>[]
    complete: boolean
  } | null
  /** The setup check against the approved setup; null when there is none. */
  changes?: ChangeReport | null
}

const text = (b: boolean): string => (b ? 'true' : 'false')

/** A value that may be passed on as a fact: short, plain word characters only. Anything else (control or invisible characters, a long text) is dropped. */
export function plainValue(v: unknown): string | null {
  return typeof v === 'string' && v.length >= 1 && v.length <= 64 && /^[A-Za-z0-9_.:-]+$/.test(v) ? v : null
}

class Out {
  private readonly seen = new Set<string>()
  readonly facts: PlainFact[] = []
  add(kind: string, key: string, value: string | null): void {
    if (value === null) return
    const id = `${kind}\u0000${key}\u0000${value}`
    if (this.seen.has(id)) return
    this.seen.add(id)
    this.facts.push({ kind, key, value })
  }
}

// ---------------------------------------------------------------------------------------------
// Claude Code settings
// ---------------------------------------------------------------------------------------------

type Read<T> = { state: 'value'; value: T } | { state: 'unset' } | { state: 'unknown' }

/**
 * One setting by precedence (managed, local, project, user). The first file that sets it decides. A file that could not
 * be read ahead of that, or a value of the wrong type, makes it unknown, never a guess.
 */
function readSetting<T>(layers: ClaudeLayers, paths: readonly (readonly string[])[], accept: (v: unknown) => T | null, only?: readonly ClaudeLayer['layer'][]): Read<T> {
  const ranked = [...layers].filter((l) => only === undefined || only.includes(l.layer)).sort((a, b) => RANK[a.layer] - RANK[b.layer])
  for (const l of ranked) {
    if (l.state === 'unreadable') return { state: 'unknown' }
    if (l.state !== 'ok') continue
    for (const path of paths) {
      let cur: unknown = l.settings
      for (const k of path) cur = asObject(cur)[k]
      if (cur === undefined) continue
      const v = accept(cur)
      return v === null ? { state: 'unknown' } : { state: 'value', value: v }
    }
  }
  return { state: 'unset' }
}

const bool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null)
const word = (v: unknown): string | null => plainValue(v)

const CLAUDE_BOOLEANS: readonly { key: string; paths: readonly (readonly string[])[]; only?: readonly ClaudeLayer['layer'][] }[] = [
  { key: 'sandbox.enabled', paths: [['sandbox', 'enabled']] },
  { key: 'sandbox.autoAllowBashIfSandboxed', paths: [['sandbox', 'autoAllowBashIfSandboxed']] },
  { key: 'sandbox.allowUnsandboxedCommands', paths: [['sandbox', 'allowUnsandboxedCommands']] },
  { key: 'sandbox.failIfUnavailable', paths: [['sandbox', 'failIfUnavailable']] },
  { key: 'permissions.blockReadsOutsideWorkingDirectories', paths: [['permissions', 'blockReadsOutsideWorkingDirectories'], ['blockReadsOutsideWorkingDirectories']] },
  { key: 'permissions.blockWritesOutsideWorkingDirectories', paths: [['permissions', 'blockWritesOutsideWorkingDirectories'], ['blockWritesOutsideWorkingDirectories']] },
  { key: 'permissions.useAutoModeDuringPlan', paths: [['permissions', 'useAutoModeDuringPlan'], ['useAutoModeDuringPlan']] },
  // Read from the user and managed files only: a project file does not switch these.
  { key: 'permissions.denyInsteadOfPrompting', paths: [['permissions', 'denyInsteadOfPrompting']], only: ['user', 'managed'] },
  { key: 'skipDangerousModePermissionPrompt', paths: [['skipDangerousModePermissionPrompt']], only: ['user', 'managed'] },
  { key: 'enableAllProjectMcpServers', paths: [['enableAllProjectMcpServers']] },
]

const CLAUDE_WORDS: readonly { key: string; paths: readonly (readonly string[])[] }[] = [
  { key: 'disableAutoMode', paths: [['permissions', 'disableAutoMode'], ['disableAutoMode']] },
  { key: 'disableBypassPermissionsMode', paths: [['permissions', 'disableBypassPermissionsMode'], ['disableBypassPermissionsMode']] },
  { key: 'env.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS', paths: [['env', 'CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS']] },
  { key: 'env.CLAUDE_CODE_USE_POWERSHELL_TOOL', paths: [['env', 'CLAUDE_CODE_USE_POWERSHELL_TOOL']] },
]

function claudeSettings(out: Out, layers: ClaudeLayers, claude: Resolution<Facts<ClaudeFacts>> | null): void {
  const read: Record<string, Read<boolean>> = {}
  for (const s of CLAUDE_BOOLEANS) {
    const r = readSetting(layers, s.paths, bool, s.only)
    read[s.key] = r
    if (r.state === 'value') out.add('setting', s.key, text(r.value))
  }
  for (const s of CLAUDE_WORDS) {
    const r = readSetting(layers, s.paths, word)
    if (r.state === 'value') out.add('setting', s.key, r.value)
  }

  // The start mode, as the resolver decided it (it knows which files a mode setting is ignored in). `manual` is another word for `default`.
  const mode = claude?.entry.mode
  if (mode && mode.value !== null) {
    out.add('setting', 'permissions.defaultMode', plainValue(mode.value))
    const raw = readSetting(layers, [['permissions', 'defaultMode']], word)
    if (raw.state === 'value' && raw.value === 'manual' && mode.value === 'default') out.add('setting', 'permissions.defaultMode', 'manual')
  }

  // The sandbox exits. Unset reads as the vendor default (a call may leave the sandbox; a sandbox that cannot start is skipped), as the resolver does.
  if (read['sandbox.enabled']?.state === 'value' && read['sandbox.enabled'].value === true) {
    const retry = read['sandbox.allowUnsandboxedCommands']!
    if (retry.state === 'value') out.add('fact', 'sandbox-unsandboxed-retry-open', text(retry.value))
    else if (retry.state === 'unset') out.add('fact', 'sandbox-unsandboxed-retry-open', 'true')
    const fail = read['sandbox.failIfUnavailable']!
    if (fail.state === 'value') out.add('fact', 'sandbox-fail-open', text(!fail.value))
    else if (fail.state === 'unset') out.add('fact', 'sandbox-fail-open', 'true')
  }
}

// ---------------------------------------------------------------------------------------------
// Always-allow rule classes
// ---------------------------------------------------------------------------------------------

/** Every class key; a class that is not among the rules read is `false` only when every file was read. */
const RULE_CLASS_KEYS = [
  'runs-any-program', 'blanket-bash', 'leading-wildcard', 'wildcarded-interpreter', 'wrapper-wildcard', 'package-run',
  'one-script', 'narrow-rule', 'project-scripts', 'wildcard-program', 'other-rule',
] as const

/** Programs whose job is to fetch a package and run it. */
const PACKAGE_RUNNERS = ['npx', 'pnpx', 'bunx', 'uvx']

/** The classes one allow rule belongs to. The finer ones come from the classifier's own plain words (pinned by the tests). */
export function ruleClassesOf(rule: Pick<RuleFact, 'class' | 'why'> & { rule: string }): string[] {
  switch (rule.class) {
    case 'any-program': {
      const out = ['runs-any-program']
      const why = rule.why
      const spec = parseRule(rule.rule)?.spec?.trim().split(/\s+/)[0]
      if (why === 'runs any program') out.push('blanket-bash')
      else if (why.startsWith('runs any program (the rule starts with a wildcard)')) out.push('leading-wildcard')
      else if (why.startsWith('runs any program (a wildcarded interpreter)')) out.push('wildcarded-interpreter')
      else if (why.startsWith('runs any program (a wrapper followed by a wildcard)')) out.push('wrapper-wildcard')
      else if (why === 'runs any package program' || why.startsWith('runs package code') || (spec !== undefined && PACKAGE_RUNNERS.includes(spec))) out.push('package-run')
      return out
    }
    case 'one-script': return ['one-script']
    case 'narrow': return ['narrow-rule']
    case 'project-scripts': return ['project-scripts']
    case 'wildcard': return ['wildcard-program']
    default: return ['other-rule']
  }
}

function ruleClasses(out: Out, f: ClaudeFacts): void {
  const present = new Set<string>()
  for (const r of f.rules) for (const k of ruleClassesOf(r)) present.add(k)
  // A file that could not be read, or a rule list that is not a list of texts, could hold a rule: absence is then not known.
  const complete = f.unreadableLayers.length === 0 && !f.notes.some((n) => n.startsWith('A rule list in the settings is not a list of rule texts'))
  for (const k of RULE_CLASS_KEYS) {
    if (present.has(k)) out.add('ruleClass', k, 'true')
    else if (complete) out.add('ruleClass', k, 'false')
  }
}

// ---------------------------------------------------------------------------------------------
// Sub-agent files
// ---------------------------------------------------------------------------------------------

function agentFiles(out: Out, depth: DepthFacts['depth']): void {
  // A skill, command or sub-agent file that could not be read could hold any value: nothing is said.
  if (depth.some((d) => d.sources.some((s) => s.setting === 'not read'))) return
  for (const d of depth) {
    if (d.id !== 'sub-agents') continue
    for (const s of d.sources) if (s.setting === 'permissionMode') out.add('agentFile', 'permissionMode', plainValue(s.value))
  }
}

// ---------------------------------------------------------------------------------------------
// Codex settings
// ---------------------------------------------------------------------------------------------

const CODEX_MODE_KEYS = ['sandbox_mode', 'approval_policy', 'approvals_reviewer', 'default_permissions'] as const

function codexSettings(out: Out, codex: Resolution<Facts<CodexFacts>>): void {
  const mode = codex.entry.mode
  // With no single answer for the start mode (unreadable file, several cases) no setting is passed on.
  if (mode.value !== null) {
    const found = new Set<string>()
    for (const s of mode.sources) {
      if (s.ignored === true || !(CODEX_MODE_KEYS as readonly string[]).includes(s.setting)) continue
      found.add(s.setting)
      out.add('setting', s.setting, plainValue(s.value))
    }
    // No reviewer set anywhere: the reviewer is the person (the resolver's default).
    if (!found.has('approvals_reviewer')) out.add('setting', 'approvals_reviewer', 'user')
  }
  if (typeof codex.facts.networkProxy === 'boolean') out.add('setting', 'features.network_proxy', text(codex.facts.networkProxy))
}

// ---------------------------------------------------------------------------------------------
// Plain facts
// ---------------------------------------------------------------------------------------------

function presence(out: Out, key: string, rows: readonly { exists: boolean | null }[] | null | undefined): void {
  if (!rows || rows.length === 0) return
  if (rows.some((r) => r.exists === true)) out.add('fact', key, 'true')
  else if (rows.every((r) => r.exists === false)) out.add('fact', key, 'false')
}

function adds(out: Out, a: NonNullable<RowFactsInput['adds']>): void {
  const flag = (key: string, yes: boolean): void => {
    if (yes) out.add('fact', key, 'true')
    else if (a.complete) out.add('fact', key, 'false')
  }
  flag('server-token-typed-in', a.servers.some((s) => s.secrets.some((x) => x.form === 'literal')))
  flag('server-version-not-fixed', a.servers.some((s) => s.pkg !== null && s.pinned === 'floating'))
  flag('hook-fetch-pipe', a.hooks.some((h) => h.fetchPipe))
}

// The change classes as served: numbers '90' to '96', in the order of ChangeClass.
const CHANGE_KEYS: Record<ChangeClass, string> = {
  'new-way-to-run': '90', 'new-secret': '91', 'new-network': '92', wider: '93', 'quiet-edit': '94', 'quiet-version': '95', 'quiet-narrower': '96',
}

function changes(out: Out, r: ChangeReport): void {
  const present = new Set<ChangeClass>([...r.headlines, ...r.quiet.items].map((c) => c.class))
  // The quiet list is cut short or a widened cell is not a listed change: a class that is not listed is not known to be absent.
  const listComplete = r.quiet.items.length >= r.quiet.count
  const widenedCell = r.cellChanges.some((c) => c.widened)
  for (const [cls, key] of Object.entries(CHANGE_KEYS) as [ChangeClass, string][]) {
    if (present.has(cls)) out.add('changeClass', key, 'true')
    else if (listComplete && !(cls === 'wider' && widenedCell)) out.add('changeClass', key, 'false')
  }
}

/** Builds the plain facts for the fact-rows engine from what the CLI read. */
export function buildRowFacts(input: RowFactsInput): PlainFact[] {
  const out = new Out()
  if (input.claude) {
    if (input.claudeLayers) claudeSettings(out, input.claudeLayers, input.claude)
    ruleClasses(out, input.claude.facts)
    if (input.claude.facts.depth) agentFiles(out, input.claude.facts.depth)
  }
  if (input.codex) codexSettings(out, input.codex)
  if (input.keyFiles) {
    presence(out, 'key-file-project-found', input.keyFiles.project)
    presence(out, 'key-file-home-found', input.keyFiles.home)
  }
  if (input.adds) adds(out, input.adds)
  if (input.changes) changes(out, input.changes)
  return out.facts
}
