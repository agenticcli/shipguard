/**
 * packages/lockfile.ts: the resolved versions of a short curated list of packages, read from the lockfile in the scan root.
 *
 * Why: a package.json holds a range (`"next": "^15.0.3"`); only the lockfile says which version is installed. Lockfiles stay
 * out of the general scan (core/ignore.ts), so this reader is the one place they are opened.
 *
 * Zero trust: only the three fixed file names at the scan root are opened (never a path from the repo, never outside the
 * root); a symlink, a non-file or an oversized file is refused with one warning; a lockfile is third-party text, so the
 * output holds only names from CURATED and versions that pass VERSION_RE. Nothing a lockfile says can add another line.
 */
import { join } from 'node:path'
import { logger } from '../../utils/logger.js'
import { readRegularFile } from '../agent-inventory/read.js'

/** The short list. A rule that needs another package adds it here in the same change. */
export const CURATED: readonly string[] = [
  'next',
  'react-server-dom-webpack',
  'react-server-dom-turbopack',
  'react-server-dom-parcel',
  '@modelcontextprotocol/sdk',
  'ai',
  'openai',
  '@anthropic-ai/sdk',
]
const WANTED = new Set(CURATED)

/** A big monorepo pnpm-lock.yaml is a few MB; above this the file is not read. */
export const MAX_LOCKFILE_BYTES = 16 * 1024 * 1024

/** Plain semver with an optional pre-release tag; anything else (git URL, tag, newline) is dropped. */
const VERSION_RE = /^\d{1,6}\.\d{1,6}\.\d{1,6}(?:-[0-9A-Za-z.-]{1,40})?$/

type Out = Set<string>

function add(out: Out, name: unknown, version: unknown): void {
  if (typeof name === 'string' && typeof version === 'string' && WANTED.has(name) && VERSION_RE.test(version)) out.add(`${name}@${version}`)
}

const sorted = (out: Out): string[] => [...out].sort()

function walkDependencies(deps: unknown, out: Out, depth: number): void {
  if (depth > 40 || typeof deps !== 'object' || deps === null) return
  for (const [name, entry] of Object.entries(deps)) {
    if (typeof entry !== 'object' || entry === null) continue
    const e = entry as { version?: unknown; dependencies?: unknown }
    add(out, name, e.version)
    walkDependencies(e.dependencies, out, depth + 1)
  }
}

/** package-lock.json: v2/v3 `packages` ("node_modules/a/node_modules/next") and v1 nested `dependencies`. */
export function parsePackageLock(text: string): string[] {
  let doc: unknown
  try {
    doc = JSON.parse(text)
  } catch (err) {
    logger.warn(`[shipguard] packages: package-lock.json is not valid JSON, resolved versions skipped (${err instanceof Error ? err.name : 'error'})`)
    return []
  }
  const out: Out = new Set()
  if (typeof doc !== 'object' || doc === null) return []
  const d = doc as { packages?: unknown; dependencies?: unknown }
  if (typeof d.packages === 'object' && d.packages !== null) {
    for (const [key, entry] of Object.entries(d.packages)) {
      if (key === '' || typeof entry !== 'object' || entry === null) continue
      const e = entry as { name?: unknown; version?: unknown }
      const at = key.lastIndexOf('node_modules/')
      add(out, typeof e.name === 'string' ? e.name : at >= 0 ? key.slice(at + 'node_modules/'.length) : key, e.version)
    }
  }
  walkDependencies(d.dependencies, out, 0)
  return sorted(out)
}

// v6 and later: `next@15.0.4(peers)`, `'@scope/name@1.0.1'`, with an optional leading slash. v5: `/next/15.0.4_peers`.
const PNPM_NEW = /^((?:@[^/@\s]+\/)?[^/@\s]+)@(\d[^\s(_]*)/
const PNPM_V5 = /^((?:@[^/@\s]+\/)?[^/@\s]+)\/(\d[^\s_]*)/

/** A lockfile line longer than this is not a lockfile line (real keys are a few hundred chars): it is skipped, never matched. */
const MAX_LINE_CHARS = 2000

/**
 * The key of a pnpm `packages` / `snapshots` entry line: exactly two leading spaces, then a quoted or plain key ending at a colon.
 * No regex over the whole line (a hostile line cannot make this slow): only indexOf and slice.
 */
function pnpmEntryKey(line: string): string | null {
  if (!line.startsWith('  ') || line.length < 4 || line[2] === ' ' || line[2] === '#') return null
  const q = line[2]
  if (q === "'" || q === '"') {
    const end = line.indexOf(q, 3)
    return end > 3 && line[end + 1] === ':' ? line.slice(3, end) : null
  }
  const colon = line.indexOf(':', 2)
  return colon > 2 ? line.slice(2, colon) : null
}

/** pnpm-lock.yaml: only the entry keys of the `packages` and `snapshots` sections (exactly two spaces deep). */
export function parsePnpmLock(text: string): string[] {
  const out: Out = new Set()
  let section = ''
  for (const raw of text.split('\n')) {
    if (raw.length > MAX_LINE_CHARS) continue
    const line = raw.trimEnd() // also drops the \r of a CRLF file
    const top = /^([A-Za-z][\w-]*):/.exec(line)
    if (top) {
      section = top[1]!
      continue
    }
    if (section !== 'packages' && section !== 'snapshots') continue
    const key = pnpmEntryKey(line)
    if (key === null) continue
    const bare = key.startsWith('/') ? key.slice(1) : key
    const hit = PNPM_NEW.exec(bare) ?? PNPM_V5.exec(bare)
    if (hit) add(out, hit[1], hit[2])
  }
  return sorted(out)
}

/** yarn.lock, classic (`version "1.2.3"`) and berry (`version: 1.2.3`): a header line, then its `version` line. */
export function parseYarnLock(text: string): string[] {
  const out: Out = new Set()
  let name: string | null = null
  for (const raw of text.split('\n')) {
    if (raw.length > MAX_LINE_CHARS) {
      name = null
      continue
    }
    const line = raw.trimEnd() // also drops the \r of a CRLF file
    if (line.length > 0 && line[0] !== ' ' && line[0] !== '#' && line.endsWith(':')) {
      // Quotes off first (classic quotes each descriptor, berry quotes the whole header), then the first descriptor decides the name.
      const first = line.slice(0, -1).replaceAll('"', '').replaceAll("'", '').split(',')[0]!.trim()
      const at = first.indexOf('@', 1)
      name = at > 0 ? first.slice(0, at) : null
      continue
    }
    if (name === null) continue
    const v = /^ {2}version:? "?([^"\s]+)"?$/.exec(line)
    if (v) {
      add(out, name, v[1])
      name = null
    }
  }
  return sorted(out)
}

const FILES: ReadonlyArray<{ file: string; parse: (text: string) => string[] }> = [
  { file: 'package-lock.json', parse: parsePackageLock },
  { file: 'pnpm-lock.yaml', parse: parsePnpmLock },
  { file: 'yarn.lock', parse: parseYarnLock },
]

/** `name@version` lines (sorted, each once) from the lockfiles at the scan root. Nothing outside the root is opened. */
export function resolvedFromRoot(root: string): string[] {
  const out: Out = new Set()
  for (const { file, parse } of FILES) {
    const r = readRegularFile(join(root, file), MAX_LOCKFILE_BYTES)
    if (r.state === 'ok') for (const line of parse(r.text)) out.add(line)
    else if (r.state === 'symlink') logger.warn(`[shipguard] packages: ${file} is a symlink and was not read`)
    else if (r.state === 'too-large') logger.warn(`[shipguard] packages: ${file} is too large (over ${MAX_LOCKFILE_BYTES / (1024 * 1024)} MB) and was not read`)
    else if (r.state === 'not-file' || r.state === 'unreadable') logger.warn(`[shipguard] packages: ${file} could not be read and was skipped`)
  }
  return sorted(out)
}
