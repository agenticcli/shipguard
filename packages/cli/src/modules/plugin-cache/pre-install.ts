/**
 * plugin-cache/pre-install.ts: look at a plugin or skill folder a person names, before they install it.
 * Reads a few small files by name (package.json, hooks/hooks.json, SKILL.md, the plugin's own manifest); a link is never followed,
 * nothing is run, and nothing leaves the machine. The result is plain lines of what is there, not a verdict.
 */
import { lstatSync, openSync, readSync, closeSync, constants } from 'node:fs'
import { join } from 'node:path'
import { classifyHooks } from './launch-pins.js'

const MAX_BYTES = 1024 * 1024
const INSTALL_SCRIPTS = ['preinstall', 'install', 'postinstall', 'prepare']
const FLOATING = new Set(['not-fixed', 'mutable-tag', 'runs-fetched'])

export interface PreInstallLook {
  /** What kind of folder it is: a plugin (has a manifest or hooks), a skill (has SKILL.md), or neither. */
  kind: 'plugin' | 'skill' | 'unknown'
  /** The install-script names in package.json (preinstall, install, postinstall, prepare). */
  installScripts: string[]
  /** true when a hook launches a package or script that is not fixed to a version. */
  hookLaunchFloating: boolean
  /** true when the folder has hooks of any kind. */
  hasHooks: boolean
  /** Files that exist but could not be read or parsed (plain names). */
  unread: string[]
}

type Read = { state: 'ok'; text: string } | { state: 'missing' } | { state: 'bad' }

/** One small regular file, read without following a link. */
function readSmall(abs: string): Read {
  try {
    const st = lstatSync(abs)
    if (!st.isFile() || st.size > MAX_BYTES) return { state: 'bad' }
    const fd = openSync(abs, constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
      const buf = Buffer.alloc(st.size)
      readSync(fd, buf, 0, st.size, 0)
      return { state: 'ok', text: buf.toString('utf-8') }
    } finally {
      closeSync(fd)
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { state: 'missing' }
    return { state: 'bad' }
  }
}

function json(abs: string, unread: string[], label: string): unknown {
  const r = readSmall(abs)
  if (r.state === 'missing') return undefined
  if (r.state === 'ok') {
    try {
      return JSON.parse(r.text) as unknown
    } catch {
      /* falls through to unread */
    }
  }
  unread.push(label)
  return undefined
}

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)

/** Look at one folder. Never throws; a file that cannot be read is named in `unread`. */
export function lookBeforeInstall(folder: string): PreInstallLook {
  const unread: string[] = []
  const pkg = json(join(folder, 'package.json'), unread, 'package.json')
  const scripts = isObj(pkg) && isObj(pkg['scripts']) ? pkg['scripts'] : {}
  const installScripts = INSTALL_SCRIPTS.filter((s) => Object.hasOwn(scripts, s))
  const hooks = json(join(folder, 'hooks', 'hooks.json'), unread, 'hooks/hooks.json')
  const launches = hooks === undefined ? [] : classifyHooks(hooks)
  const manifest = readSmall(join(folder, '.claude-plugin', 'plugin.json')).state !== 'missing'
  const skill = readSmall(join(folder, 'SKILL.md')).state !== 'missing'
  return {
    kind: manifest || hooks !== undefined ? 'plugin' : skill ? 'skill' : 'unknown',
    installScripts,
    hookLaunchFloating: launches.some((h) => FLOATING.has(h.form.pin)),
    hasHooks: hooks !== undefined,
    unread,
  }
}

/** The look as plain lines for a screen: names and yes/no only. */
export function preInstallLines(look: PreInstallLook): string[] {
  const out = [`Folder looks like: ${look.kind}.`]
  out.push(look.installScripts.length > 0 ? `Install scripts it would run at install: ${look.installScripts.join(', ')}.` : 'No install script found in package.json.')
  if (look.hasHooks) out.push(look.hookLaunchFloating ? 'A hook starts a package or script that is not fixed to a version.' : 'Its hooks are fixed or plain shell lines.')
  if (look.unread.length > 0) out.push(`Could not read: ${look.unread.join(', ')}.`)
  return out
}
