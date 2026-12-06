/**
 * modules/virtual-path.ts: files a collector hands the scan that do not live under the scan root.
 *
 * A virtual file has a path under one of five prefixes and NO real path: `path` equals `relativePath`
 * and is never joined with the scan root or opened. Rules and findings see the virtual path only, so
 * no home path or user-level item name ever reaches a finding (collectors use `@agent-home/<kind>/<n>`
 * or a hash). Virtual files feed the Pro rules and the module checks; they are never part of the tree
 * digest, the coverage counts or `filesScanned`.
 */
import { homedir } from 'node:os'
import type { FileInfo } from '@agenticcli/shared'
import { logger } from '../utils/logger.js'

export const VIRTUAL_PREFIXES = ['@agent-home/', '@plugin/', '@pkg/', '@change/', '@mcp-desc/'] as const

export const MAX_VIRTUAL_FILES = 2000
export const MAX_VIRTUAL_FILE_CHARS = 512 * 1024
export const MAX_VIRTUAL_TOTAL_CHARS = 8 * 1024 * 1024
const MAX_PATH_CHARS = 512

/**
 * A virtual file is third-party content (a package, an MCP server's text, a pushed change): it must never be able
 * to silence a finding. The Pro engine reads `shipguard-ignore` comments from the content it is given, so the token is
 * broken here, once, for every virtual file. Real repo files keep their comments (the user wrote those).
 */
function neutraliseSuppression(f: FileInfo): FileInfo {
  return f.content.includes('shipguard-ignore') ? { ...f, content: f.content.replaceAll('shipguard-ignore', 'shipguard_ignore') } : f
}

/**
 * True for a path under a reserved prefix. A REAL repo file under such a folder is handed to the checks and rules as
 * `/<path>` (core/scanner.ts), which is not reserved, so only collector files reach them with this form.
 */
export function isVirtualPath(p: string | undefined): boolean {
  return typeof p === 'string' && VIRTUAL_PREFIXES.some((prefix) => p.startsWith(prefix))
}

/** Why a path is not an acceptable virtual path, or null when it is. */
export function virtualPathProblem(p: unknown): string | null {
  if (typeof p !== 'string' || p.length === 0) return 'empty path'
  if (p.length > MAX_PATH_CHARS) return 'path too long'
  const prefix = VIRTUAL_PREFIXES.find((x) => p.startsWith(x))
  if (!prefix) return 'no virtual prefix'
  const rest = p.slice(prefix.length)
  if (rest.length === 0) return 'nothing after the prefix'
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\\]/.test(rest)) return 'control character or backslash'
  if (rest.startsWith('/') || rest.includes('//')) return 'empty segment'
  if (rest.split('/').some((seg) => seg === '..' || seg === '.')) return 'dot segment'
  const home = homedir()
  if (home.length > 3 && p.includes(home)) return 'contains the home path'
  return null
}

/** One virtual file. Throws on a bad path: a collector bug must be loud, never a silent odd path. */
export function makeVirtualFile(path: string, content: string): FileInfo {
  const problem = virtualPathProblem(path)
  if (problem) throw new Error(`virtual path refused (${problem})`)
  return { path, relativePath: path, content }
}

/**
 * Check what one module's collector returned. A refused or over-cap file is DROPPED with a warning
 * naming the module and the reason (never the path, which may hold a user-level item name).
 */
export interface VirtualBudget {
  files: number
  chars: number
  /** Paths accepted so far in this scan, across modules: a path is accepted once. */
  seen: Set<string>
}

export function newVirtualBudget(): VirtualBudget {
  return { files: MAX_VIRTUAL_FILES, chars: MAX_VIRTUAL_TOTAL_CHARS, seen: new Set() }
}

export function acceptVirtualFiles(moduleId: string, returned: readonly FileInfo[], budget: VirtualBudget): FileInfo[] {
  const accepted: FileInfo[] = []
  const seen = budget.seen
  let refused = 0
  let overCap = 0
  for (const f of returned) {
    const problem = virtualPathProblem(f?.relativePath)
    if (problem || f.path !== f.relativePath || typeof f.content !== 'string' || seen.has(f.relativePath)) {
      refused++
      continue
    }
    if (f.content.length > MAX_VIRTUAL_FILE_CHARS || budget.files <= 0 || budget.chars < f.content.length) {
      overCap++
      continue
    }
    seen.add(f.relativePath)
    budget.files--
    budget.chars -= f.content.length
    accepted.push(neutraliseSuppression(f))
  }
  if (refused > 0) logger.warn(`[shipguard] module ${moduleId}: ${refused} virtual file(s) refused (bad path, duplicate or wrong shape) and not scanned`)
  if (overCap > 0) logger.warn(`[shipguard] module ${moduleId}: ${overCap} virtual file(s) over the size or count cap were not scanned`)
  return accepted
}
