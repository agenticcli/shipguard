/**
 * agent-card/version.ts: the agent version, read from the install link on disk.
 *
 * No process is started and nothing goes over the network: the version is the folder name the install
 * link points into (for example ~/.local/bin/claude -> .../claude/versions/2.1.339). Anything else is
 * "unknown", and every resolver then prints both cases instead of guessing.
 */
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

/** Where an install link usually lives, relative to the home folder. */
const INSTALL_LINKS = ['.local/bin/claude']

const VERSION_IN_TARGET = [
  /\/claude[^/]*\/versions\/(\d+\.\d+\.\d+)(?=$|[/.-])/,
  /\/claude-code\/(\d+\.\d+\.\d+)(?=\/|$)/,
]

export function versionFromInstallLink(reader: ReachReader, home: string): VersionInfo {
  for (const rel of INSTALL_LINKS) {
    const target = reader.readLink(`${home}/${rel}`)
    if (target === null) continue
    for (const re of VERSION_IN_TARGET) {
      const m = re.exec(target)
      if (m && parseVersion(m[1]!)) return { value: m[1]!, source: 'install-link' }
    }
  }
  return { value: null, source: 'unknown' }
}
