/**
 * plugin-cache/launch-pins.ts: fixed or not fixed for what a plugin brings: where the plugin itself comes from, and the commands
 * its hooks launch. Pure: parsed JSON in, plain facts out. Nothing is read from disk here and nothing is fetched.
 */
import { classifyShellLine, type LaunchForm, type Pin } from '../agent-card/launch-forms.js'

const FULL_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i
const NPM_EXACT = /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
const SHA256 = /^[0-9a-f]{64}$/i

export interface SourcePin {
  kind: 'git' | 'npm' | 'archive' | 'local' | 'unknown'
  pin: Pin
  /** Where the plugin's version comes from: the source itself moves with it unless a version is declared and the source is fixed. */
  versionFollows: 'fixed-source' | 'commit' | 'local-files' | 'registry-latest' | 'unknown'
  reason: string
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined)

/**
 * A plugin source as a marketplace entry writes it: `./path`, `{source:'github'|'url'|'git-subdir', repo|url, ref?, sha?}`,
 * `{source:'npm', package, version?}`, `{source:'archive', url, sha256?}`. A `sha` outranks a `ref` (the marketplace checks it out).
 */
export function classifyPluginSource(src: unknown): SourcePin {
  if (typeof src === 'string') {
    if (/^\.{0,2}\//.test(src)) return { kind: 'local', pin: 'local-file', versionFollows: 'local-files', reason: 'loads the files in this folder as they are at every start' }
    return { kind: 'unknown', pin: 'unknown', versionFollows: 'unknown', reason: 'source spelling not readable for sure' }
  }
  if (!isObj(src)) return { kind: 'unknown', pin: 'unknown', versionFollows: 'unknown', reason: 'source not readable' }
  const kind = str(src.source)
  if (kind === 'github' || kind === 'url' || kind === 'git' || kind === 'git-subdir') {
    const sha = str(src.sha)
    const ref = str(src.ref)
    if (sha !== undefined && FULL_SHA.test(sha)) return { kind: 'git', pin: 'fixed', versionFollows: 'fixed-source', reason: 'fixed to a full commit' }
    if (ref !== undefined && FULL_SHA.test(ref)) return { kind: 'git', pin: 'fixed', versionFollows: 'fixed-source', reason: 'fixed to a full commit' }
    return { kind: 'git', pin: 'not-fixed', versionFollows: 'commit', reason: ref === undefined ? 'no commit named: it follows the default branch' : 'follows a branch or tag name, not a full commit' }
  }
  if (kind === 'npm') {
    const v = str(src.version)
    if (v !== undefined && NPM_EXACT.test(v)) return { kind: 'npm', pin: 'fixed', versionFollows: 'fixed-source', reason: 'exact version named' }
    return { kind: 'npm', pin: 'not-fixed', versionFollows: 'registry-latest', reason: v === undefined ? 'no version named: the latest is used' : 'a range or tag, not an exact version' }
  }
  if (kind === 'archive') {
    const h = str(src.sha256)
    if (h !== undefined && SHA256.test(h)) return { kind: 'archive', pin: 'fixed', versionFollows: 'fixed-source', reason: 'archive fixed by its sha256' }
    return { kind: 'archive', pin: 'not-fixed', versionFollows: 'unknown', reason: 'no sha256 named: the address can serve other content later' }
  }
  return { kind: 'unknown', pin: 'unknown', versionFollows: 'unknown', reason: 'source kind not recognized' }
}

export interface MarketplacePin {
  pin: Pin
  /** `true`, `false`, or null when the entry does not say (the vendor default then applies). */
  autoUpdate: boolean | null
  /** True when the marketplace is not fixed and updates itself: it can change what a plugin brings with no step from the person. */
  movesOnItsOwn: boolean
  reason: string
}

/** A marketplace the person added: fixed only by a full commit in `ref` (or `sha`); `autoUpdate` joined as a plain fact. */
export function classifyMarketplace(entry: unknown): MarketplacePin {
  const src = isObj(entry) && isObj(entry.source) ? entry.source : isObj(entry) ? entry : {}
  const base = classifyPluginSource(src)
  const auto = isObj(entry) && typeof entry.autoUpdate === 'boolean' ? entry.autoUpdate : typeof src.autoUpdate === 'boolean' ? src.autoUpdate : null
  const pin: Pin = base.kind === 'git' ? base.pin : base.kind === 'local' ? 'local-file' : 'unknown'
  return { pin, autoUpdate: auto, movesOnItsOwn: pin === 'not-fixed' && auto === true, reason: base.reason }
}

export interface HookLaunch {
  event: string
  form: LaunchForm
}

/**
 * Every hook command of a plugin `hooks.json` (`{ "<Event>": [{ matcher?, hooks: [{ type, command }] }] }`, also nested under a
 * top-level `hooks` key) that launches a package, runs a local file, or fetches and runs a script. Plain shell commands are
 * left out: there is nothing to say about their version.
 */
export function classifyHooks(json: unknown): HookLaunch[] {
  const root = isObj(json) && isObj(json.hooks) ? json.hooks : json
  const out: HookLaunch[] = []
  if (!isObj(root)) return out
  for (const [event, groups] of Object.entries(root)) {
    if (!Array.isArray(groups)) continue
    for (const g of groups) {
      const hooks = isObj(g) && Array.isArray(g.hooks) ? g.hooks : []
      for (const h of hooks) {
        if (!isObj(h)) continue
        const cmd = str(h.command)
        if (cmd === undefined) continue
        const form = classifyShellLine(cmd)
        if (form) out.push({ event, form })
      }
    }
  }
  return out
}
