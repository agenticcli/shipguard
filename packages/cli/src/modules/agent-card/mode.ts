/**
 * agent-card/mode.ts: the mode a Claude Code session STARTS in, from the settings files on disk.
 *
 * Pure function over (parsed settings layers, version). Launch flags and shell aliases are not on disk,
 * so this is the starting mode only ("starts in"), never a claim about a running session.
 *
 * Rules (vendor permission pages, read 2026-12-13):
 *   - precedence: managed, then project-local, then project, then user. The first file that sets a usable
 *     `permissions.defaultMode` wins.
 *   - `manual` is another word for `default`.
 *   - project and local files never set `auto`; they set `bypassPermissions` only before 2.1.257. An ignored
 *     value is listed with `ignored: true`. If an ignored bypass is the only value on disk, the session
 *     starts in Manual.
 *   - `disableAutoMode: "disable"` (at the top of the file or under `permissions`) in any file makes the built-in start `default` and turns a
 *     configured `auto` into Manual.
 *   - built-in start: before 2.1.228 default; 2.1.228 to 2.1.282 auto on some plans and default otherwise
 *     (the plan is not on disk, so both cases); 2.1.283 and later auto.
 *   - unknown version: every version range is evaluated; if the answer differs, all cases are returned.
 */
import type { Mode, ModeAlternative, Source, VersionScope } from './axes.js'
import { CUT_POINTS, atLeast, parseVersion } from './version.js'

export type ClaudeLayerName = 'managed' | 'project-local' | 'project' | 'user'

export interface ClaudeLayer {
  layer: ClaudeLayerName
  /** The file as a person would write it (for example ~/.claude/settings.json). */
  file: string
  state: 'ok' | 'missing' | 'unreadable'
  why?: string
  /** Parsed JSON object; empty unless state is "ok". */
  settings: Record<string, unknown>
}

export type ClaudeLayers = readonly ClaudeLayer[]

export interface ModeCase {
  value: string
  when: string
  sources: Source[]
  versionScope?: VersionScope
}

export interface StartModeResult {
  mode: Mode
  cases: ModeCase[]
  notes: string[]
}

export const RANK: Record<ClaudeLayerName, number> ={ managed: 0, 'project-local': 1, project: 2, user: 3 }
const KNOWN_MODES = new Set(['default', 'acceptEdits', 'plan', 'dontAsk', 'auto', 'bypassPermissions'])

export const PLAN_DEPENDENT = 'on Pro, Max, Ultra or Team plans in sessions that fetch feature flags'
const OTHERWISE = 'otherwise'

/** The value as an object, or an empty one. Shared with the resolver. */
export function asObject(v: unknown): Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

function setting(l: ClaudeLayer, key: string): unknown {
  return asObject(l.settings['permissions'])[key]
}

const src = (l: ClaudeLayer, setting: string, value: string, ignored = false): Source => {
  const s: Source = { layer: l.layer, file: l.file, setting, value }
  if (ignored) s.ignored = true
  return s
}

const builtIn = (value: string): Source => ({ layer: 'built-in', file: null, setting: 'built-in start', value })

/** The first layer that sets `key` to "disable", at the top of the file (the documented form) or under `permissions`. */
function disabledBy(layers: readonly ClaudeLayer[], key: string): Source | null {
  for (const l of layers) {
    if (l.state !== 'ok') continue
    if (l.settings[key] === 'disable') return src(l, key, 'disable')
    if (setting(l, key) === 'disable') return src(l, `permissions.${key}`, 'disable')
  }
  return null
}

interface Outcome {
  value: string
  when: string
  sources: Source[]
}

/** Every outcome possible at one concrete version. */
function evaluate(layers: readonly ClaudeLayer[], version: string): Outcome[] {
  const ordered = [...layers].sort((a, b) => RANK[a.layer] - RANK[b.layer])
  const noAuto = disabledBy(ordered, 'disableAutoMode')
  const noBypass = disabledBy(ordered, 'disableBypassPermissionsMode')
  const projectBypassIgnored = atLeast(version, CUT_POINTS.projectBypassIgnored) === true
  const autoExists = atLeast(version, CUT_POINTS.autoAvailable) === true

  const passed: Source[] = []
  let ignoredBypass = false
  let unverifiedProjectAuto = false

  for (const l of ordered) {
    if (l.state !== 'ok') continue
    const raw = setting(l, 'defaultMode')
    if (typeof raw !== 'string') continue
    const word = raw === 'manual' ? 'default' : raw
    const projectFile = l.layer === 'project' || l.layer === 'project-local'
    if (!KNOWN_MODES.has(word)) {
      passed.push(src(l, 'permissions.defaultMode', raw, true))
      continue
    }
    if (projectFile && word === 'auto') {
      passed.push(src(l, 'permissions.defaultMode', raw, true))
      // Whether a project auto applied before 2.1.257 is not documented.
      if (autoExists && !projectBypassIgnored) unverifiedProjectAuto = true
      continue
    }
    if (projectFile && word === 'bypassPermissions' && projectBypassIgnored) {
      passed.push(src(l, 'permissions.defaultMode', raw, true))
      ignoredBypass = true
      continue
    }

    // This file is the one that sets the start mode.
    const here = src(l, 'permissions.defaultMode', raw)
    const out: Outcome[] = []
    if (word === 'auto' && noAuto) {
      out.push({ value: 'default', when: 'auto mode is turned off, so Manual', sources: [...passed, here, noAuto] })
    } else if (word === 'auto' && !autoExists) {
      out.push({ value: 'default', when: 'auto mode is not available in this version, so Manual', sources: [...passed, here] })
    } else if (word === 'bypassPermissions' && noBypass) {
      out.push({ value: 'default', when: 'bypass mode is blocked by disableBypassPermissionsMode, so Manual', sources: [...passed, here, noBypass] })
    } else {
      out.push({ value: word, when: '', sources: [...passed, here] })
    }
    if (unverifiedProjectAuto) {
      out.push({
        value: noAuto ? 'default' : 'auto',
        when: 'if the project auto value applied (not documented before 2.1.257)',
        sources: [...passed, ...(noAuto ? [noAuto] : [])],
      })
    }
    return out
  }

  if (ignoredBypass) {
    return [{ value: 'default', when: 'the ignored bypass value leaves the session in Manual', sources: passed }]
  }
  if (noAuto) return [{ value: 'default', when: 'auto mode is turned off', sources: [...passed, noAuto] }]
  if (atLeast(version, CUT_POINTS.autoBuiltIn) === true) return [{ value: 'auto', when: '', sources: [...passed, builtIn('auto')] }]
  if (autoExists) {
    return [
      { value: 'auto', when: PLAN_DEPENDENT, sources: [...passed, builtIn('auto')] },
      { value: 'default', when: OTHERWISE, sources: [...passed, builtIn('default')] },
    ]
  }
  return [{ value: 'default', when: '', sources: [...passed, builtIn('default')] }]
}

interface VersionClass {
  rep: string
  scope: VersionScope
}

/** One representative per range in which the answer can change. */
const CLASSES: VersionClass[] = [
  { rep: '2.1.200', scope: { from: null, before: CUT_POINTS.autoAvailable } },
  { rep: '2.1.250', scope: { from: CUT_POINTS.autoAvailable, before: CUT_POINTS.projectBypassIgnored } },
  { rep: '2.1.270', scope: { from: CUT_POINTS.projectBypassIgnored, before: CUT_POINTS.autoBuiltIn } },
  { rep: '2.1.300', scope: { from: CUT_POINTS.autoBuiltIn, before: null } },
]

function scopeText(s: VersionScope): string {
  if (s.from && s.before) return `version ${s.from} up to before ${s.before}`
  if (s.from) return `version ${s.from} or later`
  if (s.before) return `before version ${s.before}`
  return 'any version'
}

/** Drop repeated sources (same place, setting, value and ignored flag). Shared with the resolver. */
export function dedupeSources(list: Source[]): Source[] {
  const seen = new Set<string>()
  return list.filter((s) => {
    const k = `${s.layer}|${s.file}|${s.setting}|${s.value ?? ''}|${s.ignored ? 1 : 0}`
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
}

const withoutIgnored = (list: Source[]): Source[] => dedupeSources(list.map(({ ignored: _ignored, ...rest }) => rest))

function casesForUnknownVersion(layers: readonly ClaudeLayer[]): ModeCase[] {
  const perClass = CLASSES.map((c) => ({ c, out: evaluate(layers, c.rep) }))
  // The same single value in every range: the version does not matter.
  const firsts = perClass.map((p) => p.out)
  if (firsts.every((o) => o.length === 1 && o[0]!.value === firsts[0]![0]!.value)) {
    const o = firsts[0]![0]!
    return [{ value: o.value, when: o.when, sources: withoutIgnored(perClass.flatMap((p) => p.out.flatMap((x) => x.sources))) }]
  }
  // Otherwise: one case per value and run of neighbouring ranges.
  const cases: ModeCase[] = []
  for (let i = 0; i < perClass.length; i++) {
    for (const o of perClass[i]!.out) {
      const prev = cases[cases.length - 1]
      const last = prev && prev.value === o.value && prev.when === o.when && prev.versionScope?.before === perClass[i]!.c.scope.from
      if (last) {
        prev.versionScope = { from: prev.versionScope!.from, before: perClass[i]!.c.scope.before }
        prev.sources = dedupeSources([...prev.sources, ...o.sources])
      } else {
        cases.push({ value: o.value, when: o.when, sources: [...o.sources], versionScope: { ...perClass[i]!.c.scope } })
      }
    }
  }
  for (const c of cases) {
    c.sources = withoutIgnored(c.sources)
    c.when = [scopeText(c.versionScope!), c.when].filter(Boolean).join(', ')
  }
  return cases
}

/**
 * The first `defaultMode` (in precedence order, before the file that decides) that is not a mode we know: not text, or a word
 * outside the list. A project file's `auto` or `bypassPermissions` may be ignored, so the scan goes on past it.
 */
function unknownModeWord(layers: ClaudeLayers): Source | null {
  const ordered = [...layers].sort((a, b) => RANK[a.layer] - RANK[b.layer])
  for (const l of ordered) {
    if (l.state !== 'ok') continue
    const raw = setting(l, 'defaultMode')
    if (raw === undefined) continue
    const word = typeof raw === 'string' ? (raw === 'manual' ? 'default' : raw) : null
    if (word === null || !KNOWN_MODES.has(word)) return src(l, 'permissions.defaultMode', typeof raw === 'string' ? raw : `(${typeof raw}, not text)`)
    const projectFile = l.layer === 'project' || l.layer === 'project-local'
    if (!(projectFile && (word === 'auto' || word === 'bypassPermissions'))) return null
  }
  return null
}

export function claudeStartMode(layers: ClaudeLayers, version: string | null): StartModeResult {
  const known = version !== null && parseVersion(version) !== null
  const notes: string[] = ['launch flags in shell files: not read']
  const unknownWord = unknownModeWord(layers)
  if (unknownWord !== null) {
    notes.push(`${unknownWord.file ?? 'a settings file'} sets defaultMode to something that is not a mode we know: the start mode is not judged`)
    return { mode: { value: null, kind: 'starting', sources: [unknownWord] }, cases: [], notes }
  }
  const unreadable = layers.filter((l) => l.state === 'unreadable')
  for (const l of unreadable) notes.push(`${l.file} could not be read${l.why ? ` (${l.why})` : ''}`)
  if (known && atLeast(version, CUT_POINTS.printDefault)) {
    notes.push(`claude -p starts in default from ${CUT_POINTS.printDefault} (not on disk)`)
  }

  let cases: ModeCase[]
  if (known) {
    cases = evaluate(layers, version!).map((o) => ({ value: o.value, when: o.when, sources: o.sources }))
  } else {
    cases = casesForUnknownVersion(layers)
    notes.push('version unknown: every version range is shown')
  }

  const mode: Mode = { value: null, kind: 'starting', sources: [] }
  if (cases.length === 1 && unreadable.length === 0) {
    mode.value = cases[0]!.value
    mode.sources = dedupeSources(cases[0]!.sources)
    return { mode, cases, notes }
  }

  // More than one possible answer, or a file we could not read: no single value.
  const alternatives: ModeAlternative[] = []
  const seen = new Set<string>()
  for (const c of cases) {
    const when = unreadable.length > 0 ? [c.when, 'if the unreadable file sets no mode'].filter(Boolean).join(', ') : c.when
    const key = `${c.value}|${when}`
    if (seen.has(key)) continue
    seen.add(key)
    const alt: ModeAlternative = { value: c.value, when: when || 'otherwise' }
    if (c.versionScope) alt.versionScope = c.versionScope
    alternatives.push(alt)
  }
  mode.alternatives = alternatives
  mode.sources = withoutIgnored(cases.flatMap((c) => c.sources))
  return { mode, cases, notes }
}
