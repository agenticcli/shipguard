/**
 * agent-card/reader.ts: the real `ReachReader`. Settings files go through the same guarded read as the
 * rest of the inventory (no symlink followed, regular file only, size cap, strict UTF-8). No process is started.
 */
import { lstatSync, opendirSync, readlinkSync } from 'node:fs'
import { logger } from '../../utils/logger.js'
import { MAX_ITEM_BYTES, readRegularFile } from '../agent-inventory/read.js'
import type { ReachReader, TextRead } from './axes.js'
import { MAX_DIR_ENTRIES, type DirList } from './doors.js'

export const fsReader: ReachReader & { listDir(absDir: string): DirList } = {
  readText(absPath: string): TextRead {
    const r = readRegularFile(absPath, MAX_ITEM_BYTES)
    switch (r.state) {
      case 'ok': return { state: 'ok', text: r.text }
      case 'missing': return { state: 'missing' }
      case 'symlink': return { state: 'symlink' }
      case 'not-file': return { state: 'unreadable', why: 'not a regular file' }
      case 'too-large': return { state: 'unreadable', why: 'file too large' }
      default: return { state: 'unreadable', why: r.why }
    }
  },
  /** File names in one folder (names only, no contents; at most MAX_DIR_ENTRIES, then `cut`). Only a folder that does not exist is "missing"; a link or any error is "unreadable". */
  listDir(absDir: string): DirList {
    try {
      const st = lstatSync(absDir)
      if (st.isSymbolicLink()) return { state: 'unreadable', why: 'symbolic link, not followed' }
      if (!st.isDirectory()) return { state: 'unreadable', why: 'not a folder' }
      // Read at most one entry more than the cap, so a huge folder is never loaded whole.
      const dir = opendirSync(absDir)
      const names: string[] = []
      try {
        for (let e = dir.readSync(); e !== null; e = dir.readSync()) {
          if (names.length === MAX_DIR_ENTRIES) return { state: 'ok', names, cut: true }
          names.push(e.name)
        }
      } finally {
        dir.closeSync()
      }
      return { state: 'ok', names: names.sort() }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code === 'ENOENT') return { state: 'missing' }
      logger.debug(`agent-card: cannot list a folder (${code ?? 'error'})`)
      return { state: 'unreadable', why: code ? `cannot be listed (${code})` : 'cannot be listed' }
    }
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
}
