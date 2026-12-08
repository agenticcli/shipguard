/**
 * manifest-read.ts: bounded reads that refuse a symlink in any path component of the small project files that stack detection looks at
 * (package.json, pyproject.toml, requirements*.txt, ...). Detection is a local, read-only hint: a missing, huge,
 * linked or malformed file is skipped (one warning per file per process) and never fails the scan.
 */
import { lstatSync, readFileSync, readdirSync, statSync } from 'node:fs'
import type { Stats } from 'node:fs'
import { join } from 'node:path'
import { logger } from '../utils/logger.js'

/** Largest manifest read, in bytes. A bigger file is skipped with a warning. */
export const MAX_MANIFEST_BYTES = 512 * 1024

const warned = new Set<string>()

/** Warn once per message in this process (detection runs more than once per scan). */
export function warnOnce(msg: string): void {
  if (warned.has(msg)) return
  warned.add(msg)
  logger.warn(msg)
}

/**
 * lstat of `rel` under `root`, checking every component below the root. A symbolic link in ANY component (not only
 * the last) is returned as that link's stats, so callers see a link and refuse it: an in-root link is refused too
 * (simple and safe: a link can point anywhere). The root itself may be reached through a link (e.g. a /tmp alias).
 * undefined = missing or not walkable.
 */
function lstatBelow(root: string, rel: string): Stats | undefined {
  const parts = rel.split(/[\\/]/).filter((p) => p !== '' && p !== '.')
  if (parts.includes('..')) return undefined
  if (parts.length === 0) return statSync(root, { throwIfNoEntry: false })
  let cur = root
  let st: Stats | undefined
  for (let i = 0; i < parts.length; i++) {
    cur = join(cur, parts[i])
    st = lstatSync(cur, { throwIfNoEntry: false })
    if (!st || st.isSymbolicLink()) return st
    if (i < parts.length - 1 && !st.isDirectory()) return undefined
  }
  return st
}

/** True when `rel` under `root` is a real file (no component is a symbolic link; not a directory). */
export function isRealFile(root: string, rel: string): boolean {
  return lstatBelow(root, rel)?.isFile() ?? false
}

/** True when `rel` under `root` is a real directory (no component is a symbolic link). */
export function isRealDir(root: string, rel: string): boolean {
  return lstatBelow(root, rel)?.isDirectory() ?? false
}

/** Text of a real file under `root`, or null (missing, any component linked, not a file, over the cap, unreadable). */
export function readManifest(root: string, rel: string): string | null {
  try {
    const st = lstatBelow(root, rel)
    if (!st) return null
    if (!st.isFile()) {
      if (st.isSymbolicLink()) warnOnce(`Skipping ${rel}: it is, or sits behind, a symbolic link.`)
      return null
    }
    if (st.size > MAX_MANIFEST_BYTES) {
      warnOnce(`Skipping ${rel}: it is larger than ${MAX_MANIFEST_BYTES / 1024} KB.`)
      return null
    }
    return readFileSync(join(root, rel), 'utf8')
  } catch (err) {
    warnOnce(`Skipping ${rel}: ${err instanceof Error ? err.message : String(err)}`)
    return null
  }
}

/** Names of the entries of a real directory under `root`; [] when it is missing, linked or unreadable. */
export function listDir(root: string, rel: string): string[] {
  try {
    if (!isRealDir(root, rel)) return []
    return readdirSync(join(root, rel)).sort()
  } catch (err) {
    warnOnce(`Skipping ${rel || '.'}: ${err instanceof Error ? err.message : String(err)}`)
    return []
  }
}
