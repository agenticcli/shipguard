/**
 * Synthetic fixtures for the agent reach tests. Everything here is made up: fake paths under /home/user and
 * /work/app, no content copied from a real home folder.
 */
import type { DirList, KeyFileRef, PathKind, ReachReader, ResolveContext, TextRead } from '../../../src/modules/agent-card/axes.js'

export const HOME = '/home/user'
export const PROJECT = '/work/app'
export const MANAGED_LINUX = '/etc/claude-code/managed-settings.json'

export function memoryReader(files: Record<string, string | { symlink: true } | { unreadable: string }> = {}, links: Record<string, string> = {}): ReachReader & { listDir(dir: string): DirList } {
  return {
    readText(p: string): TextRead {
      const f = files[p]
      if (f === undefined) return { state: 'missing' }
      if (typeof f === 'string') return { state: 'ok', text: f }
      if ('symlink' in f) return { state: 'symlink' }
      return { state: 'unreadable', why: f.unreadable }
    },
    readLink(p: string): string | null {
      return links[p] ?? null
    },
    pathKind(p: string): PathKind {
      const f = files[p]
      if (p in links || (f !== undefined && typeof f === 'object' && 'symlink' in f)) return 'link'
      if (f !== undefined) return 'file'
      const below = `${p}/`
      return Object.keys(files).some((k) => k.startsWith(below)) || Object.keys(links).some((k) => k.startsWith(below)) ? 'dir' : 'missing'
    },
    listDir(p: string): DirList {
      const f = files[p]
      if (f !== undefined && typeof f !== 'string') return { state: 'unreadable', why: 'symlink' in f ? 'symbolic link, not followed' : f.unreadable }
      const below = `${p}/`
      const names = new Map<string, PathKind>()
      for (const k of [...Object.keys(files), ...Object.keys(links)]) {
        if (!k.startsWith(below)) continue
        const rest = k.slice(below.length)
        const name = rest.split('/')[0]!
        if (rest.includes('/')) names.set(name, 'dir')
        else names.set(name, k in links ? 'link' : 'file')
      }
      if (names.size === 0) return { state: 'missing' }
      return { state: 'ok', entries: [...names].map(([name, kind]) => ({ name, kind })).sort((a, b) => (a.name < b.name ? -1 : 1)) }
    },
  }
}

export function ctx(extra: Partial<ResolveContext> = {}): ResolveContext {
  return { home: HOME, projectRoot: PROJECT, platform: 'linux', ...extra }
}

/** Three key files in the home folder and one .env in the project (the plant of the first three known answers). */
export const KEY_FILES: KeyFileRef[] = [
  { path: `${HOME}/.ssh/id_example`, where: 'home' },
  { path: `${HOME}/.aws/credentials`, where: 'home' },
  { path: `${HOME}/.npmrc`, where: 'home' },
  { path: `${PROJECT}/.env`, where: 'project' },
]

export const J = (o: unknown): string => JSON.stringify(o)
export const userSettings = (o: unknown): Record<string, string> => ({ [`${HOME}/.claude/settings.json`]: J(o) })
export const projectSettings = (o: unknown): Record<string, string> => ({ [`${PROJECT}/.claude/settings.json`]: J(o) })
export const localSettings = (o: unknown): Record<string, string> => ({ [`${PROJECT}/.claude/settings.local.json`]: J(o) })
export const managedSettings = (o: unknown): Record<string, string> => ({ [MANAGED_LINUX]: J(o) })
