/**
 * scan-mode.ts: which view `shipguard scan [code|pr|agents|full] [path]` was asked for. Pure apart from one folder check.
 *
 * - Two words: the first is the view, the second the project folder.
 * - One word that names a view: that view, here. But a folder of that name in the current folder wins (it was always a path, and
 *   CI and scripts rely on it): the run scans the folder and, at a terminal, says how to get the view.
 * - One word that is not a view: a project folder, as before.
 * - No word: the code view here.
 */
import { statSync } from 'node:fs'
import { join } from 'node:path'
import { logger } from '../utils/logger.js'

export const SCAN_MODES = ['code', 'pr', 'agents', 'full'] as const
export type ScanMode = (typeof SCAN_MODES)[number]

const isMode = (s: string): s is ScanMode => (SCAN_MODES as readonly string[]).includes(s)

export type ParsedScanArgs =
  | { ok: true; mode: ScanMode; path: string | undefined; hint: string | null }
  | { ok: false; message: string }

/** `folderExists` answers for a name in the current folder (replaced in tests). */
export function parseScanArgs(words: readonly string[], folderExists: (name: string) => boolean = defaultFolderExists): ParsedScanArgs {
  const [first, second, ...rest] = words
  if (rest.length > 0) return { ok: false, message: `too many arguments: the form is shipguard scan [${SCAN_MODES.join('|')}] [path]` }
  if (first === undefined) return { ok: true, mode: 'code', path: undefined, hint: null }
  if (second !== undefined) {
    if (!isMode(first)) return { ok: false, message: `"${first}" is not a scan view. The views are ${SCAN_MODES.join(', ')}: shipguard scan [${SCAN_MODES.join('|')}] [path]` }
    return { ok: true, mode: first, path: second, hint: null }
  }
  if (!isMode(first)) return { ok: true, mode: 'code', path: first, hint: null }
  if (folderExists(first)) {
    return { ok: true, mode: 'code', path: first, hint: first === 'agents' ? 'to check agent setup: shipguard scan agents .' : `to run the ${first} view here: shipguard scan ${first} .` }
  }
  return { ok: true, mode: first, path: undefined, hint: null }
}

function defaultFolderExists(name: string): boolean {
  try {
    return statSync(join(process.cwd(), name)).isDirectory()
  } catch (err) {
    // Not there (or not readable): then there is no folder of that name to prefer.
    logger.debug(`scan: no folder named ${name} here: ${(err as Error).message}`)
    return false
  }
}
