/**
 * Two plugin facts from metadata and tiny text reads only (no program is run, no link is followed, nothing is fetched):
 *   plugin.bin-shadows-path       a program in an installed plugin's `bin` folder has the same name as a program on PATH
 *   plugin.installed-commit-stale an installed plugin's recorded commit differs from the commit its marketplace clone is at now
 */
import { delimiter, isAbsolute } from 'node:path'
import type { PlainFact } from '../../../fact-rows/index.js'
import type { FactInputs, FactProducer } from '../inputs.js'
import { pluginRecords } from './plugins-keys-records.js'

const fact = (key: string, value: string): PlainFact[] => [{ kind: 'fact', key, value }]

const MAX_PLUGINS = 40
const MAX_BIN_NAMES = 50
const MAX_ALL_BIN_NAMES = 100
const MAX_PATH_DIRS = 40

/** The absolute folders of PATH: deduplicated, in order, at most MAX_PATH_DIRS; `over` when more were there. */
function pathDirs(i: FactInputs): { dirs: string[]; over: boolean } {
  const all: string[] = []
  for (const d of (i.pathEnv ?? '').split(delimiter)) {
    if (d === '' || !isAbsolute(d)) continue
    const clean = d.length > 1 ? d.replace(/\/+$/, '') : d
    if (!all.includes(clean)) all.push(clean)
  }
  return { dirs: all.slice(0, MAX_PATH_DIRS), over: all.length > MAX_PATH_DIRS }
}

const underHome = (i: FactInputs, p: string): boolean => p === i.home || p.startsWith(`${i.home}/`)

function binShadowsPath(i: FactInputs): PlainFact[] {
  const key = 'plugin.bin-shadows-path'
  const list = i.reader.listDir
  if (i.platform === 'win32' || list === undefined) return []
  const r = pluginRecords(i)
  if (!r.installedFilePresent || !r.installedComplete) return []
  const folders = [...new Set(r.installed.map((p) => p.folder))]
  if (folders.includes(null) || folders.length > MAX_PLUGINS) return []

  // Every bin name of every plugin, each once (a path is looked at at most once per run), and the plugin's own bin folders.
  const names = new Set<string>()
  const own = new Set<string>()
  for (const f of folders as string[]) {
    const bin = `${f}/bin`
    const l = list.call(i.reader, bin)
    if (l.state === 'missing') continue
    if (l.state === 'unreadable' || l.cut === true || l.entries.length > MAX_BIN_NAMES) return []
    own.add(bin)
    for (const e of l.entries) if (e.kind === 'file' || e.kind === 'link') names.add(e.name)
  }
  if (names.size === 0) return fact(key, 'false')
  // Keep the metadata lookups small (names times PATH folders): past this many names, nothing is said.
  if (names.size > MAX_ALL_BIN_NAMES) return []

  const { dirs, over } = pathDirs(i)
  let unknown = over
  for (const dir of dirs) {
    if (own.has(dir)) continue
    if (!i.homeRead && underHome(i, dir)) { unknown = true; continue }
    for (const n of names) {
      const kind = i.reader.pathKind(`${dir}/${n}`)
      if (kind === 'file' || kind === 'link') return fact(key, 'true')
      if (kind === 'other') unknown = true
    }
  }
  return unknown ? [] : fact(key, 'false')
}

// ---- Installed commit versus the marketplace clone's commit ----------------------------------------------------------------

const MAX_HEAD_BYTES = 256
const MAX_REF_BYTES = 128
const HEX40 = /^[0-9a-f]{40}$/
const BRANCH = /^refs\/heads\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/

/** The commit a git clone is at: `.git/HEAD`, then the branch file, then `packed-refs`. null when it cannot be told. */
function cloneCommit(i: FactInputs, folder: string): string | null {
  const head = i.reader.readText(`${folder}/.git/HEAD`)
  if (head.state !== 'ok' || head.text.length > MAX_HEAD_BYTES) return null
  const text = head.text.trim()
  if (HEX40.test(text)) return text
  if (!text.startsWith('ref: ')) return null
  const ref = text.slice(5).trim()
  if (!BRANCH.test(ref) || ref.includes('..')) return null
  const loose = i.reader.readText(`${folder}/.git/${ref}`)
  if (loose.state === 'ok') {
    const sha = loose.text.trim()
    return loose.text.length <= MAX_REF_BYTES && HEX40.test(sha) ? sha : null
  }
  if (loose.state !== 'missing') return null
  const packed = i.reader.readText(`${folder}/.git/packed-refs`)
  if (packed.state !== 'ok') return null
  for (const line of packed.text.split(/\r?\n/)) {
    const m = /^([0-9a-f]{40}) (\S+)$/.exec(line)
    if (m !== null && m[2] === ref) return m[1]!
  }
  return null
}

function installedCommitStale(i: FactInputs): PlainFact[] {
  const key = 'plugin.installed-commit-stale'
  const r = pluginRecords(i)
  if (!r.installedComplete || !r.marketplacesComplete) return []
  const byName = new Map(r.marketplaces.map((m) => [m.name, m]))
  const now = new Map<string, string | null>()
  let stale = false
  let unknown = false
  for (const p of r.installed) {
    const m = byName.get(p.marketplace)
    if (m?.source === 'directory' || m?.source === 'file') continue // a local folder: nothing to compare
    if (p.sha === null || m === undefined || m.folder === null) { unknown = true; continue }
    if (!now.has(m.folder)) {
      if (now.size >= MAX_PLUGINS) { unknown = true; continue }
      now.set(m.folder, cloneCommit(i, m.folder))
    }
    const current = now.get(m.folder) ?? null
    if (current === null) unknown = true
    else if (current !== p.sha) stale = true
  }
  if (stale) return fact(key, 'true')
  return unknown ? [] : fact(key, 'false')
}

export const PLUGINS_SHELF_PRODUCERS: readonly FactProducer[] = [binShadowsPath, installedCommitStale]
