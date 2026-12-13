/**
 * agent-card/reader.ts: the real `ReachReader`. Settings files go through the same guarded read as the
 * rest of the inventory (no symlink followed, regular file only, size cap, strict UTF-8). No process is started.
 */
import { lstatSync, readdirSync, readlinkSync } from 'node:fs'
import { logger } from '../../utils/logger.js'
import { MAX_ITEM_BYTES, readRegularFile } from '../agent-inventory/read.js'
import type { ReachReader, TextRead } from './axes.js'

export const fsReader: ReachReader & { listDir(absDir: string): string[] | null } = {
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
  /** File names in one folder (names only, no contents). null = missing, a link, or not listable. */
  listDir(absDir: string): string[] | null {
    try {
      if (!lstatSync(absDir).isDirectory()) return null
      return readdirSync(absDir)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code !== 'ENOENT' && code !== 'ENOTDIR') logger.debug(`agent-card: cannot list a folder (${code ?? 'error'})`)
      return null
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
