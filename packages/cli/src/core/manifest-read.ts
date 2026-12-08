/**
 * manifest-read.ts: bounded, symlink-refusing reads of the small project files that stack detection looks at
 * (package.json, pyproject.toml, requirements*.txt, ...). Detection is a local, read-only hint: a missing, huge,
 * linked or malformed file is skipped (one warning per file per process) and never fails the scan.
 */
import { lstatSync, readFileSync, readdirSync } from 'node:fs'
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

/** True when the path is a real file (not a symlink, not a directory). */
export function isRealFile(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false })?.isFile() ?? false
}

/** True when the path is a real directory (not a symlink). */
export function isRealDir(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false
}

/** Text of a real file under `root`, or null (missing, linked, not a file, over the cap, unreadable). */
export function readManifest(root: string, rel: string): string | null {
  const file = join(root, rel)
  try {
    const st = lstatSync(file, { throwIfNoEntry: false })
    if (!st) return null
    if (!st.isFile()) {
      if (st.isSymbolicLink()) warnOnce(`Skipping ${rel}: it is a symbolic link.`)
      return null
    }
    if (st.size > MAX_MANIFEST_BYTES) {
      warnOnce(`Skipping ${rel}: it is larger than ${MAX_MANIFEST_BYTES / 1024} KB.`)
      return null
    }
    return readFileSync(file, 'utf8')
  } catch (err) {
    warnOnce(`Skipping ${rel}: ${err instanceof Error ? err.message : String(err)}`)
    return null
  }
}

/** Names of the entries of a real directory under `root`; [] when it is missing, linked or unreadable. */
export function listDir(root: string, rel: string): string[] {
  const dir = join(root, rel)
  try {
    if (!isRealDir(dir)) return []
    return readdirSync(dir).sort()
  } catch (err) {
    warnOnce(`Skipping ${rel || '.'}: ${err instanceof Error ? err.message : String(err)}`)
    return []
  }
}
