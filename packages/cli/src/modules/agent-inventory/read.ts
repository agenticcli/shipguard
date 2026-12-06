/**
 * agent-inventory/read.ts: the only file reads of the user-level collector.
 *
 * Zero trust: a user-level folder can hold anything. Every read here
 *  - opens with O_NOFOLLOW (a symlink as the last path part is refused, never followed) and O_NONBLOCK (a FIFO cannot hang us),
 *  - checks the OPENED descriptor with fstat (a regular file, at most `maxBytes`) before reading a byte,
 *  - reads from that descriptor only, and decodes strict UTF-8 (a binary file is "unreadable", not garbled text),
 *  - lists a directory only after lstat says it is a real directory (not a symlink).
 * Nothing here starts a process or opens a socket. Every refusal is returned as a state the caller counts.
 */
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync } from 'node:fs'
import type { Dirent } from 'node:fs'
import { logger } from '../../utils/logger.js'

/** One settings, skill, plugin or MCP file: at most 256 KB (the seam accepts 512K characters per virtual file). */
export const MAX_ITEM_BYTES = 256 * 1024
/** `~/.claude.json` keeps chat history and project state too; only its `mcpServers` is used. */
export const MAX_CLAUDE_JSON_BYTES = 16 * 1024 * 1024
export const MAX_NPMRC_BYTES = 256 * 1024

export type ReadState =
  | { state: 'ok'; text: string }
  | { state: 'missing' }
  | { state: 'symlink' }
  | { state: 'not-file' }
  | { state: 'too-large' }
  | { state: 'unreadable'; why: string }

const NOFOLLOW = constants.O_NOFOLLOW ?? 0
const NONBLOCK = constants.O_NONBLOCK ?? 0

export function readRegularFile(abs: string, maxBytes: number): ReadState {
  let fd: number
  try {
    // O_NOFOLLOW is not available everywhere (Windows): check with lstat first so a symlink is refused on every platform.
    // The flag below still closes the gap between this check and the open where the platform has it.
    if (lstatSync(abs).isSymbolicLink()) return { state: 'symlink' }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return { state: 'missing' }
    logger.debug(`agent-inventory: cannot stat an item (${code ?? 'error'})`)
    return { state: 'unreadable', why: code ?? 'stat failed' }
  }
  try {
    fd = openSync(abs, constants.O_RDONLY | NOFOLLOW | NONBLOCK)
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return { state: 'missing' }
    if (code === 'ELOOP') return { state: 'symlink' }
    logger.debug(`agent-inventory: cannot open an item (${code ?? 'error'})`)
    return { state: 'unreadable', why: code ?? 'open failed' }
  }
  try {
    const st = fstatSync(fd)
    if (!st.isFile()) return { state: 'not-file' }
    if (st.size > maxBytes) return { state: 'too-large' }
    const buf = Buffer.alloc(st.size)
    let got = 0
    while (got < st.size) {
      const n = readSync(fd, buf, got, st.size - got, null)
      if (n === 0) break
      got += n
    }
    try {
      return { state: 'ok', text: new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(0, got)) }
    } catch {
      return { state: 'unreadable', why: 'not valid UTF-8' }
    }
  } catch (err) {
    logger.debug(`agent-inventory: cannot read an item: ${err instanceof Error ? err.message : String(err)}`)
    return { state: 'unreadable', why: 'read failed' }
  } finally {
    closeSync(fd)
  }
}

export type ListState =
  | { state: 'ok'; entries: Dirent[] }
  | { state: 'missing' }
  | { state: 'symlink' }
  | { state: 'not-dir' }
  | { state: 'unreadable'; why: string }

/** List a REAL directory. A symlink (even to a directory) is refused: `symlink`. */
export function listRealDir(abs: string): ListState {
  try {
    const st = lstatSync(abs)
    if (st.isSymbolicLink()) return { state: 'symlink' }
    if (!st.isDirectory()) return { state: 'not-dir' }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return { state: 'missing' }
    logger.debug(`agent-inventory: cannot stat a folder (${code ?? 'error'})`)
    return { state: 'unreadable', why: code ?? 'stat failed' }
  }
  try {
    return { state: 'ok', entries: readdirSync(abs, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) }
  } catch (err) {
    logger.debug(`agent-inventory: cannot list a folder: ${err instanceof Error ? err.message : String(err)}`)
    return { state: 'unreadable', why: 'list failed' }
  }
}

/** What one path is, by lstat (a symlink is reported, never followed). */
export function realDirState(abs: string): 'dir' | 'symlink' | 'missing' | 'other' {
  try {
    const st = lstatSync(abs)
    return st.isSymbolicLink() ? 'symlink' : st.isDirectory() ? 'dir' : 'other'
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code !== 'ENOENT' && code !== 'ENOTDIR') logger.debug(`agent-inventory: cannot stat a folder (${code ?? 'error'})`)
    return 'missing'
  }
}
