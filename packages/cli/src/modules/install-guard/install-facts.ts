/**
 * modules/install-guard: facts about how tool servers, hooks and project packages are installed and started.
 *
 * Static only. Files are read as text and parsed in memory: nothing is run, no registry is asked, no package is looked up.
 * `.npmrc` and `bunfig.toml` are key files and are never opened, so npm's and bun's own install settings are not read (the facts
 * that need them give no answer for an npm or bun project). Facts are yes/no; no command, package name, version or script text ever leaves this file.
 * Which answer is bad lives in the served rows, never here.
 */
import type { PlainFact } from '../fact-rows/index.js'
import type { FactInputs, FactProducer, RawServer } from '../agent-card/facts/inputs.js'
import { classifyLaunch, classifyShellLine, type LaunchForm } from '../agent-card/launch-forms.js'
import { logger } from '../../utils/logger.js'

const LOCK_FILES = ['package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb'] as const
const DEP_LISTS = ['dependencies', 'devDependencies', 'optionalDependencies'] as const
const LIFECYCLE = ['preinstall', 'install', 'postinstall'] as const
const REGISTRY_FORMS = new Set<LaunchForm['form']>(['npm-package', 'python-package', 'container-image', 'git-source'])
const GIT_PIN = /#[0-9a-f]{40}$/i
const GIT_SPEC = /^(?:git\+|git:|github:|gitlab:|bitbucket:|gist:|ssh:|https?:)|^[A-Za-z0-9][\w.-]*\/[\w.-]+(?:#.*)?$/

const yesNo = (key: string, hit: boolean, complete: boolean): PlainFact[] =>
  hit ? [{ kind: 'fact', key, value: 'true' }] : complete ? [{ kind: 'fact', key, value: 'false' }] : []

/** The launch form is a package, image or git source that is not fixed to one exact version. */
const notFixed = (f: LaunchForm | null): boolean => f !== null && REGISTRY_FORMS.has(f.form) && (f.pin === 'not-fixed' || f.pin === 'mutable-tag')
/** The line is not understood: it may still start something unpinned. */
const unjudged = (f: LaunchForm | null): boolean => f !== null && (f.pin === 'opaque' || (f.pin === 'unknown' && f.form !== 'other-program'))

function words(s: RawServer): { command: string; args: string[] } | 'broken' | null {
  const c = s.entry['command']
  const a = s.entry['args']
  if (c === undefined) return null // a remote server: nothing is launched here
  if (typeof c !== 'string') return 'broken'
  if (a !== undefined && (!Array.isArray(a) || !a.every((x) => typeof x === 'string'))) return 'broken'
  return { command: c, args: (a as string[] | undefined) ?? [] }
}

function serverUnpinned(i: FactInputs): PlainFact[] {
  let hit = false
  let ok = i.servers.complete
  for (const s of i.servers.items) {
    const w = words(s)
    if (w === null) continue
    if (w === 'broken') { ok = false; continue }
    const f = classifyLaunch(w.command, w.args)
    if (notFixed(f)) hit = true
    else if (unjudged(f)) ok = false
  }
  return yesNo('install.server.unpinned', hit, ok)
}

function hookUnpinned(i: FactInputs): PlainFact[] {
  let hit = false
  let ok = i.hooks.complete
  for (const h of i.hooks.items) {
    const c = h.hook['command']
    if (c === undefined) continue
    if (typeof c !== 'string') { ok = false; continue }
    if (notFixed(classifyShellLine(c))) hit = true
  }
  return yesNo('install.hook.registry-run-unpinned', hit, ok)
}

// ---- Project package files ---------------------------------------------------------------------------------------------

interface Project {
  /** package.json parsed, or null when it is missing or cannot be read (every fact from it then gives no answer). */
  pkg: Record<string, unknown> | null
  root: string
}

const projects = new WeakMap<FactInputs, Project>()

function project(i: FactInputs): Project {
  const hit = projects.get(i)
  if (hit) return hit
  const out: Project = { pkg: null, root: i.projectRoot }
  const r = i.reader.readText(`${i.projectRoot}/package.json`)
  if (r.state === 'ok') {
    try {
      const v: unknown = JSON.parse(r.text)
      if (v !== null && typeof v === 'object' && !Array.isArray(v)) out.pkg = v as Record<string, unknown>
      else logger.debug('install-guard: package.json is not an object')
    } catch (err) {
      logger.debug(`install-guard: package.json is not valid JSON (${err instanceof Error ? err.name : 'error'})`)
    }
  } else if (r.state === 'unreadable') logger.debug('install-guard: package.json is unreadable')
  projects.set(i, out)
  return out
}

const obj = (v: unknown): Record<string, unknown> | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null)

/** The text of a small project file: the text, null when missing, 'unreadable' otherwise. */
function fileText(i: FactInputs, name: string): string | null | 'unreadable' {
  const r = i.reader.readText(`${i.projectRoot}/${name}`)
  if (r.state === 'ok') return r.text
  if (r.state === 'missing') return null
  logger.debug(`install-guard: ${name} is not readable (${r.state})`)
  return 'unreadable'
}

function lifecycle(i: FactInputs): PlainFact[] {
  const scripts = obj(project(i).pkg?.['scripts'])
  const { pkg } = project(i)
  if (!pkg) return []
  return yesNo('install.script.lifecycle-in-project', scripts !== null && LIFECYCLE.some((k) => typeof scripts[k] === 'string'), true)
}

function allowAllBuilds(i: FactInputs): PlainFact[] {
  const { pkg } = project(i)
  if (!pkg) return []
  const ws = fileText(i, 'pnpm-workspace.yaml')
  const inPkg = obj(pkg['pnpm'])?.['dangerouslyAllowAllBuilds'] === true
  const inWs = typeof ws === 'string' && /^dangerouslyAllowAllBuilds:\s*true\b/m.test(ws)
  return yesNo('install.script.allow-all-builds', inPkg || inWs, ws !== 'unreadable')
}

function releaseAge(i: FactInputs): PlainFact[] {
  const { pkg } = project(i)
  if (!pkg) return []
  const ws = fileText(i, 'pnpm-workspace.yaml')
  const kind = (n: string): string => i.reader.pathKind(`${i.projectRoot}/${n}`)
  const pm = typeof pkg['packageManager'] === 'string' ? pkg['packageManager'] : ''
  const isPnpm = ws !== null || kind('pnpm-lock.yaml') === 'file' || pm.startsWith('pnpm@') || obj(pkg['pnpm']) !== null
  // bunfig.toml can hold registry tokens, so it is a key file and is never opened: a bun project's own setting is not read.
  const isBun = kind('bunfig.toml') !== 'missing' || kind('bun.lock') === 'file' || kind('bun.lockb') === 'file' || pm.startsWith('bun@')
  if (!isPnpm && !isBun) return []
  const inPkg = Number(obj(pkg['pnpm'])?.['minimumReleaseAge']) > 0
  const inWs = typeof ws === 'string' && /^minimumReleaseAge:\s*[1-9]/m.test(ws)
  return yesNo('install.release-age.set', inPkg || inWs, ws !== 'unreadable' && !isBun)
}

/** Every dependency spec of the project, or null when the file lists no dependencies at all. */
function specs(i: FactInputs): string[] | null {
  const { pkg } = project(i)
  if (!pkg) return null
  const lists = DEP_LISTS.map((k) => obj(pkg[k])).filter((l): l is Record<string, unknown> => l !== null)
  if (lists.length === 0) return null
  return lists.flatMap((l) => Object.values(l)).filter((v): v is string => typeof v === 'string')
}

function lockfileAbsent(i: FactInputs): PlainFact[] {
  const s = specs(i)
  if (s === null || s.length === 0) return []
  const kinds = LOCK_FILES.map((n) => i.reader.pathKind(`${i.projectRoot}/${n}`))
  if (kinds.includes('file')) return yesNo('install.lockfile.absent', false, true)
  return kinds.every((k) => k === 'missing') ? yesNo('install.lockfile.absent', true, true) : []
}

function gitSource(i: FactInputs): PlainFact[] {
  const s = specs(i)
  if (s === null) return []
  return yesNo('install.dep.git-source-unpinned', s.some((v) => GIT_SPEC.test(v.trim()) && !GIT_PIN.test(v.trim())), true)
}

function wildcard(i: FactInputs): PlainFact[] {
  const s = specs(i)
  if (s === null) return []
  return yesNo('install.dep.wildcard-version', s.some((v) => /^(?:\*|x|latest)?$/i.test(v.trim())), true)
}

export const installFacts: FactProducer = (i) => [
  ...serverUnpinned(i), ...hookUnpinned(i), ...lifecycle(i), ...allowAllBuilds(i), ...releaseAge(i), ...lockfileAbsent(i), ...gitSource(i), ...wildcard(i),
]
