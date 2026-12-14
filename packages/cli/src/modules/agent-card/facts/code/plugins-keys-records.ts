/**
 * Plugin records of Claude Code, read once per run through the consent-bounded reader (home folder only, no link followed):
 * `~/.claude/plugins/installed_plugins.json` and `~/.claude/plugins/known_marketplaces.json`. Only plain parts are kept (names,
 * a 40-character commit id, yes/no flags, the plugin folder); no address, path text or value is ever passed on as a fact.
 */
import type { FactInputs } from '../inputs.js'

export interface InstalledPlugin {
  /** The plugin name and the marketplace name, as the record keys them (`name@marketplace`). */
  name: string
  marketplace: string
  /** The recorded commit id when it is 40 hex characters, else null. */
  sha: string | null
  /** The install folder, only when it lies under the plugins folder of the home folder; else null. */
  folder: string | null
  /** The record's install and last-update times, only when each is a plain ISO time; else null. */
  installedAt: string | null
  lastUpdated: string | null
}

export interface KnownMarketplace {
  name: string
  /** The source kind word (`github`, `git`, `url`, `directory`, ...) or null. */
  source: string | null
  autoUpdate: boolean | null
  /** The marketplace's local clone folder, only when it lies under the plugins folder of the home folder; else null. */
  folder: string | null
}

export interface PluginRecords {
  installed: InstalledPlugin[]
  /** true when the installed-plugins file exists and was parsed (a missing file leaves this false). */
  installedFilePresent: boolean
  /** true when the installed list was read in full (a missing file is a complete, empty list). */
  installedComplete: boolean
  marketplaces: KnownMarketplace[]
  marketplacesComplete: boolean
}

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)

/** Marketplaces the vendor itself runs. The record names them; a third party cannot take these names. */
export const OFFICIAL_MARKETPLACES: ReadonlySet<string> = new Set(['claude-plugins-official', 'claude-code-plugins', 'anthropic-agent-skills'])

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/
const isoTime = (v: unknown): string | null => (typeof v === 'string' && ISO_TIME.test(v) && !Number.isNaN(Date.parse(v)) ? v : null)

const cache = new WeakMap<FactInputs, PluginRecords>()

function readJsonObject(i: FactInputs, abs: string): { state: 'ok'; value: Record<string, unknown> } | { state: 'missing' } | { state: 'bad' } {
  const r = i.reader.readText(abs)
  if (r.state === 'missing') return { state: 'missing' }
  if (r.state !== 'ok') return { state: 'bad' }
  try {
    const v: unknown = JSON.parse(r.text)
    return isObject(v) ? { state: 'ok', value: v } : { state: 'bad' }
  } catch {
    return { state: 'bad' }
  }
}

export function pluginRecords(i: FactInputs): PluginRecords {
  const hit = cache.get(i)
  if (hit !== undefined) return hit
  const out: PluginRecords = { installed: [], installedFilePresent: false, installedComplete: true, marketplaces: [], marketplacesComplete: true }
  const root = `${i.home}/.claude/plugins`

  const inst = readJsonObject(i, `${root}/installed_plugins.json`)
  if (inst.state === 'bad') out.installedComplete = false
  else if (inst.state === 'ok') {
    out.installedFilePresent = true
    const plugins = inst.value['plugins']
    if (plugins !== undefined && !isObject(plugins)) out.installedComplete = false
    else {
      for (const [key, rec] of Object.entries(plugins ?? {})) {
        const at = key.lastIndexOf('@')
        const name = at > 0 ? key.slice(0, at) : key
        const marketplace = at > 0 ? key.slice(at + 1) : ''
        const list = Array.isArray(rec) ? rec : [rec]
        for (const r of list) {
          if (!isObject(r)) { out.installedComplete = false; continue }
          const sha = typeof r['gitCommitSha'] === 'string' && /^[0-9a-f]{40}$/.test(r['gitCommitSha']) ? r['gitCommitSha'] : null
          const p = r['installPath']
          const folder = typeof p === 'string' && p.startsWith(`${root}/`) && !p.includes('..') ? p : null
          out.installed.push({ name, marketplace, sha, folder, installedAt: isoTime(r['installedAt']), lastUpdated: isoTime(r['lastUpdated']) })
        }
      }
    }
  }

  const known = readJsonObject(i, `${root}/known_marketplaces.json`)
  if (known.state === 'bad') out.marketplacesComplete = false
  else if (known.state === 'ok') {
    for (const [name, rec] of Object.entries(known.value)) {
      if (!isObject(rec)) { out.marketplacesComplete = false; continue }
      const src = rec['source']
      const kind = isObject(src) && typeof src['source'] === 'string' ? src['source'] : null
      const loc = rec['installLocation']
      const folder = typeof loc === 'string' && loc.startsWith(`${root}/`) && !loc.includes('..') ? loc : null
      out.marketplaces.push({ name, source: kind, autoUpdate: typeof rec['autoUpdate'] === 'boolean' ? rec['autoUpdate'] : null, folder })
    }
  }
  cache.set(i, out)
  return out
}
