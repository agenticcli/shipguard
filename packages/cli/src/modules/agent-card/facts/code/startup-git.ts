/**
 * Facts from the project's git files: the keys set in `.git/config`, a file-driver in `.gitattributes`, a settings file
 * the repository tracks, a `.claude` that is a link, and a credential helper that stores passwords in plain text.
 * Text matching only: git is never run. Values are read to be tested and dropped; only key names and yes/no leave.
 */
import type { PlainFact } from '../../../fact-rows/index.js'
import { plainValue } from '../../row-facts.js'
import { readInsideProject } from '../../axes.js'
import type { FactInputs, FactProducer } from '../inputs.js'

export interface GitConfigRead { keys: string[]; storeHelper: boolean }

const SECTION = /^\[\s*([A-Za-z0-9.-]+)(?:\s+"(?:[^"\\]|\\.)*")?\s*\]\s*(.*)$/
const KEYLINE = /^([A-Za-z][A-Za-z0-9-]*)\s*(?:=\s*(.*))?$/

/** The keys of a git config text as `section.key` (lower case, no sub-section) and whether a credential helper is `store`. */
export function parseGitConfig(text: string): GitConfigRead {
  const keys = new Set<string>()
  let store = false
  let section: string | null = null
  let continued = false
  const take = (line: string): void => {
    if (section === null) return
    const m = KEYLINE.exec(line)
    if (!m) return
    const full = `${section}.${m[1]!.toLowerCase()}`
    keys.add(full)
    if (full === 'credential.helper') {
      const v = (m[2] ?? '').trim().replace(/^"/, '')
      if (/^store(\s|"|$)/.test(v)) store = true
    }
  }
  for (const raw of text.split(/\r?\n/)) {
    const wasContinued = continued
    continued = raw.endsWith('\\')
    if (wasContinued) continue
    const line = raw.trim()
    if (line === '' || line.startsWith('#') || line.startsWith(';')) continue
    const h = SECTION.exec(line)
    if (h) {
      section = h[1]!.toLowerCase()
      const rest = h[2]!.trim()
      if (rest !== '' && !rest.startsWith('#') && !rest.startsWith(';')) take(rest)
    } else take(line)
  }
  return { keys: [...keys].sort(), storeHelper: store }
}

type Cfg = { state: 'ok'; read: GitConfigRead } | { state: 'missing' } | { state: 'bad' }

function readCfg(i: FactInputs, abs: string): Cfg {
  const r = readInsideProject(i.reader, i.projectRoot, abs)
  if (r.state === 'missing') return { state: 'missing' }
  if (r.state !== 'ok') return { state: 'bad' }
  return { state: 'ok', read: parseGitConfig(r.text) }
}

const MAX_KEYS = 200
const yes = (b: boolean): string => (b ? 'true' : 'false')

/** A file driver in `.gitattributes`: `filter=` or `diff=` naming something other than Git LFS. */
export function attributesNameADriver(text: string): boolean {
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (line === '' || line.startsWith('#')) continue
    for (const m of line.matchAll(/(?:^|\s)(?:filter|diff)=(\S+)/g)) if (m[1] !== 'lfs') return true
  }
  return false
}

export const startupGit: FactProducer = (i) => {
  const out: PlainFact[] = []
  const add = (key: string, value: string | null): void => { if (value !== null) out.push({ kind: 'fact', key, value }) }
  const root = i.projectRoot
  const gitKind = i.reader.pathKind(`${root}/.git`)

  // .git/config: the keys it sets.
  let project: Cfg = gitKind === 'missing' ? { state: 'missing' } : { state: 'bad' }
  if (gitKind === 'dir') {
    project = readCfg(i, `${root}/.git/config`)
    if (project.state === 'ok') {
      const names = project.read.keys.slice(0, MAX_KEYS).map(plainValue).filter((k): k is string => k !== null)
      if (names.length === 0 && project.read.keys.length === 0) add('trust.git-config-key', ':none')
      for (const k of names) add('trust.git-config-key', k)
    } else if (project.state === 'missing') add('trust.git-config-key', ':none')
  }

  // .gitattributes
  const attrs = i.reader.readText(`${root}/.gitattributes`)
  if (attrs.state === 'missing') add('trust.gitattributes-driver', 'false')
  else if (attrs.state === 'ok') add('trust.gitattributes-driver', yes(attributesNameADriver(attrs.text)))

  // A local settings file tracked by the repository: its path appears in the index (a binary file read as text).
  if (gitKind === 'dir') {
    const idx = i.reader.readText(`${root}/.git/index`)
    if (idx.state === 'missing') add('trust.local-settings-tracked', 'false')
    else if (idx.state === 'ok' && idx.text.startsWith('DIRC') && idx.text.charCodeAt(7) !== 4) {
      add('trust.local-settings-tracked', yes(idx.text.includes('.claude/settings.local.json')))
    }
  }

  // `.claude` itself a link.
  const claude = i.reader.pathKind(`${root}/.claude`)
  if (claude === 'link') add('trust.claude-dir-link', 'true')
  else if (claude === 'missing' || claude === 'dir' || claude === 'file') add('trust.claude-dir-link', 'false')

  // A credential helper that stores passwords in plain text: the project config and the person's git config.
  const cfgs: Cfg[] = [project]
  for (const f of ['.gitconfig', '.config/git/config']) cfgs.push(i.homeRead ? readCfg(i, `${i.home}/${f}`) : { state: 'bad' })
  if (cfgs.some((c) => c.state === 'ok' && c.read.storeHelper)) add('key.git-credential-helper-store', 'true')
  else if (cfgs.every((c) => c.state !== 'bad')) add('key.git-credential-helper-store', 'false')
  return out
}
