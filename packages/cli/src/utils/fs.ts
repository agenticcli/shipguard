import fg, { type Entry as FgEntry } from 'fast-glob'
import { open, readFile, readdir, readlink, realpath, stat } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import type { FileInfo } from '@agenticcli/shared'
import { decodeUtf8Strict } from '@agenticcli/matcher-contract'
import { classifyFile, headLooksLikeRealBinary, HEAD_BYTES } from './classify.js'
import { DEFAULT_IGNORE, classifyIgnored, isDirectoryRule, isShipguardArtifactPath, type IgnoreRule } from '../core/ignore.js'
import { listGitIgnored } from '../core/git.js'
import { logger } from './logger.js'

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Default max size for a single file (512 KB). Files larger than this are skipped entirely. */
export const DEFAULT_MAX_FILE_SIZE_BYTES = 512 * 1024

/**
 * Largest text file (8 MB) that is still scanned. A text file over the per-file size cap, up to this size, is read
 * in overlapping chunks instead of being skipped (plan v9 WP-10). Above it the file is skipped as FILE_TOO_LARGE.
 */
export const DEFAULT_MAX_CHUNKED_FILE_BYTES = 8 * 1024 * 1024

/** Characters two neighbouring chunks share, so a key or a key block cut by a chunk edge is whole in one of them. */
export const CHUNK_OVERLAP_CHARS = 8 * 1024

/** Default max cumulative bytes across all files (256 MB). Collection stops if exceeded. */
export const DEFAULT_MAX_TOTAL_BYTES = 256 * 1024 * 1024

/** Default max number of files to collect. Collection stops if exceeded. */
export const DEFAULT_MAX_FILES = 5000

// The default ignore list now lives in core/ignore.ts (one list for the full scan and --changed).
export { DEFAULT_IGNORE }

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ReadFilesOptions {
  /** Max size for a single file in bytes (default: DEFAULT_MAX_FILE_SIZE_BYTES). */
  maxFileSizeBytes?: number
  /** Max cumulative bytes across all files (default: DEFAULT_MAX_TOTAL_BYTES). */
  maxTotalBytes?: number
  /** Max number of files to collect (default: DEFAULT_MAX_FILES). */
  maxFiles?: number
  /** Largest text file read in chunks when it is over maxFileSizeBytes (default: DEFAULT_MAX_CHUNKED_FILE_BYTES). */
  maxChunkedFileBytes?: number
  /**
   * Optional progress callback invoked after each file is accepted (or skipped).
   * @param current  - files processed so far (accepted + skipped)
   * @param total    - total files discovered (before filtering)
   * @param file     - relative path of the current file being processed
   */
  onProgress?: (current: number, total: number, file: string) => void
  /**
   * The complete ignore rule list (defaults + ShipGuard's own artifacts + policy). When omitted the
   * defaults are used and the `ignorePatterns` argument of readFiles counts as user rules.
   */
  ignoreRules?: IgnoreRule[]
  /**
   * Scan files that .gitignore hides (default false). Git-ignored files are not part of what is
   * committed or shipped; they are skipped, counted in `ignoredByDefault` and never silent. A tracked
   * file is never skipped, and outside a git work tree nothing is skipped.
   */
  includeGitIgnored?: boolean
}

/** One entry of `coverage.ignoredByDefault`. */
export interface IgnoredByDefaultEntry {
  pattern: string
  files?: number
  present?: boolean
}

export interface ReadFilesResult {
  /**
   * One FileInfo per READING. Almost always one per path; a path with several plausible readings
   * (UTF-8 with NUL-to-space, UTF-16, byte-wise ASCII) appears once per reading, same relativePath.
   */
  files: FileInfo[]
  /** Number of distinct paths in `files`. */
  acceptedPaths: number
  /** Count of files skipped because they exceeded maxFileSizeBytes. DEGRADED (FILE_TOO_LARGE). */
  skippedTooLarge: number
  /** Relative paths of the oversized files (capped, sorted). */
  skippedTooLargeFiles: string[]
  /** Real binaries (magic bytes AND mostly non-printable). NORMAL, not degraded. */
  skippedBinary: number
  skippedBinaryFiles: string[]
  /** Subset of skippedBinary decided from the first 4,096 bytes only (files over the size cap). */
  skippedBinaryHeadOnly: number
  /** NUL/control data that no reading explains and with no real-binary evidence. DEGRADED. */
  skippedUnknownBinary: number
  skippedUnknownBinaryFiles: string[]
  /** FIFO, socket, device: hold no stored content. NORMAL, not degraded. */
  skippedSpecial: number
  skippedSpecialFiles: string[]
  /** Symlinks not followed (privacy), all of them. Inside the root: a note (SYMLINK_SKIPPED); outside: a stop (SYMLINK_OUTSIDE_ROOT). */
  skippedSymlinks: number
  skippedSymlinkFiles: string[]
  /** The subset of skippedSymlinks that points outside the scan root or cannot be resolved. A stop. */
  skippedSymlinkOutside: number
  skippedSymlinkOutsideFiles: string[]
  /** Text files over the size cap that were read in chunks (not skipped, not degraded). Never silent: SHIPGUARD_DEBUG names them. */
  chunkedFiles: number
  chunkedFileNames: string[]
  /** Symlinks whose target is inside the scan root and already scanned under its own path: not a hole, not degraded. */
  symlinksCovered: number
  symlinksCoveredFiles: string[]
  /** Files read with NUL bytes turned into spaces. */
  nulSubstituted: number
  nulSubstitutedFiles: string[]
  /** Files read as UTF-16. */
  utf16Decoded: number
  /** Files scanned under more than one plausible (non-ASCII) reading. */
  multiReading: number
  /** SQLite/TAR files scanned through their ASCII strings. */
  asciiStrings: number
  /** Real binaries under the cap whose printable strings (runs of 8+) were scanned; still in skippedBinary. */
  binaryStringsScanned: number
  /** ShipGuard's own artifacts (the root .gitignore holding only its `.shipguard/` line). Not scanned, not in `discovered`. */
  selfArtifacts: number
  selfArtifactFiles: string[]
  /** true if collection was stopped early because maxTotalBytes or maxFiles was hit. DEGRADED. */
  truncated: boolean
  truncatedBy?: 'maxFiles' | 'maxTotalBytes'
  /** Candidates that were never reached because of the cap. */
  notReached: number
  /** Candidate files after the ignore rules (accepted + every skip + notReached). */
  discovered: number
  /** Default ignore rules that matched; directory rules are `present` and never walked. */
  ignoredByDefault: IgnoredByDefaultEntry[]
  /** Files matched by the policy's ignore.paths. */
  ignoredByUser: number
  /** Files that could not be decoded as valid UTF-8 (or UTF-16 with a BOM). DEGRADED (INVALID_UTF8). */
  invalidUtf8Files: Array<{ relativePath: string; reason: string }>
  /** Files that could not be read at all, or whose NAME is not valid UTF-8. DEGRADED (UNREADABLE_FILE). */
  unreadableFiles: string[]
  /** How many of `unreadableFiles` are there because the file name is not valid UTF-8. */
  unaddressableCount: number
  /** Bytes read so far (cap bookkeeping; not part of any public output). */
  bytesRead: number
}

const BUILT_IN_IGNORE = new Set(DEFAULT_IGNORE)

/**
 * Only the built-in ignore patterns (constants of this program) are glob syntax handed to fast-glob,
 * and so to its glob library (picomatch). A "default" rule that came from the scanned project's own
 * policy (report.output, history.path: ShipGuard's artifact paths) is a file path, not a pattern:
 * its extglob, bracket, brace and negation characters are escaped, so project-controlled text can
 * never be compiled as an extglob there. `*` is kept (the per-run folder rule ends in `/**`).
 * This is what makes the OpenVEX statement "picomatch: not reachable" true.
 */
export function literalizeGlobPattern(pattern: string): string {
  return BUILT_IN_IGNORE.has(pattern) ? pattern : pattern.replace(/[()[\]{}!+@?\\]/g, '\\$&')
}

/** The `coverage.ignoredByDefault` entry that counts files skipped because git ignores them. */
export const GIT_IGNORED_PATTERN = '.gitignore (git-ignored files)'

/** Cap on how many skipped file names we retain for the warning. */
export const MAX_SKIPPED_NAMES = 50

export function createReadState(): ReadFilesResult {
  return {
    files: [], acceptedPaths: 0,
    skippedTooLarge: 0, skippedTooLargeFiles: [],
    skippedBinary: 0, skippedBinaryFiles: [], skippedBinaryHeadOnly: 0,
    skippedUnknownBinary: 0, skippedUnknownBinaryFiles: [],
    skippedSpecial: 0, skippedSpecialFiles: [],
    skippedSymlinks: 0, skippedSymlinkFiles: [], skippedSymlinkOutside: 0, skippedSymlinkOutsideFiles: [],
    chunkedFiles: 0, chunkedFileNames: [], symlinksCovered: 0, symlinksCoveredFiles: [],
    nulSubstituted: 0, nulSubstitutedFiles: [],
    utf16Decoded: 0, multiReading: 0, asciiStrings: 0, binaryStringsScanned: 0, selfArtifacts: 0, selfArtifactFiles: [],
    truncated: false, notReached: 0, discovered: 0,
    ignoredByDefault: [], ignoredByUser: 0,
    invalidUtf8Files: [], unreadableFiles: [], unaddressableCount: 0,
    bytesRead: 0,
  }
}

function pushName(list: string[], name: string): void {
  if (list.length < MAX_SKIPPED_NAMES) list.push(name)
}

// ---------------------------------------------------------------------------
// One candidate file: shared by the full scan and the `--changed` scan
// ---------------------------------------------------------------------------

export interface Candidate {
  /** Where to read the bytes (already resolved/contained by the caller when needed). */
  readPath: string
  /** The path stored in FileInfo.path. */
  path: string
  /** Project-relative path (what findings and coverage report). */
  rel: string
}

async function readHead(path: string): Promise<Buffer> {
  const fh = await open(path, 'r')
  try {
    const buf = Buffer.alloc(HEAD_BYTES)
    const { bytesRead } = await fh.read(buf, 0, HEAD_BYTES, 0)
    return buf.subarray(0, bytesRead)
  } finally {
    await fh.close()
  }
}

/**
 * Cut one long text into overlapping pieces of about `size` characters, so no piece is too big to scan and a
 * key sitting on a cut is whole in at least one piece. Pieces cut at a line end where they can. Every piece
 * after the first is padded with one `\n` per line before it, so a finding's line number is the real line in
 * the file (the pieces stay plain strings; nothing downstream has to know). Pure.
 */
export function chunkText(text: string, size: number, overlap: number = Math.min(CHUNK_OVERLAP_CHARS, Math.floor(size / 4))): string[] {
  if (text.length <= size || size < 4) return [text]
  const pieces: string[] = []
  let start = 0
  let counted = 0 // text[0..counted) already counted into lineBase
  let lineBase = 0
  for (;;) {
    let end = Math.min(text.length, start + size)
    if (end < text.length) {
      const nl = text.lastIndexOf('\n', end - 1)
      if (nl >= start + Math.floor(size / 2)) end = nl + 1
      else if (isHighSurrogate(text.charCodeAt(end - 1))) end--
    }
    for (let i = text.indexOf('\n', counted); i >= 0 && i < start; i = text.indexOf('\n', i + 1)) lineBase++
    counted = start
    pieces.push((lineBase > 0 ? '\n'.repeat(lineBase) : '') + text.slice(start, end))
    if (end >= text.length) return pieces
    let next = Math.max(end - overlap, start + Math.floor(size / 2))
    const nl = text.indexOf('\n', next)
    if (nl >= 0 && nl < end - 1) next = nl + 1 // begin the next piece on a line start when one is in the overlap
    else if (isLowSurrogate(text.charCodeAt(next))) next++
    start = next
  }
}

const isHighSurrogate = (c: number): boolean => c >= 0xd800 && c <= 0xdbff
const isLowSurrogate = (c: number): boolean => c >= 0xdc00 && c <= 0xdfff

/**
 * Where a symlink really points, as a project-relative path, or null when the target is outside the scan
 * root, missing, or cannot be resolved. Reads no file content. A link that points inside the root is not a
 * hole: its target is scanned under its own path (plan v9 WP-10, judge F5).
 */
export async function symlinkTargetInRoot(rootDir: string, rel: string): Promise<string | null> {
  try {
    const root = await realpath(rootDir)
    const target = await realpath(join(rootDir, rel))
    if (target === root || !target.startsWith(root.endsWith(sep) ? root : root + sep)) return null
    return relative(root, target).split(sep).join('/')
  } catch (err: unknown) {
    logger.debug(`[shipguard] symlink ${rel} not resolved (kept as not scanned): ${err instanceof Error ? err.message : String(err)}`)
    return null
  }
}

/**
 * True when a symlink stays inside the scan root: it resolves to a path under the root, or it is dangling and its
 * link text (readlink) resolves under the root. False when it points outside, loops, or cannot be resolved (deny by
 * default). Only the link and its path are read, never the content of the target. A link is never followed.
 */
export async function symlinkStaysInRoot(rootDir: string, rel: string): Promise<boolean> {
  const rootSep = (r: string): string => (r.endsWith(sep) ? r : r + sep)
  try {
    const root = await realpath(rootDir)
    const link = join(rootDir, rel)
    try {
      const target = await realpath(link)
      return target === root || target.startsWith(rootSep(root))
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
      // Dangling: nothing is behind it to hide. Where the link text points decides.
      const resolved = resolve(await realpath(dirname(link)), await readlink(link))
      return resolved === root || resolved.startsWith(rootSep(root))
    }
  } catch (err: unknown) {
    logger.debug(`[shipguard] symlink ${rel} not resolved (treated as pointing outside the root): ${err instanceof Error ? err.message : String(err)}`)
    return false
  }
}

/** Which cap (if any) says collection must stop now. maxFiles counts accepted PATHS, not readings. */
export function capReached(
  state: ReadFilesResult,
  limits: { maxFiles: number; maxTotalBytes: number },
): 'maxFiles' | 'maxTotalBytes' | null {
  if (state.acceptedPaths >= limits.maxFiles) return 'maxFiles'
  if (state.bytesRead >= limits.maxTotalBytes) return 'maxTotalBytes'
  return null
}

/**
 * Read, classify and record ONE file. The single place where bytes become text, so the full scan
 * and the `--changed` scan cannot drift apart again. Never throws: a read failure is
 * recorded under unreadableFiles (DEGRADED, never silently skipped).
 */
/** True when a root .gitignore holds only the line(s) ShipGuard's history store adds (`.shipguard/`). */
function isShipguardOnlyGitignore(buffer: Buffer): boolean {
  const lines = buffer.toString('utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0)
  return lines.length > 0 && lines.every((l) => l === '.shipguard/' || l === '.shipguard')
}

export async function readCandidate(
  state: ReadFilesResult,
  c: Candidate,
  maxFileSizeBytes: number,
  maxChunkedFileBytes: number = DEFAULT_MAX_CHUNKED_FILE_BYTES,
): Promise<void> {
  try {
    // Size cap first: never allocate a buffer for a file past the chunk ceiling.
    const fileStat = await stat(c.readPath)
    const oversized = fileStat.size > maxFileSizeBytes
    if (oversized) {
      // Head-read shortcut (plan D4): only a magic value AND a head that FAILS strict UTF-8 after
      // the magic bytes is a real large asset.
      const head = await readHead(c.readPath)
      if (headLooksLikeRealBinary(head)) {
        state.skippedBinary++
        state.skippedBinaryHeadOnly++
        pushName(state.skippedBinaryFiles, c.rel)
        return
      }
      // Anything else over the cap but within the chunk ceiling is read whole and scanned in chunks (WP-10).
      // Past the ceiling it is FILE_TOO_LARGE (degraded), as before.
      if (fileStat.size > Math.max(maxChunkedFileBytes, maxFileSizeBytes)) {
        state.skippedTooLarge++
        pushName(state.skippedTooLargeFiles, c.rel)
        return
      }
    }

    const buffer = await readFile(c.readPath)
    if ((c.rel === '.gitignore' || c.rel.endsWith('/.gitignore')) && isShipguardOnlyGitignore(buffer)) {
      // ShipGuard wrote this itself (history store courtesy line). It is not the project's content:
      // do not count it as scanned, or the second scan of an empty folder would look scanned.
      state.selfArtifacts++
      pushName(state.selfArtifactFiles, c.rel)
      state.discovered = Math.max(0, state.discovered - 1)
      return
    }
    const result = classifyFile(new Uint8Array(buffer))
    switch (result.kind) {
      case 'binary':
        // Counted as a binary (not "scanned"), but its printable strings go through the rules too.
        state.skippedBinary++
        pushName(state.skippedBinaryFiles, c.rel)
        if (result.strings) {
          state.files.push({ path: c.path, content: result.strings.text, relativePath: c.rel })
          state.binaryStringsScanned++
          state.bytesRead += buffer.length
        }
        return
      case 'unknown-binary':
        state.skippedUnknownBinary++
        pushName(state.skippedUnknownBinaryFiles, c.rel)
        return
      case 'invalid-text':
        // Do NOT scan garbage: the caller degrades (INVALID_UTF8).
        state.invalidUtf8Files.push({ relativePath: c.rel, reason: result.reason })
        return
      case 'text': {
        for (const reading of result.texts) {
          for (const piece of oversized ? chunkText(reading.text, maxFileSizeBytes) : [reading.text]) {
            state.files.push({ path: c.path, content: piece, relativePath: c.rel, ...(oversized && { chunk: true as const }) })
          }
        }
        if (oversized) {
          state.chunkedFiles++
          pushName(state.chunkedFileNames, c.rel)
          logger.debug(`[shipguard] ${c.rel} is over the ${maxFileSizeBytes}-byte file cap: scanned in chunks`)
        }
        state.acceptedPaths++
        state.bytesRead += buffer.length
        const nonAscii = result.texts.filter((t) => t.encoding !== 'ascii' && !t.invisibleStripped)
        if (result.texts.some((t) => t.encoding === 'utf16le' || t.encoding === 'utf16be')) state.utf16Decoded++
        if (result.texts.some((t) => t.nulSubstituted)) {
          state.nulSubstituted++
          pushName(state.nulSubstitutedFiles, c.rel)
        }
        if (nonAscii.length >= 2) state.multiReading++
        if (result.stringsOnly) state.asciiStrings++
        return
      }
    }
  } catch (err: unknown) {
    // Unreadable file (permission error, deleted during scan, I/O error, ...): accumulated so the
    // scanner can mark the result DEGRADED (a skipped file is an incomplete scan, NEVER safe).
    const detail = err instanceof Error ? err.message : String(err)
    logger.warn(`[shipguard] Could not read file ${c.rel}: ${detail}`)
    state.unreadableFiles.push(c.rel)
  }
}

// ---------------------------------------------------------------------------
// File names that are not valid UTF-8
// ---------------------------------------------------------------------------

/**
 * fast-glob hands back names decoded lossily, so a file `a\xFF.env` shows up as `a�.env` and
 * addresses a DIFFERENT file (a clean sibling with a real U+FFFD, or nothing). For every path that
 * contains U+FFFD, re-list the folder as raw bytes: an entry whose name is not valid UTF-8 can never
 * be addressed safely, so it is recorded (degraded UNREADABLE_FILE) and never read as its sibling.
 * A listed path stays only if a genuinely valid entry with that exact name exists.
 */
async function resolveUndecodableNames(
  rootDir: string,
  paths: string[],
): Promise<{ kept: string[]; bad: string[] }> {
  const kept: string[] = []
  const bad: string[] = []
  const checked = new Map<string, boolean>() // display path -> a valid exact entry exists
  for (const p of paths) {
    if (!p.includes('�')) {
      kept.push(p)
      continue
    }
    const segs = p.split('/')
    let prefix = ''
    let drop = false
    for (const seg of segs) {
      const display = prefix + seg
      if (seg.includes('�')) {
        let validExists = checked.get(display)
        if (validExists === undefined) {
          validExists = false
          try {
            const names = await readdir(join(rootDir, prefix), { encoding: 'buffer' })
            for (const raw of names) {
              if (raw.toString('utf8') !== seg) continue
              if (decodeUtf8Strict(raw).ok) validExists = true
              else bad.push(display)
            }
          } catch (err: unknown) {
            logger.warn(`[shipguard] Could not list ${prefix || '.'} to verify file names: ${err instanceof Error ? err.message : String(err)}`)
            bad.push(display)
          }
          checked.set(display, validExists)
        }
        if (!validExists) {
          drop = true
          break
        }
      }
      prefix = display + '/'
    }
    if (!drop) kept.push(p)
  }
  return { kept, bad }
}

// ---------------------------------------------------------------------------
// Folders fast-glob saw but did not enter
// ---------------------------------------------------------------------------

type ProbeEntry = Pick<FgEntry, 'path' | 'dirent'>

/**
 * Compare the directory entries fast-glob reported with the folders it actually descended into
 * (a folder is "entered" when some other entry lies under it). A folder that was seen but not
 * entered is re-listed directly with its own fast-glob run (cwd = the folder), recursively. If that
 * listing throws, the folder is returned in `bad` (UNREADABLE_FILE, degraded). An empty folder lists
 * nothing and costs nothing. Names holding U+FFFD are left to resolveUndecodableNames.
 */
async function recoverUnenteredDirs(
  rootDir: string,
  entries: ProbeEntry[],
  patterns: string[],
  isDefaultIgnored: (rel: string) => boolean,
): Promise<{ entries: ProbeEntry[]; bad: string[] }> {
  const out: ProbeEntry[] = []
  const bad: string[] = []
  const visit = async (base: string, list: ProbeEntry[]): Promise<void> => {
    const parents = new Set<string>()
    for (const e of list) {
      const i = e.path.lastIndexOf('/')
      if (i > 0) parents.add(e.path.slice(0, i))
    }
    for (const e of list) {
      if (!e.dirent.isDirectory() || e.path.includes('�') || parents.has(e.path)) continue
      const rel = base ? `${base}/${e.path}` : e.path
      if (isDefaultIgnored(rel)) continue
      let sub: FgEntry[]
      try {
        sub = (await fg(patterns, {
          cwd: join(rootDir, rel), dot: true, absolute: false, onlyFiles: false, followSymbolicLinks: false, objectMode: true,
        })) as FgEntry[]
      } catch (err: unknown) {
        logger.warn(`[shipguard] Could not list folder ${rel}: ${err instanceof Error ? err.message : String(err)}`)
        bad.push(rel)
        continue
      }
      const prefixed = sub
        .map((s) => ({ path: `${rel}/${s.path}`, dirent: s.dirent }))
        .filter((s) => !isDefaultIgnored(s.path))
      out.push(...prefixed)
      await visit(rel, sub)
    }
  }
  await visit('', entries)
  return { entries: out, bad }
}

// ---------------------------------------------------------------------------
// Counting what the ignore rules removed (never silent)
// ---------------------------------------------------------------------------

async function countIgnored(
  rootDir: string,
  rules: IgnoreRule[],
): Promise<{ ignoredByDefault: IgnoredByDefaultEntry[] }> {
  const defaults = rules.filter((r) => r.by === 'default')
  const dirRules = defaults.filter((r) => isDirectoryRule(r.pattern))
  const fileRules = defaults.filter((r) => !isDirectoryRule(r.pattern))
  const dirPatterns = dirRules.map((r) => r.pattern)
  const ignoredByDefault: IgnoredByDefaultEntry[] = []

  // Directory rules: one stat each. The folder is never walked.
  for (const r of dirRules) {
    try {
      const st = await stat(join(rootDir, r.pattern.slice(0, -3)))
      if (st.isDirectory()) ignoredByDefault.push({ pattern: r.pattern, present: true })
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException).code
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        logger.warn(`[shipguard] Could not check ignored folder ${r.pattern}: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
  }

  // File rules (root-level globs such as *.log): one cheap pass.
  if (fileRules.length > 0) {
    const hits = await fg(fileRules.map((r) => r.pattern), {
      cwd: rootDir, dot: true, onlyFiles: true, followSymbolicLinks: false, ignore: dirPatterns,
    })
    const counts = new Map<string, number>()
    for (const h of hits) {
      const rule = classifyIgnored(h, fileRules)
      if (rule) counts.set(rule.pattern, (counts.get(rule.pattern) ?? 0) + 1)
    }
    for (const r of fileRules) {
      const files = counts.get(r.pattern)
      if (files) ignoredByDefault.push({ pattern: r.pattern, files })
    }
  }

  return { ignoredByDefault }
}

/**
 * The documented cross-platform traversal order.
 *
 * Verbatim: "Sort-before-cap deterministic traversal (documented cross-platform ordering
 * before the 5,000-file ceiling applies)."
 *
 * WHY: `fast-glob` returns paths in whatever order the filesystem hands them back. That is
 * not the same on ext4, APFS and NTFS, and it is not even stable across runs on some of
 * them. Once `maxFiles`/`maxTotalBytes` truncates collection, traversal order stops being
 * an implementation detail and becomes POLICY: the same repository on two machines scans a
 * DIFFERENT subset of files and can produce a different verdict.
 *
 * The order: byte-wise ascending comparison of the project-relative path, using plain `<`
 * on UTF-16 code units. Deliberately NOT `localeCompare` - that is locale-sensitive, so it
 * would reintroduce exactly the machine-dependence this removes.
 *
 * This is also a precondition for the boundary/scale round: a test that
 * plants a finding at position 4,999 / 5,000 / 5,001 is only reproducible if position means
 * the same thing everywhere.
 */
export function compareScanPaths(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

// ---------------------------------------------------------------------------
// Core function
// ---------------------------------------------------------------------------

export async function readFiles(
  rootDir: string,
  patterns: string[] = ['**/*'],
  ignorePatterns: string[] = [],
  options: ReadFilesOptions = {},
): Promise<ReadFilesResult> {
  const maxFileSizeBytes = options.maxFileSizeBytes ?? DEFAULT_MAX_FILE_SIZE_BYTES
  const maxTotalBytes = options.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES
  const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES
  const maxChunkedFileBytes = options.maxChunkedFileBytes ?? DEFAULT_MAX_CHUNKED_FILE_BYTES
  const { onProgress } = options

  const rules: IgnoreRule[] = (options.ignoreRules ?? [
    ...DEFAULT_IGNORE.map((pattern): IgnoreRule => ({ pattern, by: 'default' })),
    ...ignorePatterns.map((pattern): IgnoreRule => ({ pattern, by: 'user' })),
  ]).map((r) => (r.by === 'default' ? { ...r, pattern: literalizeGlobPattern(r.pattern) } : r))
  // Only the DEFAULT rules prune the walk. The policy's own ignore.paths are applied right after,
  // with the same helper `--changed` uses, so the files they remove can be COUNTED (ignoredByUser)
  // instead of vanishing.
  const defaultRules = rules.filter((r) => r.by === 'default')
  const userRules = rules.filter((r) => r.by === 'user')
  const allIgnore = defaultRules.map((r) => r.pattern)
  const notUserIgnored = (p: string): boolean => userRules.length === 0 || classifyIgnored(p, userRules) === null

  const listedAll = await fg(patterns, {
    cwd: rootDir,
    ignore: allIgnore,
    dot: true,
    absolute: false,
    onlyFiles: true,
    // Privacy moat: NEVER follow symlinks. A symlink inside the project pointing out of the root
    // (e.g. `ln -s /home escape`) would otherwise cause the scan to descend out-of-tree. fast-glob
    // defaults this to true, so it is load-bearing that we set it false explicitly.
    followSymbolicLinks: false,
  })

  // Symlinks and special files: what fast-glob's onlyFiles:true silently drops. This second pass
  // walks the identical pattern/ignore space with onlyFiles:false + objectMode:true so the dirent is
  // available. It reads no file content; its ONLY purpose is to NAME every entry the primary call
  // swallowed: symlinks (privacy: never followed -> DEGRADED) and FIFO/socket/device (no stored
  // content -> counted, not degraded).
  const probeAll = await fg(patterns, {
    cwd: rootDir,
    ignore: allIgnore,
    dot: true,
    absolute: false,
    onlyFiles: false,
    followSymbolicLinks: false,
    objectMode: true,
  })
  // Folders fast-glob SAW but never entered (a name its `**` matcher cannot match, for example a line
  // break in it) would drop everything inside them. Re-list each one directly; one that cannot be
  // listed is unreadable (degraded). Class-level: no character is special-cased.
  const recovered = await recoverUnenteredDirs(rootDir, probeAll, patterns, (p) => classifyIgnored(p, defaultRules) !== null)
  const extraFiles = recovered.entries.filter((e) => e.dirent.isFile()).map((e) => e.path)
  const listedWithRecovered = [...listedAll, ...extraFiles]
  // Git-ignored files (untracked, hidden by .gitignore): not part of the project's committed content.
  const gitIgnored = options.includeGitIgnored === true ? null : listGitIgnored(rootDir, (m) => logger.warn(m))
  const notGitIgnored = (p: string): boolean => gitIgnored === null || !gitIgnored.isIgnored(p)
  const listedNoUser = listedWithRecovered.filter(notUserIgnored)
  // ShipGuard's own artifacts at any depth (.shipguard/ history and reports) are never project content.
  const listedAfterArtifacts = listedNoUser.filter((p) => !isShipguardArtifactPath(p))
  const selfArtifactCount = listedNoUser.length - listedAfterArtifacts.length
  const listed = listedAfterArtifacts.filter(notGitIgnored)
  const gitIgnoredCount = listedAfterArtifacts.length - listed.length

  // Names that are not valid UTF-8 must never be read as a different file (see above).
  const named = await resolveUndecodableNames(rootDir, [...new Set(listed)])
  const filePaths = named.kept
  // SORT BEFORE THE CAP. Must happen before the collection loop below.
  filePaths.sort(compareScanPaths)

  const probeEntries = [...probeAll, ...recovered.entries].filter((e) => notUserIgnored(e.path) && notGitIgnored(e.path) && !isShipguardArtifactPath(e.path))
  const state = createReadState()
  const symlinkPaths = probeEntries.filter((e) => e.dirent.isSymbolicLink()).map((e) => e.path).sort(compareScanPaths)
  const specialPaths = probeEntries
    .filter((e) => e.dirent.isFIFO() || e.dirent.isSocket() || e.dirent.isCharacterDevice() || e.dirent.isBlockDevice())
    .map((e) => e.path)
    .sort(compareScanPaths)
  state.skippedSpecial = specialPaths.length
  state.skippedSpecialFiles = specialPaths.slice(0, MAX_SKIPPED_NAMES)
  // Symlinks are sorted out after the files are read: one that points at a file or folder inside the scan
  // root which was scanned under its own path hides nothing (see settleSymlinks below).

  // FOLDER names that are not valid UTF-8: fast-glob cannot open `d\xFF/` (its lossy path `d<U+FFFD>`
  // does not exist), so no file under it was listed and the file-level check above never ran. The
  // directory entries of this pass do carry the lossy name: re-list their parents as bytes. A folder
  // whose real name is not valid UTF-8 is unreadable (its contents are unreachable by exact path),
  // so it is DEGRADED the same way as a bad file name (UNREADABLE_FILE; one entry per folder).
  const dirNames = probeEntries.filter((e) => e.dirent.isDirectory() && e.path.includes('�')).map((e) => e.path)
  const dirNamed = await resolveUndecodableNames(rootDir, [...new Set(dirNames)])
  const badAll = [...new Set([...named.bad, ...dirNamed.bad, ...recovered.bad])].sort(compareScanPaths)

  // File names that are not valid UTF-8: unreadable by exact path, so DEGRADED.
  for (const display of badAll) {
    state.unreadableFiles.push(display)
    state.unaddressableCount++
  }

  const counted = await countIgnored(rootDir, rules)
  state.ignoredByDefault = counted.ignoredByDefault
  state.ignoredByUser = listedWithRecovered.length - listedNoUser.length
  if (gitIgnoredCount > 0) state.ignoredByDefault.push({ pattern: GIT_IGNORED_PATTERN, files: gitIgnoredCount })
  state.selfArtifacts += selfArtifactCount
  for (const p of listedNoUser) if (isShipguardArtifactPath(p)) pushName(state.selfArtifactFiles, p)

  const total = filePaths.length
  state.discovered = total + symlinkPaths.length + state.skippedSpecial + badAll.length
  let processed = 0

  for (let i = 0; i < filePaths.length; i++) {
    // Stop collecting if either cumulative cap is reached. This is a LOUD degraded condition.
    const hit = capReached(state, { maxFiles, maxTotalBytes })
    if (hit) {
      state.truncated = true
      state.truncatedBy = hit
      state.notReached = total - i
      break
    }
    const fp = filePaths[i]
    await readCandidate(state, { readPath: join(rootDir, fp), path: join(rootDir, fp), rel: fp }, maxFileSizeBytes, maxChunkedFileBytes)
    // Notify progress after every file (accepted, skipped, or errored).
    onProgress?.(++processed, total, fp)
  }

  await settleSymlinks(rootDir, state, symlinkPaths)
  if (state.skippedSymlinks > 0) {
    // Unconditional: fires regardless of --json/--quiet.
    const names = state.skippedSymlinkFiles.join(', ')
    const more = state.skippedSymlinks > state.skippedSymlinkFiles.length ? ' (and others)' : ''
    console.warn(
      state.skippedSymlinkOutside > 0
        ? `[shipguard] Scan INCOMPLETE: ${state.skippedSymlinks} symlink(s) not followed (privacy protection) and NOT scanned, ${state.skippedSymlinkOutside} of them pointing outside the folder: ${names}${more}`
        : `[shipguard] Not scanned: ${state.skippedSymlinks} symlink(s) not followed (privacy protection): ${names}${more}`,
    )
  }

  return state
}

/**
 * Sort the symlinks of a scan (full or `--changed`). A link whose target lies inside the scan root AND was scanned under its own
 * path (a file that was read, or a folder with scanned files in it) hides nothing: it is counted in
 * `symlinksCovered` and leaves `discovered`, so it is neither a skip nor a degraded scan (`AGENTS.md ->
 * CLAUDE.md`, `.agents/skills -> .claude/skills`). Every other link stays a skip, never silent and never followed:
 * a note when it stays inside the root (target ignored or not scanned), a stop when it points outside the root.
 */
export async function settleSymlinks(rootDir: string, state: ReadFilesResult, symlinkPaths: string[]): Promise<void> {
  const scanned = new Set(state.files.map((f) => f.relativePath))
  const scannedList = [...scanned]
  const kept: string[] = []
  for (const p of symlinkPaths) {
    const target = await symlinkTargetInRoot(rootDir, p)
    const covered = target !== null && (scanned.has(target) || scannedList.some((f) => f.startsWith(target + '/')))
    if (covered) {
      state.symlinksCovered++
      pushName(state.symlinksCoveredFiles, p)
      state.discovered = Math.max(0, state.discovered - 1)
      logger.debug(`[shipguard] symlink ${p} -> ${target}: the target is scanned under its own path`)
    } else {
      kept.push(p)
    }
  }
  state.skippedSymlinks = kept.length
  state.skippedSymlinkFiles = kept.slice(0, MAX_SKIPPED_NAMES)
  // A link that stays inside the root is a note; one that points outside (or cannot be resolved) stops the scan.
  const outside: string[] = []
  for (const p of kept) if (!(await symlinkStaysInRoot(rootDir, p))) outside.push(p)
  state.skippedSymlinkOutside = outside.length
  state.skippedSymlinkOutsideFiles = outside.slice(0, MAX_SKIPPED_NAMES)
}

export async function readFileContent(filePath: string): Promise<string> {
  return readFile(filePath, 'utf-8')
}
