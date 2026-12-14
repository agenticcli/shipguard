/**
 * agent-card/reader.ts: the real `ReachReader`. Settings files go through the same guarded read as the
 * rest of the inventory (no symlink followed, regular file only, size cap, strict UTF-8). No process is started.
 */
import { lstatSync, opendirSync, readlinkSync, type Dirent } from 'node:fs'
import { logger } from '../../utils/logger.js'
import { MAX_CLAUDE_JSON_BYTES, MAX_ITEM_BYTES, readRegularFile } from '../agent-inventory/read.js'
import type { DirList, PathKind, ReachReader, TextRead } from './axes.js'
import { MAX_DIR_ENTRIES } from './doors.js'

const kindOf = (e: Dirent): PathKind => (e.isSymbolicLink() ? 'link' : e.isDirectory() ? 'dir' : e.isFile() ? 'file' : 'other')

function textRead(absPath: string, maxBytes: number): TextRead {
  const r = readRegularFile(absPath, maxBytes)
  switch (r.state) {
    case 'ok': return { state: 'ok', text: r.text }
    case 'missing': return { state: 'missing' }
    case 'symlink': return { state: 'symlink' }
    case 'not-file': return { state: 'unreadable', why: 'not a regular file' }
    case 'too-large': return { state: 'unreadable', why: 'file too large' }
    default: return { state: 'unreadable', why: r.why }
  }
}

export const fsReader: ReachReader = {
  readText(absPath: string): TextRead {
    return textRead(absPath, MAX_ITEM_BYTES)
  },
  readLarge(absPath: string): TextRead {
    return textRead(absPath, MAX_CLAUDE_JSON_BYTES)
  },
  readLink(absPath: string): string | null {
    try {
      if (!lstatSync(absPath).isSymbolicLink()) return null
      return readlinkSync(absPath)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code !== 'ENOENT' && code !== 'ENOTDIR') logger.debug(`agent-card: cannot read a link (${code ?? 'error'})`)
      return null
    }
  },
  pathKind(absPath: string): PathKind {
    try {
      const st = lstatSync(absPath)
      if (st.isSymbolicLink()) return 'link'
      if (st.isDirectory()) return 'dir'
      return st.isFile() ? 'file' : 'other'
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code === 'ENOENT' || code === 'ENOTDIR') return 'missing'
      logger.debug(`agent-card: cannot read file metadata (${code ?? 'error'})`)
      return 'other'
    }
  },
  /** Entries (name and kind, no contents) of one folder, at most MAX_DIR_ENTRIES, then `cut`. Only a folder that does not exist is "missing"; a link or any error is "unreadable". */
  listDir(absPath: string): DirList {
    try {
      const st = lstatSync(absPath)
      if (st.isSymbolicLink()) return { state: 'unreadable', why: 'symbolic link, not followed' }
      if (!st.isDirectory()) return { state: 'unreadable', why: 'not a folder' }
      // Read at most one entry more than the cap, so a huge folder is never loaded whole.
      const dir = opendirSync(absPath)
      const entries: { name: string; kind: PathKind }[] = []
      try {
        for (let e = dir.readSync(); e !== null; e = dir.readSync()) {
          if (entries.length === MAX_DIR_ENTRIES) return { state: 'ok', entries, cut: true }
          entries.push({ name: e.name, kind: kindOf(e) })
        }
      } finally {
        dir.closeSync()
      }
      return { state: 'ok', entries: entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code === 'ENOENT') return { state: 'missing' }
      logger.debug(`agent-card: cannot list a folder (${code ?? 'error'})`)
      return { state: 'unreadable', why: code ? `cannot be listed (${code})` : 'cannot be listed' }
    }
  },
}
