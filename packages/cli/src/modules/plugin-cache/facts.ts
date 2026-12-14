/**
 * plugin-cache/facts.ts: where installed plugins and skills came from, as plain facts. Metadata and small text reads only,
 * through the consent-bounded reader (home folder only after the person's yes, no link followed). No plugin code is run, no
 * address is opened, and no name, address or path text is passed on: a fact is yes or no.
 *
 *   plugin.origin-unestablished      an installed plugin whose marketplace is not on record, or has no recorded source
 *   plugin.source-floating           a third-party plugin whose marketplace entry names no fixed commit or version
 *   plugin.updated-since-install     a third-party plugin that was updated after it was installed (times from the record)
 *   plugin.update-adds-install-script  the installed version has an install script that an older cached version did not
 *   plugin.hook-launch-floating      a plugin hook starts a package or script that is not fixed to a version
 *   skill.origin-unrecorded          a loose skill that no skills lock file names with a source
 *
 * "true" whenever a hit is seen; "false" only when everything it needed was read; nothing when it was not.
 */
import { dirname, basename } from 'node:path'
import type { PlainFact } from '../fact-rows/index.js'
import type { FactInputs, FactProducer } from '../agent-card/facts/inputs.js'
import { OFFICIAL_MARKETPLACES, pluginRecords, type InstalledPlugin } from '../agent-card/facts/code/plugins-keys-records.js'
import { originRecorded } from '../agent-card/facts/code/text-facts.js'
import { classifyHooks, classifyPluginSource } from './launch-pins.js'

const fact = (key: string, value: boolean): PlainFact[] => [{ kind: 'fact', key, value: value ? 'true' : 'false' }]

const MAX_PLUGINS = 40
const MAX_SIBLINGS = 5
/** The install steps a package manager runs by itself. */
const INSTALL_SCRIPTS = ['preinstall', 'install', 'postinstall', 'prepare']
const FLOATING = new Set(['not-fixed', 'mutable-tag', 'runs-fetched'])

type Json = { state: 'ok'; value: unknown } | { state: 'missing' } | { state: 'bad' }

function readJson(i: FactInputs, abs: string): Json {
  const r = i.reader.readText(abs)
  if (r.state === 'missing') return { state: 'missing' }
  if (r.state !== 'ok') return { state: 'bad' }
  try {
    return { state: 'ok', value: JSON.parse(r.text) as unknown }
  } catch {
    return { state: 'bad' }
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)

/** Third-party plugins: not from the vendor's marketplace and not from a folder on this machine. */
function thirdParty(i: FactInputs): InstalledPlugin[] {
  const r = pluginRecords(i)
  const local = new Set(r.marketplaces.filter((m) => m.source === 'directory' || m.source === 'file').map((m) => m.name))
  return r.installed.filter((p) => !OFFICIAL_MARKETPLACES.has(p.marketplace) && !local.has(p.marketplace))
}

// ---- Where it came from ----------------------------------------------------------------------------------------------------

function originUnestablished(i: FactInputs): PlainFact[] {
  const r = pluginRecords(i)
  if (!r.installedFilePresent || !r.installedComplete || !r.marketplacesComplete) return []
  const known = new Map(r.marketplaces.map((m) => [m.name, m]))
  const lost = r.installed.some((p) => {
    if (OFFICIAL_MARKETPLACES.has(p.marketplace)) return false
    const m = known.get(p.marketplace)
    return p.marketplace === '' || m === undefined || m.source === null
  })
  return fact('plugin.origin-unestablished', lost)
}

/** The entry of one plugin in its marketplace clone's list: the entry, 'missing' (no such entry), or 'unread'. */
function marketplaceEntry(i: FactInputs, folder: string, plugin: string, lists: Map<string, Json>): Record<string, unknown> | 'missing' | 'unread' {
  let list = lists.get(folder)
  if (list === undefined) {
    list = readJson(i, `${folder}/.claude-plugin/marketplace.json`)
    lists.set(folder, list)
  }
  if (list.state !== 'ok' || !isObj(list.value) || !Array.isArray(list.value['plugins'])) return 'unread'
  const hit = list.value['plugins'].find((e): e is Record<string, unknown> => isObj(e) && e['name'] === plugin)
  return hit ?? 'missing'
}

function sourceFloating(i: FactInputs): PlainFact[] {
  const key = 'plugin.source-floating'
  const r = pluginRecords(i)
  if (!r.installedComplete || !r.marketplacesComplete) return []
  const byName = new Map(r.marketplaces.map((m) => [m.name, m]))
  const lists = new Map<string, Json>()
  let seen = 0
  let unknown = false
  for (const p of thirdParty(i).slice(0, MAX_PLUGINS)) {
    const m = byName.get(p.marketplace)
    if (m?.folder == null) { unknown = true; continue }
    const e = marketplaceEntry(i, m.folder, p.name, lists)
    if (e === 'unread' || e === 'missing') { unknown = true; continue }
    const pin = classifyPluginSource(e['source']).pin
    if (pin === 'not-fixed') return fact(key, true)
    if (pin === 'unknown') unknown = true
    else seen++
  }
  if (thirdParty(i).length > MAX_PLUGINS) unknown = true
  return !unknown && seen > 0 ? fact(key, false) : []
}

// ---- Changed since install -------------------------------------------------------------------------------------------------

function updatedSinceInstall(i: FactInputs): PlainFact[] {
  const key = 'plugin.updated-since-install'
  const r = pluginRecords(i)
  if (!r.installedComplete) return []
  let compared = 0
  for (const p of thirdParty(i)) {
    if (p.installedAt === null || p.lastUpdated === null) continue
    compared++
    if (Date.parse(p.lastUpdated) > Date.parse(p.installedAt)) return fact(key, true)
  }
  return compared > 0 ? fact(key, false) : []
}

/** Does the package file in a plugin folder hold an install step? 'none' when there is no package file. */
function installStep(i: FactInputs, folder: string): 'has' | 'none' | 'unknown' {
  const j = readJson(i, `${folder}/package.json`)
  if (j.state === 'missing') return 'none'
  if (j.state === 'bad' || !isObj(j.value)) return 'unknown'
  const scripts = j.value['scripts']
  if (scripts === undefined) return 'none'
  if (!isObj(scripts)) return 'unknown'
  return INSTALL_SCRIPTS.some((s) => Object.hasOwn(scripts, s)) ? 'has' : 'none'
}

function updateAddsInstallScript(i: FactInputs): PlainFact[] {
  const key = 'plugin.update-adds-install-script'
  const list = i.reader.listDir
  const r = pluginRecords(i)
  if (list === undefined || !r.installedComplete) return []
  let compared = 0
  let unknown = false
  for (const p of thirdParty(i).slice(0, MAX_PLUGINS)) {
    if (p.folder === null) { unknown = true; continue }
    const l = list.call(i.reader, dirname(p.folder))
    // A plugin folder that is not on disk has nothing to compare; a folder that cannot be listed leaves the answer open.
    if (l.state === 'missing') continue
    if (l.state === 'unreadable') { unknown = true; continue }
    const older = l.entries.filter((e) => e.kind === 'dir' && e.name !== basename(p.folder!)).slice(0, MAX_SIBLINGS)
    if (older.length === 0) continue
    const now = installStep(i, p.folder)
    if (now === 'unknown') { unknown = true; continue }
    const before = older.map((e) => installStep(i, `${dirname(p.folder!)}/${e.name}`))
    if (before.includes('unknown')) { unknown = true; continue }
    compared++
    if (now === 'has' && before.every((b) => b === 'none')) return fact(key, true)
  }
  return !unknown && compared > 0 ? fact(key, false) : []
}

// ---- What a plugin hook launches -------------------------------------------------------------------------------------------

function hookLaunchFloating(i: FactInputs): PlainFact[] {
  const key = 'plugin.hook-launch-floating'
  const r = pluginRecords(i)
  if (!r.installedFilePresent || !r.installedComplete) return []
  const folders = [...new Set(r.installed.map((p) => p.folder))]
  if (folders.includes(null) || folders.length > MAX_PLUGINS) return []
  let unknown = false
  for (const f of folders as string[]) {
    const j = readJson(i, `${f}/hooks/hooks.json`)
    if (j.state === 'missing') continue
    if (j.state === 'bad') { unknown = true; continue }
    // A line the launch reader cannot split is not called fixed; a plain shell line says nothing about a version.
    if (classifyHooks(j.value).some((h) => FLOATING.has(h.form.pin))) return fact(key, true)
  }
  return unknown ? [] : fact(key, false)
}

// ---- Loose skills ----------------------------------------------------------------------------------------------------------

/** The skill names a skills lock file lists with a recorded source, or null when the file is there and cannot be read. */
function lockedSkills(i: FactInputs, abs: string): Set<string> | null {
  const j = readJson(i, abs)
  if (j.state === 'missing') return new Set()
  if (j.state === 'bad' || !isObj(j.value)) return null
  const skills = j.value['skills']
  if (skills === undefined) return new Set()
  if (!isObj(skills)) return null
  return new Set(Object.entries(skills).filter(([, v]) => isObj(v) && typeof v['source'] === 'string' && v['source'] !== '').map(([k]) => k))
}

function skillOriginUnrecorded(i: FactInputs): PlainFact[] {
  const key = 'skill.origin-unrecorded'
  const loose = i.markdown.items.filter((m) => m.kind === 'skill')
  if (loose.length === 0 || !i.markdown.complete) return []
  const locks = {
    project: lockedSkills(i, `${i.projectRoot}/skills-lock.json`),
    user: i.homeRead ? lockedSkills(i, `${i.home}/.agents/.skill-lock.json`) : null,
  }
  let unknown = false
  for (const m of loose) {
    // Recorded when the skill's own front matter names a source and a version, or a skills lock file names it with a source.
    if (originRecorded(m)) continue
    const lock = locks[m.scope]
    if (lock === null) { unknown = true; continue }
    if (!lock.has(basename(dirname(m.abs)))) return fact(key, true)
  }
  return unknown ? [] : fact(key, false)
}

export const PLUGIN_CACHE_PRODUCERS: readonly FactProducer[] = [
  originUnestablished, sourceFloating, updatedSinceInstall, updateAddsInstallScript, hookLaunchFloating, skillOriginUnrecorded,
]
