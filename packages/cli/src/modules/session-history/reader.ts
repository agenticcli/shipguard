/**
 * session-history/reader.ts: the file side of the reader. Lists a folder without following links and streams a file one
 * line at a time with hard caps: at most `maxBytes` read, a line longer than `maxLineBytes` is skipped (never held in memory).
 * The reader is injectable so a test (or a later caller) can serve a folder from memory. Nothing is written anywhere.
 */
import { constants } from 'node:fs'
import { lstat, open, readdir } from 'node:fs/promises'

export type EntryKind = 'file' | 'dir' | 'link' | 'other'

export interface DirEntry {
  name: string
  kind: EntryKind
}

/** One step of a line stream: a line of text, a line skipped because it was too long, or the end of the bytes that were allowed. */
export type LineStep = { text: string } | { skipped: 'too-long' } | { skipped: 'truncated' }

export interface LineCaps {
  maxBytes: number
  maxLineBytes: number
}

export interface SessionReader {
  /** What the path is, from lstat (a link is a link, never its target). 'missing' when there is nothing there. */
  kind(path: string): Promise<EntryKind | 'missing'>
  /** The entries of a folder, with the kind of each from lstat. */
  list(dir: string): Promise<DirEntry[]>
  /** Size and modified time of a file (lstat). */
  stat(file: string): Promise<{ size: number; mtimeMs: number }>
  /** The file line by line, within the caps. The file is opened without following a link. */
  lines(file: string, caps: LineCaps): AsyncIterable<LineStep>
  /** A small file read whole, or null when it is larger than maxBytes. */
  readSmall(file: string, maxBytes: number): Promise<string | null>
}

const kindOf = (s: { isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean }): EntryKind =>
  s.isSymbolicLink() ? 'link' : s.isDirectory() ? 'dir' : s.isFile() ? 'file' : 'other'

const READ_SIZE = 1 << 20

async function* fsLines(file: string, caps: LineCaps): AsyncGenerator<LineStep> {
  // O_NOFOLLOW: a link that appeared after the listing is refused by the system, not followed.
  const fh = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const buf = Buffer.allocUnsafe(READ_SIZE)
    let parts: Buffer[] = []
    let partLen = 0
    let skipping = false
    let total = 0
    for (;;) {
      const { bytesRead } = await fh.read(buf, 0, READ_SIZE, null)
      if (bytesRead === 0) break
      let n = bytesRead
      const capped = total + n > caps.maxBytes
      if (capped) n = Math.max(0, caps.maxBytes - total)
      total += n
      const view = buf.subarray(0, n)
      let start = 0
      while (start < n) {
        const nl = view.indexOf(10, start)
        const end = nl === -1 ? n : nl
        const seg = end - start
        if (!skipping) {
          if (partLen + seg > caps.maxLineBytes) {
            skipping = true
            parts = []
            partLen = 0
          } else if (nl !== -1 && partLen === 0) {
            // The whole line is in this block: no copy.
            if (seg > 0) yield { text: view.toString('utf8', start, end) }
            start = nl + 1
            continue
          } else if (seg > 0) {
            parts.push(Buffer.from(view.subarray(start, end)))
            partLen += seg
          }
        }
        if (nl === -1) break
        if (skipping) yield { skipped: 'too-long' }
        else if (partLen > 0) yield { text: Buffer.concat(parts, partLen).toString('utf8') }
        skipping = false
        parts = []
        partLen = 0
        start = nl + 1
      }
      if (capped) {
        yield { skipped: 'truncated' }
        return
      }
    }
    if (skipping) yield { skipped: 'too-long' }
    else if (partLen > 0) yield { text: Buffer.concat(parts, partLen).toString('utf8') }
  } finally {
    await fh.close()
  }
}

/** The real folder reader. */
export const fsReader: SessionReader = {
  async kind(path) {
    try {
      return kindOf(await lstat(path))
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return 'missing'
      throw err
    }
  },
  async list(dir) {
    const entries = await readdir(dir, { withFileTypes: true })
    return entries.map((e) => ({ name: e.name, kind: kindOf(e) }))
  },
  async stat(file) {
    const s = await lstat(file)
    return { size: s.size, mtimeMs: s.mtimeMs }
  },
  lines: fsLines,
  async readSmall(file, maxBytes) {
    const fh = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
      const s = await fh.stat()
      if (!s.isFile() || s.size > maxBytes) return null
      return (await fh.readFile({ encoding: 'utf8' }))
    } finally {
      await fh.close()
    }
  },
}
