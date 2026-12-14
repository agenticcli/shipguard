/**
 * agent-card/version.ts: the agent version, read from the install link on disk.
 *
 * No process is started and nothing goes over the network: the version is the folder name the install
 * link points into (for example ~/.local/bin/claude -> .../claude/versions/2.1.339). Anything else is
 * "unknown", and every resolver then prints both cases instead of guessing.
 */
import { posix } from 'node:path'
import type { ReachReader, VersionInfo } from './axes.js'

/** Version cut points of the Claude Code permission model (vendor pages read 2026-12-13). */
export const CUT_POINTS = {
  /** Built-in auto mode exists from here (macOS, Linux, WSL); before it the built-in start is Manual. */
  autoAvailable: '2.1.228',
  /** `bypassPermissions` and `auto` in a project or local file stop taking effect. */
  projectBypassIgnored: '2.1.257',
  /** subagent `permissionMode: bypassPermissions` under a default or dontAsk parent is ignored. */
  subagentBypassIgnored: '2.1.267',
  /** Built-in start is auto for everyone from here. */
  autoBuiltIn: '2.1.283',
  /** `claude -p` starts in default (not on disk, noted only). */
  printDefault: '2.1.302',
  /** `blockReadsOutsideWorkingDirectories` exists. */
  blockReadsOutside: '2.1.257',
  blockWritesOutside: '2.1.314',
  sandboxHidesCredentials: '2.1.341',
  sandboxAutoAllowNotInAuto: '2.1.345',
} as const

export type Triple = readonly [number, number, number]

/** Strict x.y.z only; anything else is not a version. */
export function parseVersion(text: string): Triple | null {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(text)
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

export function compareVersion(a: string, b: string): number {
  const x = parseVersion(a)
  const y = parseVersion(b)
  if (!x || !y) throw new Error(`not a version: ${!x ? a : b}`)
  for (let i = 0; i < 3; i++) if (x[i]! !== y[i]!) return x[i]! < y[i]! ? -1 : 1
  return 0
}

/** true / false, or null when the version is unknown. */
export function atLeast(version: string | null, cut: string): boolean | null {
  if (version === null || parseVersion(version) === null) return null
  return compareVersion(version, cut) >= 0
}

/** The version in the package file of a package folder, only when the file names that package and holds a strict x.y.z. */
export function packageFileVersion(reader: ReachReader, dir: string, packageName: string): string | null {
  const pkg = reader.readText(`${dir}/package.json`)
  if (pkg.state !== 'ok') return null
  try {
    const j = JSON.parse(pkg.text) as { name?: unknown; version?: unknown }
    return j.name === packageName && typeof j.version === 'string' && parseVersion(j.version) ? j.version : null
  } catch {
    return null // not JSON: the version stays unknown
  }
}

/** Where an install link usually lives, relative to the home folder (native install, npm prefix in the home folder, older local install, bun). */
export const INSTALL_LINKS = ['.local/bin/claude', '.npm-global/bin/claude', '.claude/local/claude', '.bun/bin/claude']
/** Links outside the home folder: Homebrew (macOS and Linux) and system packages. */
export const SYSTEM_LINKS = ['/opt/homebrew/bin/claude', '/usr/local/bin/claude', '/home/linuxbrew/.linuxbrew/bin/claude', '/usr/bin/claude']
export const CLAUDE_PACKAGE = '@anthropic-ai/claude-code'
const PKG = CLAUDE_PACKAGE
const PKG_MARK = `/node_modules/${PKG}`

const VERSION_IN_TARGET = [
  /\/claude[^/]*\/versions\/(\d+\.\d+\.\d+)(?=$|[/.-])/,
  /\/claude-code\/(\d+\.\d+\.\d+)(?=\/|$)/,
  /\/(?:Caskroom|Cellar)\/claude-code(?:@[a-z]+)?\/(\d+\.\d+\.\d+)(?=[/_]|$)/,
]

/** Folders an npm global install lands in (the folder holding `node_modules`), when no link leads there: in the home folder, then outside it. */
export const PACKAGE_HOME_DIRS = ['.npm-global/lib', '.claude/local']
export const PACKAGE_SYSTEM_DIRS = ['/usr/local/lib', '/opt/homebrew/lib', '/usr/lib']
/** Windows only, tried first. */
export const PACKAGE_WINDOWS_DIR = 'AppData/Roaming/npm'

function packageHomes(home: string, platform: NodeJS.Platform): string[] {
  const dirs = [...PACKAGE_HOME_DIRS.map((d) => `${home}/${d}`), ...PACKAGE_SYSTEM_DIRS]
  if (platform === 'win32') dirs.unshift(`${home}/${PACKAGE_WINDOWS_DIR}`)
  return dirs
}

/**
 * The version of the install on disk. Every install place is checked: when two installs say different versions, which one a
 * session starts is not on disk, so the version is unknown and the resolvers print both cases. Installs that agree count once.
 */
export function versionFromInstallLink(reader: ReachReader, home: string, platform: NodeJS.Platform = 'linux'): VersionInfo {
  const found: VersionInfo[] = []
  for (const link of [...INSTALL_LINKS.map((rel) => `${home}/${rel}`), ...SYSTEM_LINKS]) {
    const target = reader.readLink(link)
    if (target === null) continue
    const abs = posix.resolve(posix.dirname(link), target)
    let linked: VersionInfo | null = null
    for (const re of VERSION_IN_TARGET) {
      const m = re.exec(target) ?? re.exec(abs)
      if (m && parseVersion(m[1]!)) {
        linked = { value: m[1]!, source: 'install-link' }
        break
      }
    }
    const at = abs.indexOf(`${PKG_MARK}/`)
    if (linked === null && at >= 0) {
      const v = packageFileVersion(reader, abs.slice(0, at + PKG_MARK.length), PKG)
      if (v !== null) linked = { value: v, source: 'package-file' }
    }
    if (linked !== null) found.push(linked)
  }
  for (const dir of packageHomes(home, platform)) {
    const v = packageFileVersion(reader, `${dir}/node_modules/${PKG}`, PKG)
    if (v !== null) found.push({ value: v, source: 'package-file' })
  }
  if (found.length === 0 || found.some((f) => f.value !== found[0]!.value)) return { value: null, source: 'unknown' }
  return found[0]!
}
