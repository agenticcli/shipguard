/**
 * Hand-coded fact producers: env files in the project root.
 *
 * What is read: the root folder's file names and kinds, file modes, and the root .gitignore and exclude text. An env file is
 * a key file: it is never opened, so nothing inside it (not even a variable name) is read. Facts that would need its insides
 * (a browser prefix on a secret name, a CODEX_HOME line) are never emitted. Only regular files count (a link is never read or
 * followed).
 */
import type { PlainFact } from '../../../fact-rows/index.js'
import { readInsideProject, type DirList } from '../../axes.js'
import { denyCoversFile } from '../../deny-match.js'
import { globMatch } from './glob.js'
import type { FactInputs, FactProducer } from '../inputs.js'

const fact = (key: string, value: string | null): PlainFact[] => (value === null ? [] : [{ kind: 'fact', key, value }])
const yesNo = (b: boolean): string => (b ? 'true' : 'false')

const EXAMPLE_WORDS = new Set(['example', 'sample', 'template', 'dist', 'defaults'])
const ENCRYPTED = new Set(['.env.vault', '.env.enc', '.env.encrypted'])
const KEY_FILES = new Set(['.env.keys', '.env.key', '.env.me'])
const STRAY = new Set(['.env.bak', '.env.old', '.env.backup', '.env.save', '.env.orig', '.env.copy', '.env~', '.env.swp'])
const PRODUCTION = new Set(['.env.production', '.env.prod'])
const SERVED_FOLDERS = ['public', 'static', 'www', 'dist']

/** A real env file name: `.env` or `.env.<anything>`, but not an example, an encrypted file, a key file or a stray copy. */
export function isRealEnvName(name: string): boolean {
  if (name !== '.env' && !name.startsWith('.env.')) return false
  const lower = name.toLowerCase()
  if (ENCRYPTED.has(lower) || KEY_FILES.has(lower) || STRAY.has(lower)) return false
  return !lower.split('.').some((part) => EXAMPLE_WORDS.has(part))
}

export interface Listing {
  /** Names of regular files (links and folders are left out). */
  files: Set<string>
  /** Names that are folders. */
  dirs: Set<string>
  /** The listing was cut at its cap: a name that is not in it may still exist. */
  cut: boolean
}

function listing(d: DirList): Listing | null {
  if (d.state !== 'ok') return null
  const files = new Set<string>()
  const dirs = new Set<string>()
  for (const e of d.entries) {
    if (e.kind === 'file') files.add(e.name)
    else if (e.kind === 'dir') dirs.add(e.name)
  }
  return { files, dirs, cut: d.cut === true }
}

export interface Scan {
  root: Listing | null
  /** Real env files in the root (names only; never opened). */
  real: string[]
}

const scans = new WeakMap<FactInputs, Scan>()

export function scan(i: FactInputs): Scan {
  const cached = scans.get(i)
  if (cached !== undefined) return cached
  const list = i.reader.listDir
  const root = list === undefined ? null : listing(list.call(i.reader, i.projectRoot))
  const real = root === null ? [] : [...root.files].filter(isRealEnvName).sort()
  const s = { root, real }
  scans.set(i, s)
  return s
}

/** "Is this name in the root": true / false, or null when the listing was cut and the name was not seen. */
export function inRoot(s: Scan, pick: (name: string) => boolean): boolean | null {
  if (s.root === null) return null
  if ([...s.root.files].some(pick)) return true
  return s.root.cut ? null : false
}

// ---- Root .gitignore --------------------------------------------------------------------------------------------------------

type Covered = 'yes' | 'no' | 'unclear'

/** Does one .gitignore line cover a file name in the project root? Simple globs only; anything else is "unclear". */
function lineCovers(pattern: string, file: string): Covered {
  let p = pattern
  if (p.endsWith('/')) return 'no' // a folder pattern
  if (/[[\]{}\\]/.test(p)) return 'unclear'
  p = p.replace(/^(\*\*\/)+/, '').replace(/^\/+/, '')
  if (p.includes('/') || p === '') return 'no'
  return globMatch(p, file, { questionMark: true }) ? 'yes' : 'no'
}

function fileNotIgnored(i: FactInputs): PlainFact[] {
  const s = scan(i)
  if (s.root === null || s.root.cut) return []
  if (s.real.length === 0) return fact('env.file-not-ignored', 'false')
  // No root .gitignore: the folder may not be a git project, or a parent or personal ignore file may cover the env files.
  // Neither can be told from here, so nothing is said.
  const g = readInsideProject(i.reader, i.projectRoot, `${i.projectRoot}/.gitignore`)
  if (g.state !== 'ok') return []
  // The repository's own exclude file counts as well (absent or unreadable adds nothing).
  const x = readInsideProject(i.reader, i.projectRoot, `${i.projectRoot}/.git/info/exclude`)
  const text = x.state === 'ok' ? `${g.text}\n${x.text}` : g.text
  const lines = text.split('\n').map((l) => l.replace(/\r$/, '').replace(/(?<!\\)\s+$/, '')).filter((l) => l !== '' && !l.startsWith('#'))
  if (lines.some((l) => l.startsWith('!') && /env/i.test(l))) return []
  const positive = lines.filter((l) => !l.startsWith('!'))
  let unknown = false
  for (const file of s.real) {
    const answers = positive.map((l) => lineCovers(l, file))
    if (answers.includes('yes')) continue
    if (answers.includes('unclear')) unknown = true
    else return fact('env.file-not-ignored', 'true')
  }
  return unknown ? [] : fact('env.file-not-ignored', 'false')
}

// ---- Mode and deny rules ----------------------------------------------------------------------------------------------------

function fileModeOpen(i: FactInputs): PlainFact[] {
  if (i.platform === 'win32') return []
  const s = scan(i)
  if (s.root === null || s.real.length === 0) return []
  let known = true
  for (const name of s.real) {
    const m = i.lstatMode(`${i.projectRoot}/${name}`)
    if (m === null) known = false
    else if ((m & 0o044) !== 0) return fact('env.file-mode-open', 'true')
  }
  return known ? fact('env.file-mode-open', 'false') : []
}

/** Does a deny rule close reading `.env`? A `Read(...)` rule is judged like the matcher judges an `Edit(...)` path rule. */
function readDenied(i: FactInputs): PlainFact[] {
  const s = scan(i)
  if (s.root === null || s.real.length === 0) return []
  if (!i.claudeLayers.some((l) => l.state === 'ok')) return []
  const rules: { rule: string; layer: string }[] = []
  for (const l of i.claudeLayers) {
    if (l.state !== 'ok') continue
    const perms = l.settings['permissions']
    const deny = perms !== null && typeof perms === 'object' ? (perms as Record<string, unknown>)['deny'] : undefined
    if (!Array.isArray(deny)) continue
    for (const r of deny) {
      if (typeof r === 'string' && /^Read(\(|$)/.test(r)) rules.push({ rule: r.replace(/^Read/, 'Edit'), layer: l.layer })
    }
  }
  const root = i.projectRoot.replace(/\/+$/, '')
  const c = denyCoversFile(rules, { abs: `${root}/.env`, rel: '.env', projectRoot: root }, i.platform)
  if (c === 'yes') return fact('env.read-denied', 'true')
  // A settings file that could not be read may hold the rule.
  if (c === 'no' && i.claudeLayers.every((l) => l.state !== 'unreadable')) return fact('env.read-denied', 'false')
  return []
}

// ---- Names of files that sit in the root ------------------------------------------------------------------------------------

function presence(key: string, pick: (name: string) => boolean): FactProducer {
  return (i) => {
    const found = inRoot(scan(i), pick)
    return found === null ? [] : fact(key, yesNo(found))
  }
}

function keyBesideCiphertext(i: FactInputs): PlainFact[] {
  const s = scan(i)
  if (s.root === null) return []
  const files = s.root.files
  const encrypted = [...files].some((n) => ENCRYPTED.has(n.toLowerCase()))
  const key = [...files].some((n) => KEY_FILES.has(n.toLowerCase()))
  if (encrypted && key) return fact('env.key-beside-ciphertext', 'true')
  if (s.root.cut) return []
  if (!key) return fact('env.key-beside-ciphertext', 'false')
  // A key file with a plain-named env file: that file may be encrypted in place, which only its insides could tell.
  return s.real.length > 0 ? [] : fact('env.key-beside-ciphertext', 'false')
}

function fileInServedFolder(i: FactInputs): PlainFact[] {
  const s = scan(i)
  if (s.root === null || i.reader.listDir === undefined) return []
  let unsure = s.root.cut
  for (const dir of SERVED_FOLDERS) {
    if (!s.root.dirs.has(dir)) continue
    const l = listing(i.reader.listDir(`${i.projectRoot}/${dir}`))
    if (l === null) { unsure = true; continue }
    if ([...l.files].some(isRealEnvName)) return fact('env.file-in-served-folder', 'true')
    if (l.cut) unsure = true
  }
  return unsure ? [] : fact('env.file-in-served-folder', 'false')
}

export const ENV_FILES_PRODUCERS: readonly FactProducer[] = [
  fileNotIgnored,
  fileModeOpen,
  readDenied,
  presence('env.production-file-present', (n) => PRODUCTION.has(n.toLowerCase())),
  presence('env.envrc-present', (n) => n === '.envrc'),
  fileInServedFolder,
  keyBesideCiphertext,
  presence('env.stray-copy-present', (n) => STRAY.has(n.toLowerCase())),
]
