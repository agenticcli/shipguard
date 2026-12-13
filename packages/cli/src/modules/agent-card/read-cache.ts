/**
 * agent-card/read-cache.ts: one run is one snapshot. This wraps a `ReachReader` so each path is asked of the disk once per run: the
 * same answer (text, link, kind or folder listing) is handed back on every later ask. The inner reader keeps all its rules (no link
 * followed, size cap, strict text); nothing is added to them and nothing is read that the inner reader would not read.
 *
 * The large read (`~/.claude.json`, up to 16 MB, mostly chat history) is not kept: one caller reads it once and keeps only the
 * tool-server parts it needs, so the text is dropped as soon as that caller is done. A second ask would read it again, and the
 * budget test fails on that.
 */
import type { DirList, PathKind, ReachReader, TextRead } from './axes.js'

export function cachedReader(inner: ReachReader): ReachReader {
  const text = new Map<string, TextRead>()
  const links = new Map<string, string | null>()
  const kinds = new Map<string, PathKind>()
  const dirs = new Map<string, DirList>()
  const once = <T>(memo: Map<string, T>, key: string, read: () => T): T => {
    if (memo.has(key)) return memo.get(key) as T
    const v = read()
    memo.set(key, v)
    return v
  }
  const large = inner.readLarge
  return {
    readText: (p: string): TextRead => once(text, p, () => inner.readText(p)),
    readLink: (p: string): string | null => once(links, p, () => inner.readLink(p)),
    pathKind: (p: string): PathKind => once(kinds, p, () => inner.pathKind(p)),
    ...(inner.listDir === undefined ? {} : { listDir: (p: string): DirList => once(dirs, p, () => inner.listDir!(p)) }),
    ...(large === undefined ? {} : { readLarge: (p: string): TextRead => large.call(inner, p) }),
  }
}
