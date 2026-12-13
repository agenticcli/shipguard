/**
 * Links inside skill folders. Metadata only: folder listings and the link target text (`readLink`); a link is never
 * followed and no file is opened. "escapes" = the target resolves outside the skills folder or through node_modules.
 */
import { posix } from 'node:path'
import type { FactInputs } from '../inputs.js'

const MAX_DIRS = 500
const MAX_DEPTH = 5

export interface LinkScan {
  /** true when a link leaves its skills folder (or runs through node_modules). */
  escapes: boolean
  /** true when every skills folder was listed in full and every link target was read. */
  complete: boolean
}

function escapesRoot(root: string, dir: string, target: string): boolean {
  const abs = target.startsWith('/') ? posix.normalize(target) : posix.resolve(dir, target)
  if (abs.split('/').includes('node_modules')) return true
  return abs !== root && !abs.startsWith(`${root}/`)
}

/** Scan the user and project skills folders. */
export function scanSkillLinks(i: FactInputs): LinkScan {
  const out: LinkScan = { escapes: false, complete: i.reader.listDir !== undefined }
  if (i.reader.listDir === undefined || i.platform === 'win32') return { escapes: false, complete: false }
  const list = i.reader.listDir.bind(i.reader)
  for (const root of [`${i.home}/.claude/skills`, `${i.projectRoot}/.claude/skills`]) {
    let visited = 0
    const visit = (dir: string, depth: number): void => {
      if (++visited > MAX_DIRS) { out.complete = false; return }
      const l = list(dir)
      if (l.state === 'missing') return
      if (l.state === 'unreadable') { out.complete = false; return }
      if (l.cut) out.complete = false
      for (const e of l.entries) {
        const p = `${dir}/${e.name}`
        if (e.kind === 'link') {
          const t = i.reader.readLink(p)
          if (t === null) out.complete = false
          else if (escapesRoot(root, dir, t)) out.escapes = true
        } else if (e.kind === 'dir') {
          if (e.name === 'node_modules' || e.name === '.git') continue
          if (depth < MAX_DEPTH) visit(p, depth + 1)
          else out.complete = false
        }
      }
    }
    visit(root, 0)
  }
  return out
}
