/**
 * agent-card/resolve-codex.ts: what the Codex CLI can reach on this machine, from its config files.
 *
 * Reads the config files through the injectable reader (no process is started, nothing is sent anywhere),
 * works out the mode Codex STARTS in and then the four axis cells:
 *   runPrograms, writeOutsideProject, network, readKeyFiles
 *
 * Vendor pages read 2026-12-13 (the developers.openai.com/codex/* addresses redirect to these):
 *   https://learn.chatgpt.com/docs/config-file/config-basic        (file locations, precedence, project trust)
 *   https://learn.chatgpt.com/docs/agent-approvals-security        (approval_policy, sandbox_mode, network_access, defaults)
 *   https://learn.chatgpt.com/docs/config-file/config-advanced     (profiles; the 0.134.0 change, trust levels)
 *   https://learn.chatgpt.com/docs/permissions                     (default_permissions and its built-in profiles)
 *   https://learn.chatgpt.com/docs/enterprise/managed-configuration (managed_config.toml, requirements.toml)
 *   https://learn.chatgpt.com/docs/config-file/config-reference    (key list, allowed_* constraints)
 *
 * Rules applied:
 *   - precedence, highest first: managed defaults file, project .codex/config.toml (trusted projects only),
 *     legacy selected profile (Codex before 0.134.0 only), user ~/.codex/config.toml, system /etc/codex/config.toml,
 *     built-in. The first file that sets a key wins. The project files are the chain from the repository root down to the
 *     project folder (closest first). A managed default and a project file that set the same key: not judged. Launch flags and --profile files are not on disk.
 *   - approval_policy: on-request | never | granular (sandbox_approval decides). `untrusted` and `on-failure` are not
 *     supported any more and are not judged. approvals_reviewer = auto_review turns each "asks" into "a model decides".
 *   - sandbox_mode: read-only | workspace-write | danger-full-access; `[sandbox_workspace_write]` network_access and
 *     writable_roots only matter in workspace-write. danger-full-access opens all four cells.
 *   - default_permissions is used only when no loaded file sets sandbox_mode; custom permission profiles are not judged.
 *   - built-in start: workspace-write in a git folder, read-only otherwise; before the project is trusted Codex may start
 *     read-only, so a project with no trust entry gives both cases.
 *   - /etc/codex/requirements.toml allowed_* lists: an effective value they do not allow is not judged.
 *   - read scope under the sandbox is not documented, so readKeyFiles is judged only for danger-full-access.
 *   - execution-policy `rules` are read by depth-codex.ts when the reader can list folders (else they are not read).
 *
 * Anything the files cannot settle (unreadable or unknown values, unknown version, untrusted project) is printed as
 * "not judged" or as both cases, never as a clean bill.
 */
import { posix } from 'node:path'
import type {
  Axes, AxisKey, Cell, CellValue, KeyFileRef, Layer, ManagedLayer, ModeAlternative, ReachReader, Resolution, Resolver,
  ResolveContext, Source, TextRead, VersionInfo, VersionScope,
} from './axes.js'
import { AXIS_KEYS, judgedCell, notJudgedCell, readInsideProject } from './axes.js'
import { visibleEscapes } from '../../core/safe-text.js'
import { parseTomlLite, type TomlTable } from '../agent-inventory/toml-lite.js'
import { atLeast, PACKAGE_SYSTEM_DIRS, PACKAGE_WINDOWS_DIR, packageFileVersion, parseVersion } from './version.js'
import { applyCodexDepth } from './depth-codex.js'
import type { DepthFacts } from './depth-common.js'

/** From this Codex version `--profile` no longer reads `[profiles.x]` and the top-level `profile` selector is gone. */
const PROFILES_REMOVED_IN = '0.134.0'
const ETC = '/etc/codex'

// ---------------------------------------------------------------------------------------------
// Reading the files
// ---------------------------------------------------------------------------------------------

export interface CodexLayer {
  layer: Layer
  /** The file as a person would write it. */
  file: string
  state: 'ok' | 'missing' | 'unreadable'
  why?: string
  /** Parsed TOML; empty unless state is "ok". */
  toml: TomlTable
}

export interface CodexLayers {
  managed: CodexLayer
  requirements: CodexLayer
  system: CodexLayer
  user: CodexLayer
  /** `.codex/config.toml` of the project folder and of each folder above it up to the repository root; the closest folder first. */
  project: CodexLayer[]
}

function readLayer(layer: Layer, file: string, read: TextRead): CodexLayer {
  if (read.state === 'missing') return { layer, file, state: 'missing', toml: {} }
  if (read.state === 'symlink') return { layer, file, state: 'unreadable', why: 'symbolic link, not followed', toml: {} }
  if (read.state === 'unreadable') return { layer, file, state: 'unreadable', why: read.why, toml: {} }
  const toml = parseTomlLite(read.text)
  if (toml === null) return { layer, file, state: 'unreadable', why: 'not valid TOML or not understood', toml: {} }
  return { layer, file, state: 'ok', toml }
}

const missing = (layer: Layer, file: string): CodexLayer => ({ layer, file, state: 'missing', toml: {} })

/**
 * The project config files: the project folder first, then each folder above it up to the first one that has a
 * `.git` entry (the repository root). With no repository the chain is the project folder alone. File metadata
 * only is used to find the root.
 */
function readProjectChain(reader: ReachReader, projectRoot: string): CodexLayer[] {
  const dirs = [projectRoot]
  if (reader.pathKind(`${projectRoot}/.git`) === 'missing') {
    const above: string[] = []
    for (let d = projectRoot; ;) {
      const up = posix.dirname(d)
      if (up === d) { above.length = 0; break } // no repository above: the project folder alone
      above.push(up)
      d = up
      if (reader.pathKind(`${d}/.git`) !== 'missing') break
    }
    dirs.push(...above)
  }
  return dirs.map((d) => {
    const file = d === projectRoot ? '.codex/config.toml' : `${posix.relative(projectRoot, d)}/.codex/config.toml`
    return readLayer('project', file, readInsideProject(reader, projectRoot, `${d}/.codex/config.toml`))
  })
}

export function readCodexLayers(reader: ReachReader, ctx: ResolveContext): { layers: CodexLayers; managedLayer: ManagedLayer } {
  const win = ctx.platform === 'win32'
  const managedAbs = win ? `${ctx.home}/.codex/managed_config.toml` : `${ETC}/managed_config.toml`
  const layers: CodexLayers = {
    managed: readLayer('managed', win ? '~/.codex/managed_config.toml' : managedAbs, reader.readText(managedAbs)),
    requirements: win ? missing('managed', 'requirements.toml') : readLayer('managed', `${ETC}/requirements.toml`, reader.readText(`${ETC}/requirements.toml`)),
    system: win ? missing('system', 'config.toml') : readLayer('system', `${ETC}/config.toml`, reader.readText(`${ETC}/config.toml`)),
    user: readLayer('user', '~/.codex/config.toml', reader.readText(`${ctx.home}/.codex/config.toml`)),
    project: readProjectChain(reader, ctx.projectRoot),
  }
  // A server-delivered or device-management layer cannot be seen on disk, so absent files are "not visible", never "none".
  const read = layers.managed.state === 'ok' || layers.requirements.state === 'ok'
  return { layers, managedLayer: read ? 'read' : 'not-visible' }
}

// ---------------------------------------------------------------------------------------------
// The version
// ---------------------------------------------------------------------------------------------

export const CODEX_INSTALL_LINKS = ['.local/bin/codex', '.npm-global/bin/codex', '.bun/bin/codex']
/** Links outside the home folder: Homebrew (macOS and Linux) and system packages. */
export const CODEX_SYSTEM_LINKS = ['/opt/homebrew/bin/codex', '/usr/local/bin/codex', '/home/linuxbrew/.linuxbrew/bin/codex', '/usr/bin/codex']
/** The home-folder places an npm global install of Codex lands in. */
export const CODEX_PACKAGE_HOME_DIRS = ['.npm-global/lib']
export const CODEX_PACKAGE = '@openai/codex'
const PKG = CODEX_PACKAGE
const PKG_MARK = `/node_modules/${PKG}`
/** The standalone install: `<home>/.codex/packages/standalone/current` links to `releases/<version>-<target>`. */
export const STANDALONE ='.codex/packages/standalone'
const RELEASE_FOLDER = /\/releases\/(\d+\.\d+\.\d+)(?:-[A-Za-z0-9_.-]+)?(?:\/|$)/

/** The version from the install link: a release folder name, the Homebrew folder name, or the package file. Never runs `codex`. */
export function codexVersion(reader: ReachReader, home: string, platform: NodeJS.Platform = 'linux'): VersionInfo {
  const fromRelease = (abs: string): VersionInfo | null => {
    const m = RELEASE_FOLDER.exec(abs)
    return m && parseVersion(m[1]!) ? { value: m[1]!, source: 'install-link' } : null
  }
  for (const link of [...CODEX_INSTALL_LINKS.map((rel) => `${home}/${rel}`), ...CODEX_SYSTEM_LINKS]) {
    const target = reader.readLink(link)
    if (target === null) continue
    const abs = posix.resolve(posix.dirname(link), target)
    const brew = /\/Cellar\/codex\/(\d+\.\d+\.\d+)(?:_\d+)?\//.exec(abs)
    if (brew && parseVersion(brew[1]!)) return { value: brew[1]!, source: 'install-link' }
    const rel = fromRelease(abs)
    if (rel) return rel
    // The standalone `current` folder is itself a link: follow that one step (never further).
    const cur = abs.indexOf('/standalone/current/')
    if (cur >= 0) {
      const folder = abs.slice(0, cur + '/standalone/current'.length)
      const t = reader.readLink(folder)
      const hit = t === null ? null : fromRelease(`${posix.resolve(posix.dirname(folder), t)}/`)
      if (hit) return hit
    }
    const at = abs.indexOf(`${PKG_MARK}/`)
    if (at < 0) continue
    const v = packageFileVersion(reader, abs.slice(0, at + PKG_MARK.length), PKG)
    if (v !== null) return { value: v, source: 'package-file' }
  }
  const current = `${home}/${STANDALONE}/current`
  const t = reader.readLink(current)
  const hit = t === null ? null : fromRelease(`${posix.resolve(posix.dirname(current), t)}/`)
  if (hit) return hit
  const homes = [...CODEX_PACKAGE_HOME_DIRS.map((d) => `${home}/${d}`), ...PACKAGE_SYSTEM_DIRS]
  if (platform === 'win32') homes.unshift(`${home}/${PACKAGE_WINDOWS_DIR}`)
  for (const dir of homes) {
    const v = packageFileVersion(reader, `${dir}${PKG_MARK}`, PKG)
    if (v !== null) return { value: v, source: 'package-file' }
  }
  return { value: null, source: 'unknown' }
}

// ---------------------------------------------------------------------------------------------
// Facts
// ---------------------------------------------------------------------------------------------

export interface AlternativeAxes {
  value: string | null
  when: string
  versionScope?: VersionScope
  axes: Axes
}

export interface CodexFacts {
  trust: { state: 'trusted' | 'untrusted' | 'unset'; path: string | null }
  /** Names only; the settings of a server are never copied. */
  mcpServers: { name: string; layer: Layer; file: string }[]
  /** features.network_proxy as set in the first file that sets it (domain rules narrow the network). */
  networkProxy: boolean | null
  unreadableLayers: { layer: Layer; file: string; why: string }[]
  alternativeAxes: AlternativeAxes[]
  notes: string[]
}

export interface CodexInput {
  layers: CodexLayers
  version: VersionInfo
  home: string
  projectRoot: string
  platform?: NodeJS.Platform
  /** true when the project folder (or a parent) holds a .git folder or file; null when a .git entry is there but is neither (a link or an odd entry): not judged. */
  gitRepo: boolean | null
  keyFiles?: readonly KeyFileRef[]
  managedLayer?: ManagedLayer
}

// ---------------------------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------------------------

const isTable = (v: unknown): v is TomlTable => v !== null && typeof v === 'object' && !Array.isArray(v)
const has = (t: TomlTable, k: string): boolean => Object.prototype.hasOwnProperty.call(t, k)

function get(t: TomlTable, path: readonly string[]): unknown {
  let cur: unknown = t
  for (const k of path) {
    if (!isTable(cur) || !has(cur, k)) return undefined
    cur = cur[k]
  }
  return cur
}

/** Anything printed that came from a file passes `visibleEscapes`: hidden and control characters show as visible escapes. */
const esc = visibleEscapes

const shown = (v: unknown): string | undefined => (typeof v === 'string' && v.length <= 80 ? esc(v) : typeof v === 'boolean' ? String(v) : undefined)

function dedupe(list: Source[]): Source[] {
  const seen = new Set<string>()
  return list.filter((s) => {
    const k = `${s.layer}|${s.file}|${s.setting}|${s.value ?? ''}|${s.ignored ? 1 : 0}`
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
}

const cellKey = (c: Cell): string => JSON.stringify([c.value, c.judged, c.sandboxed, c.counts ?? null])

function notJudgedAxes(sources: Source[]): Axes {
  const a = {} as Axes
  for (const k of AXIS_KEYS) a[k] = notJudgedCell(sources)
  return a
}

function src(layer: Layer, file: string | null, setting: string, value?: unknown, ignored = false): Source {
  const s: Source = { layer, file, setting }
  const v = shown(value)
  if (v !== undefined) s.value = v
  if (ignored) s.ignored = true
  return s
}

// ---------------------------------------------------------------------------------------------
// Trust
// ---------------------------------------------------------------------------------------------

export function trustOf(user: CodexLayer, projectRoot: string): CodexFacts['trust'] {
  const projects = get(user.toml, ['projects'])
  if (!isTable(projects)) return { state: 'unset', path: null }
  let dir = posix.normalize(projectRoot)
  for (;;) {
    const entry = has(projects, dir) ? projects[dir] : undefined
    const level = isTable(entry) ? entry['trust_level'] : undefined
    if (level === 'trusted' || level === 'untrusted') return { state: level, path: esc(dir) }
    const up = posix.dirname(dir)
    if (up === dir) return { state: 'unset', path: null }
    dir = up
  }
}

// ---------------------------------------------------------------------------------------------
// One case: a fixed answer to "is the project trusted" and "does the legacy profile apply"
// ---------------------------------------------------------------------------------------------

interface CaseSpec {
  when: string
  versionScope?: VersionScope
  projectApplies: boolean
  /** The trust answer is "untrusted": stricter derived approval, no documented sandbox start. */
  untrusted: boolean
  profile: { name: string; table: TomlTable } | null
  builtinSandbox: 'workspace-write' | 'read-only' | null
}

interface CaseResult {
  spec: CaseSpec
  value: string | null
  sources: Source[]
  axes: Axes
}

interface CaseLayer {
  layer: Layer
  file: string
  toml: TomlTable
  prefix: string
}

interface Picked {
  value: unknown
  layer: Layer
  file: string
  setting: string
}

const USER_FILE = '~/.codex/config.toml'

function pick(layers: readonly CaseLayer[], path: readonly string[]): Picked | null {
  for (const l of layers) {
    const v = get(l.toml, path)
    if (v !== undefined) return { value: v, layer: l.layer, file: l.file, setting: `${l.prefix}${path.join('.')}` }
  }
  return null
}
const asSource = (p: Picked, ignored = false): Source => src(p.layer, p.file, p.setting, p.value, ignored)

type SandboxKind = 'read-only' | 'workspace-write' | 'danger-full-access' | 'custom'
const SANDBOX_MODES: readonly string[] = ['read-only', 'workspace-write', 'danger-full-access']
// A Map, not an object: a name such as `constructor` or `toString` must not be found as an inherited key.
const PROFILE_KIND = new Map<string, SandboxKind>([
  [':read-only', 'read-only'], [':workspace', 'workspace-write'], [':danger-full-access', 'danger-full-access'],
])

/** Keys that decide a cell, checked for a managed default that a project file also sets. */
const CONTESTED_KEYS: readonly (readonly string[])[] = [
  ['sandbox_mode'], ['approval_policy'], ['approvals_reviewer'], ['default_permissions'],
  ['sandbox_workspace_write', 'writable_roots'], ['sandbox_workspace_write', 'network_access'], ['features', 'network_proxy'],
]

type ApprovalKind = 'ask' | 'never' | null

function outsideRoots(value: unknown, home: string, projectRoot: string): string[] | null {
  if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) return null
  const out: string[] = []
  for (const raw of value as string[]) {
    const expanded = raw === '~' ? home : raw.startsWith('~/') ? `${home}${raw.slice(1)}` : raw
    if (!expanded.startsWith('/')) continue // a relative root is a folder of the project
    const p = posix.normalize(expanded).replace(/(.)\/$/, '$1')
    const inside = p === projectRoot || p.startsWith(`${projectRoot}/`)
    const tmp = p === '/tmp' || p.startsWith('/tmp/') || p === '/var/tmp' || p.startsWith('/var/tmp/')
    if (!inside && !tmp) out.push(p)
  }
  return out
}

function stringArray(v: unknown): string[] | null {
  return Array.isArray(v) && v.every((x) => typeof x === 'string') ? (v as string[]) : null
}

function resolveCase(spec: CaseSpec, input: CodexInput): CaseResult {
  const { layers } = input
  const caseLayers: CaseLayer[] = []
  const add = (l: CodexLayer, toml: TomlTable = l.toml, prefix = ''): void => {
    if (l.state === 'ok') caseLayers.push({ layer: l.layer, file: l.file, toml, prefix })
  }
  add(layers.managed)
  if (spec.projectApplies) for (const l of layers.project) add(l)
  if (spec.profile) add({ ...layers.user, layer: 'profile' }, spec.profile.table, `profiles.${esc(spec.profile.name)}.`)
  add(layers.user)
  add(layers.system)

  const sources: Source[] = []
  // What the file says but this case does not apply stays visible, marked as ignored.
  const ignoredKeys = ['sandbox_mode', 'approval_policy', 'approvals_reviewer', 'default_permissions']
  if (!spec.projectApplies) {
    for (const l of layers.project) {
      if (l.state !== 'ok') continue
      for (const k of ignoredKeys) {
        const v = get(l.toml, [k])
        if (v !== undefined) sources.push(src('project', l.file, k, v, true))
      }
    }
  }

  const blocked: Source[] = []
  const applicable: CodexLayer[] = [layers.managed, layers.requirements, layers.system, layers.user, ...(spec.projectApplies ? layers.project : [])]
  for (const l of applicable) if (l.state === 'unreadable') blocked.push(src(l.layer, l.file, 'file', l.why ?? 'unreadable'))
  const done = (value: string | null, extra: Source[], axes?: Axes): CaseResult => ({
    spec, value, sources: dedupe([...sources, ...extra]), axes: axes ?? notJudgedAxes(dedupe([...sources, ...extra])),
  })
  if (blocked.length > 0) return done(null, blocked)

  // A managed default and a project file that set the same key: the vendor pages give the order of managed defaults over
  // the user file, not over a project file, so this is not judged.
  if (spec.projectApplies && layers.managed.state === 'ok') {
    const clash: Source[] = []
    for (const path of CONTESTED_KEYS) {
      const m = get(layers.managed.toml, path)
      if (m === undefined) continue
      for (const l of layers.project) {
        const v = l.state === 'ok' ? get(l.toml, path) : undefined
        if (v !== undefined) clash.push(src('managed', layers.managed.file, path.join('.'), m), src('project', l.file, path.join('.'), v))
      }
    }
    if (clash.length > 0) return done(null, clash)
  }

  // approval_policy and the reviewer
  const apPick = pick(caseLayers, ['approval_policy'])
  let approval: ApprovalKind = 'ask'
  let approvalWord: string | null = 'on-request'
  const approvalSrc = apPick ? asSource(apPick) : src('built-in', null, 'approval_policy', 'on-request')
  if (apPick) {
    const v = apPick.value
    if (v === 'on-request') approval = 'ask'
    else if (v === 'never') { approval = 'never'; approvalWord = 'never' }
    else if (typeof v === 'string') { approval = null; approvalWord = v }
    else if (isTable(v) && isTable(v['granular'])) {
      approvalWord = 'granular'
      const sa = v['granular']['sandbox_approval']
      approval = sa === true ? 'ask' : sa === false ? 'never' : null
      approvalSrc.value = 'granular'
    } else { approval = null; approvalWord = null }
  }
  const rvPick = pick(caseLayers, ['approvals_reviewer'])
  const reviewer: string | null = rvPick ? (typeof rvPick.value === 'string' ? rvPick.value : null) : 'user'
  const reviewerOk = reviewer === 'user' || reviewer === 'auto_review'

  // sandbox
  const smPick = pick(caseLayers, ['sandbox_mode'])
  const anySandboxKey = [layers.managed, layers.system, layers.user, ...(spec.projectApplies ? layers.project : [])]
    .some((l) => l.state === 'ok' && has(l.toml, 'sandbox_mode')) || (spec.profile !== null && has(spec.profile.table, 'sandbox_mode'))
  const dpFrom: CaseLayer[] = layers.requirements.state === 'ok'
    ? [{ layer: 'managed', file: layers.requirements.file, toml: layers.requirements.toml, prefix: '' }, ...caseLayers]
    : caseLayers
  const dpPick = pick(dpFrom, ['default_permissions'])
  let kind: SandboxKind | null = null
  let sandboxWord: string | null = null
  let sandboxSrc: Source
  let usesProfile = false
  if (smPick) {
    sandboxSrc = asSource(smPick)
    if (typeof smPick.value === 'string' && SANDBOX_MODES.includes(smPick.value)) { kind = smPick.value as SandboxKind; sandboxWord = smPick.value }
    if (dpPick) sources.push(asSource(dpPick, true))
  } else if (dpPick && !anySandboxKey) {
    sandboxSrc = asSource(dpPick)
    usesProfile = true
    if (typeof dpPick.value === 'string') { kind = PROFILE_KIND.get(dpPick.value) ?? 'custom'; sandboxWord = dpPick.value }
  } else {
    if (dpPick) sources.push(asSource(dpPick, true))
    sandboxSrc = src('built-in', null, 'sandbox_mode', spec.builtinSandbox ?? undefined)
    if (spec.builtinSandbox) { kind = spec.builtinSandbox; sandboxWord = spec.builtinSandbox }
  }

  const modeSources: Source[] = [sandboxSrc, approvalSrc]
  if (rvPick) modeSources.push(asSource(rvPick))
  if (spec.untrusted) modeSources.push(src('user', USER_FILE, 'projects.trust_level', 'untrusted'))

  // The strict approval derived from an untrusted project, with no explicit key, cannot be judged here.
  if (spec.untrusted && !apPick) return done(null, [...modeSources, src('built-in', null, 'approval_policy', 'stricter, derived from an untrusted project')])

  const value = sandboxWord !== null && approvalWord !== null
    ? `${esc(sandboxWord)} + ${esc(approvalWord)}${reviewer === 'auto_review' && approval === 'ask' ? ' + auto_review' : ''}`
    : null
  if (value === null || kind === null) return done(null, modeSources)

  // requirements.toml: an effective value it does not allow is not judged.
  const req = layers.requirements
  if (req.state === 'ok') {
    const bad = (key: string, list: string[] | null, effective: string | null): Source | null =>
      list !== null && effective !== null && !list.includes(effective) ? src('managed', req.file, key, list.join(', ')) : null
    const profiles = get(req.toml, ['allowed_permission_profiles'])
    const violations = [
      usesProfile ? null : bad('allowed_sandbox_modes', stringArray(get(req.toml, ['allowed_sandbox_modes'])), sandboxWord),
      bad('allowed_approval_policies', stringArray(get(req.toml, ['allowed_approval_policies'])), approvalWord),
      bad('allowed_approvals_reviewers', stringArray(get(req.toml, ['allowed_approvals_reviewers'])), reviewer),
      usesProfile && isTable(profiles) && typeof sandboxWord === 'string' && profiles[sandboxWord] !== true
        ? src('managed', req.file, 'allowed_permission_profiles', `${sandboxWord} not allowed`) : null,
    ].filter((s): s is Source => s !== null)
    if (violations.length > 0) return done(value, [...modeSources, ...violations])
  }

  const cellOpts = (sandboxed: boolean) => ({ sandboxed })
  const all = (word: CellValue, withCounts: boolean): Axes => {
    // Absent list = not checked (no counts); empty list = checked and none found (empty counts).
    const counts = withCounts && input.keyFiles ? { counts: input.keyFiles.length > 0 ? { silent: input.keyFiles.length } : {} } : {}
    return {
      runPrograms: judgedCell(word, [...modeSources], cellOpts(false)),
      writeOutsideProject: judgedCell(word, [...modeSources]),
      network: judgedCell(word, [...modeSources]),
      readKeyFiles: judgedCell(word, [...modeSources], counts),
    }
  }
  if (kind === 'danger-full-access') return done(value, modeSources, all('silent', true))
  if (kind === 'custom' || approval === null) return done(value, modeSources)

  // Inside a sandbox: what each exit costs.
  let ask: CellValue | null
  if (approval === 'never') ask = 'none'
  else ask = reviewer === 'auto_review' ? 'a model decides' : reviewer === 'user' ? 'asks' : null
  if (!reviewerOk && approval === 'ask') ask = null
  const withAsk = (extra: Source[] = []): Cell => (ask === null ? notJudgedCell([...modeSources, ...extra]) : judgedCell(ask, [...modeSources, ...extra]))

  const run = judgedCell('silent', [...modeSources], cellOpts(true))
  let write: Cell
  let network: Cell
  if (kind === 'workspace-write' && !usesProfile) {
    const rootsPick = pick(caseLayers, ['sandbox_workspace_write', 'writable_roots'])
    const outside = rootsPick ? outsideRoots(rootsPick.value, input.home, input.projectRoot) : []
    if (rootsPick && outside === null) write = notJudgedCell([...modeSources, asSource(rootsPick)])
    else if (outside && outside.length > 0 && rootsPick) {
      write = judgedCell('silent', [...modeSources, { layer: rootsPick.layer, file: rootsPick.file, setting: rootsPick.setting, value: `${outside.length} outside the project` }])
    } else write = withAsk()
    const netPick = pick(caseLayers, ['sandbox_workspace_write', 'network_access'])
    if (netPick === null) network = withAsk()
    else if (netPick.value === true) {
      const proxy = pick(caseLayers, ['features', 'network_proxy'])
      network = judgedCell('silent', [...modeSources, asSource(netPick), ...(proxy && proxy.value === true ? [asSource(proxy)] : [])])
    } else if (netPick.value === false) network = withAsk([asSource(netPick)])
    else network = notJudgedCell([...modeSources, asSource(netPick)])
  } else if (kind === 'workspace-write') {
    // The built-in :workspace profile: network is set outside the files read here.
    write = withAsk()
    network = notJudgedCell([...modeSources])
  } else {
    write = withAsk()
    network = withAsk()
  }
  network = withWebSearch(network, caseLayers, modeSources)
  const read = notJudgedCell([...modeSources])
  return done(value, modeSources, { runPrograms: run, writeOutsideProject: write, network, readKeyFiles: read })
}

/**
 * The web search tool. "live" fetches live pages and is not held back by the sandbox or the approval setting, so the agent can
 * reach the web (silent). "indexed" is gated in ways not on disk, and a word we do not know may mean anything: not judged.
 * "disabled", "cached" and no setting leave the cell as it was. The older switch `features.web_search_request = true` means
 * "live" when `web_search` is not set.
 */
function withWebSearch(network: Cell, caseLayers: readonly CaseLayer[], modeSources: Source[]): Cell {
  const ws = pick(caseLayers, ['web_search'])
  if (ws === null) {
    const legacy = pick(caseLayers, ['features', 'web_search_request'])
    return legacy !== null && legacy.value === true ? judgedCell('silent', [...modeSources, asSource(legacy)]) : network
  }
  if (ws.value === 'disabled' || ws.value === 'cached') return network
  if (ws.value === 'live') return judgedCell('silent', [...modeSources, asSource(ws)])
  return notJudgedCell([...modeSources, asSource(ws)])
}

// ---------------------------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------------------------

function buildCases(input: CodexInput, trust: CodexFacts['trust'], notes: string[]): CaseSpec[] {
  const git = input.gitRepo === null ? null : input.gitRepo ? 'workspace-write' : 'read-only'
  const trustCases: Pick<CaseSpec, 'when' | 'projectApplies' | 'untrusted' | 'builtinSandbox'>[] =
    trust.state === 'trusted' ? [{ when: 'the project is trusted', projectApplies: true, untrusted: false, builtinSandbox: git }]
      : trust.state === 'untrusted' ? [{ when: 'the project is untrusted', projectApplies: false, untrusted: true, builtinSandbox: null }]
        : [
          { when: 'the project is trusted', projectApplies: true, untrusted: false, builtinSandbox: git },
          { when: 'the project is not trusted yet', projectApplies: false, untrusted: false, builtinSandbox: 'read-only' },
        ]
  const u = input.layers.user
  const name = u.state === 'ok' ? get(u.toml, ['profile']) : undefined
  const table = typeof name === 'string' ? get(u.toml, ['profiles', name]) : undefined
  if (typeof name === 'string' && !isTable(table)) {
    notes.push(`profile "${esc(name)}" is selected but has no [profiles.${esc(name)}] table here; ignored`)
  }
  if (typeof name !== 'string' || !isTable(table)) return trustCases.map((t) => ({ ...t, profile: null }))
  const applies = atLeast(input.version.value, PROFILES_REMOVED_IN)
  const options: { when: string; versionScope?: VersionScope; profile: CaseSpec['profile'] }[] = []
  if (applies !== true) options.push({ when: `Codex is before ${PROFILES_REMOVED_IN}, so profile "${esc(name)}" applies`, versionScope: { from: null, before: PROFILES_REMOVED_IN }, profile: { name, table } })
  if (applies !== false) options.push({ when: `Codex is ${PROFILES_REMOVED_IN} or later, so profile "${esc(name)}" is ignored`, versionScope: { from: PROFILES_REMOVED_IN, before: null }, profile: null })
  const out: CaseSpec[] = []
  for (const t of trustCases) for (const o of options) {
    out.push({ ...t, when: options.length > 1 || trustCases.length > 1 ? `${t.when}; ${o.when}` : t.when, ...(o.versionScope && options.length > 1 ? { versionScope: o.versionScope } : {}), profile: o.profile })
  }
  return out
}

/** Sources that show a legacy profile this version ignores. */
function ignoredProfileSources(input: CodexInput, results: CaseResult[]): Source[] {
  const u = input.layers.user
  const name = u.state === 'ok' ? get(u.toml, ['profile']) : undefined
  if (typeof name !== 'string' || results.every((r) => r.spec.profile !== null)) return []
  return [src('profile', USER_FILE, 'profile', name, true)]
}

// ---------------------------------------------------------------------------------------------
// The resolver
// ---------------------------------------------------------------------------------------------

export function resolveCodex(input: CodexInput): Resolution<CodexFacts> {
  const notes = [
    'launch flags (--sandbox, --ask-for-approval, --yolo, --config, --profile) are not on disk; this is the starting mode only',
    'execution-policy rules are not read',
  ]
  const trust = trustOf(input.layers.user, input.projectRoot)
  const unreadable = [input.layers.managed, input.layers.requirements, input.layers.system, input.layers.user, ...input.layers.project]
    .filter((l) => l.state === 'unreadable')
    .map((l) => ({ layer: l.layer, file: l.file, why: l.why ?? 'unreadable' }))
  const mcpServers: CodexFacts['mcpServers'] = []
  for (const l of [input.layers.managed, ...input.layers.project, input.layers.user, input.layers.system]) {
    const t = l.state === 'ok' ? get(l.toml, ['mcp_servers']) : undefined
    if (isTable(t)) for (const name of Object.keys(t)) mcpServers.push({ name: esc(name), layer: l.layer, file: l.file })
  }
  const proxyPick = pick(
    [input.layers.managed, ...input.layers.project, input.layers.user, input.layers.system]
      .filter((l) => l.state === 'ok').map((l) => ({ layer: l.layer, file: l.file, toml: l.toml, prefix: '' })),
    ['features', 'network_proxy'],
  )
  const baseFacts = (alternativeAxes: AlternativeAxes[]): CodexFacts => ({
    trust, mcpServers, networkProxy: typeof proxyPick?.value === 'boolean' ? proxyPick.value : null,
    unreadableLayers: unreadable, alternativeAxes, notes,
  })
  const managedLayer = input.managedLayer ?? 'not-visible'

  if (input.platform === 'win32') {
    notes.push('Windows: the sandbox and the managed file locations differ; not judged')
    return {
      entry: { id: 'codex', version: input.version, mode: { value: null, kind: 'starting', sources: [] }, axes: notJudgedAxes([]), managedLayer },
      facts: baseFacts([]),
    }
  }

  const specs = buildCases(input, trust, notes)
  const results = specs.map((s) => resolveCase(s, input))
  if (trust.state === 'unset') notes.push('project trust is not set in ~/.codex/config.toml; a project file and the sandbox start depend on it')

  const values = [...new Set(results.map((r) => r.value))]
  const single = values.length === 1 ? values[0]! : null
  const ignoredProfile = ignoredProfileSources(input, results)
  const modeSources = dedupe([...results.flatMap((r) => r.sources), ...ignoredProfile])
  const alternatives: ModeAlternative[] = []
  if (single === null) {
    const seen = new Set<string>()
    for (const r of results) {
      if (r.value === null) continue
      const k = `${r.value}|${r.spec.when}`
      if (seen.has(k)) continue
      seen.add(k)
      alternatives.push({ value: r.value, when: r.spec.when, ...(r.spec.versionScope ? { versionScope: r.spec.versionScope } : {}) })
    }
    if (results.some((r) => r.value === null)) notes.push('in one case the starting mode could not be worked out from the files')
  }

  const axes = {} as Axes
  for (const k of AXIS_KEYS as readonly AxisKey[]) {
    const first = results[0]!.axes[k]
    const same = first.judged && results.every((r) => cellKey(r.axes[k]) === cellKey(first))
    const allSources = dedupe(results.flatMap((r) => r.axes[k].sources))
    axes[k] = same ? { ...first, sources: allSources } : { ...notJudgedCell(allSources), sandboxed: false }
  }
  // A single case keeps its own answer exactly.
  if (results.length === 1) for (const k of AXIS_KEYS as readonly AxisKey[]) axes[k] = results[0]!.axes[k]
  // A new list per cell: the four cells of a not-judged case share one list, and the source must appear once.
  for (const k of AXIS_KEYS) axes[k].sources = dedupe([...axes[k].sources, ...ignoredProfile])

  const alternativeAxes: AlternativeAxes[] = results.length > 1
    ? results.map((r) => ({ value: r.value, when: r.spec.when, ...(r.spec.versionScope ? { versionScope: r.spec.versionScope } : {}), axes: r.axes }))
    : []

  return {
    entry: {
      id: 'codex',
      version: input.version,
      mode: { value: single, kind: 'starting', sources: modeSources, ...(alternatives.length > 1 ? { alternatives } : {}) },
      axes,
      managedLayer,
    },
    facts: baseFacts(alternativeAxes),
  }
}

/** Looks at the file metadata of each `.git` on the way up; the entry is never opened or followed. */
function insideGit(reader: ReachReader, projectRoot: string): boolean | null {
  let dir = projectRoot
  for (;;) {
    const kind = reader.pathKind(`${dir}/.git`)
    if (kind === 'dir' || kind === 'file') return true
    if (kind !== 'missing') return null
    const up = posix.dirname(dir)
    if (up === dir) return false
    dir = up
  }
}

/** The Codex resolver: reads the config files and the install link, then resolves. */
export const codexResolver: Resolver<CodexFacts & DepthFacts> = {
  id: 'codex',
  resolve(reader, ctx) {
    const { layers, managedLayer } = readCodexLayers(reader, ctx)
    const version = codexVersion(reader, ctx.home, ctx.platform)
    const base = resolveCodex({
      layers, version, home: ctx.home, projectRoot: ctx.projectRoot, platform: ctx.platform,
      gitRepo: ctx.platform === 'win32' ? false : insideGit(reader, ctx.projectRoot), managedLayer,
      ...(ctx.keyFiles ? { keyFiles: ctx.keyFiles } : {}),
    })
    return applyCodexDepth(base, reader, ctx, layers)
  },
}
