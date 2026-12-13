/**
 * agent-card/reader.ts: the real `ReachReader`. Settings files go through the same guarded read as the
 * rest of the inventory (no symlink followed, regular file only, size cap, strict UTF-8). No process is started.
 */
import { lstatSync, readdirSync, readlinkSync } from 'node:fs'
import { logger } from '../../utils/logger.js'
import { MAX_ITEM_BYTES, readRegularFile } from '../agent-inventory/read.js'
import type { PathKind, ReachReader, TextRead } from './axes.js'
import type { DirList } from './doors.js'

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
  /** File names in one folder (names only, no contents). Only a folder that does not exist is "missing"; a link or any error is "unreadable". */
  listDir(absDir: string): DirList {
    try {
      const st = lstatSync(absDir)
      if (st.isSymbolicLink()) return { state: 'unreadable', why: 'symbolic link, not followed' }
      if (!st.isDirectory()) return { state: 'unreadable', why: 'not a folder' }
      return { state: 'ok', names: readdirSync(absDir) }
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
}
