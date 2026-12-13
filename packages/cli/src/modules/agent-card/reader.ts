/**
 * agent-card/reader.ts: the real `ReachReader`. Settings files go through the same guarded read as the
 * rest of the inventory (no symlink followed, regular file only, size cap, strict UTF-8). No process is started.
 */
import { lstatSync, readlinkSync } from 'node:fs'
import { logger } from '../../utils/logger.js'
import { MAX_ITEM_BYTES, listRealDir, readRegularFile } from '../agent-inventory/read.js'
import type { DirList, PathKind, ReachReader, TextRead } from './axes.js'

export const fsReader: ReachReader = {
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
  listDir(absPath: string): DirList {
    const r = listRealDir(absPath)
    switch (r.state) {
      case 'ok':
        return { state: 'ok', entries: r.entries.map((e) => ({ name: e.name, kind: e.isSymbolicLink() ? 'link' : e.isDirectory() ? 'dir' : e.isFile() ? 'file' : 'other' })) }
      case 'missing': return { state: 'missing' }
      case 'symlink': return { state: 'unreadable', why: 'symbolic link, not followed' }
      case 'not-dir': return { state: 'unreadable', why: 'not a folder' }
      default: return { state: 'unreadable', why: r.why }
    }
  },
}
