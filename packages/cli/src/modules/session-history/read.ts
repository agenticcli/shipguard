/**
 * session-history/read.ts: `readSessions`, the streaming reader for Claude Code session files.
 *
 * Layout read (checked on real files): `<root>/<folder>/<session id>.jsonl` and
 * `<root>/<folder>/<session id>/subagents/agent-*.jsonl` with an optional `agent-*.meta.json` beside it. One JSON object per line.
 *
 * Rules: the caller names the folders (nothing is guessed); links are never followed; a file is read line by line, never whole;
 * every cap that cuts something is counted in the report; nothing is written and nothing is sent anywhere.
 * Output holds counts, names and dates only (see names.ts and types.ts).
 */
import { createHash } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { logger } from '../../utils/logger.js'
import { FileCounter } from './counter.js'
import { nameCache } from './names.js'
import { fsReader, type SessionReader } from './reader.js'
import type { ReadLimits, ReadOptions, ReadReport, ReadResult, ReadSkipped, SessionCounts } from './types.js'

export const DEFAULT_LIMITS: Readonly<ReadLimits> = {
  maxFiles: 5000,
  maxBytesPerFile: 1024 * 1024 * 1024,
  maxLineBytes: 4 * 1024 * 1024,
  timeBudgetMs: 120_000,
}

const MAX_DEPTH = 6
const META_MAX_BYTES = 64 * 1024
const CHECK_EVERY = 512
const SESSION_FILE_RE = /^[A-Za-z0-9._-]+\.jsonl$/
const SUBAGENT_FILE_RE = /^agent-[A-Za-z0-9._-]+\.jsonl$/

interface Candidate {
  path: string
  kind: 'main' | 'subagent'
  sessionId: string
  mtimeMs: number
}

const emptySkipped = (): ReadSkipped => ({
  rootsMissing: 0, rootsLinked: 0, rootsNotFolder: 0, linksSkipped: 0, foldersUnreadable: 0, foldersTooDeep: 0,
  notSessionFiles: 0, filesOlderThanWindow: 0, filesStatFailed: 0, filesOverLimit: 0, filesUnreadable: 0,
  filesTruncated: 0, filesNotReached: 0, filesWithoutActivityInWindow: 0, metaUnreadable: 0, linesTooLong: 0,
  linesBroken: 0, linesCompactSummary: 0, linesWithoutTime: 0, duplicateRecords: 0, trackingOverflow: 0,
})

function toMs(value: Date | number, what: string): number {
  const ms = value instanceof Date ? value.getTime() : value
  if (typeof ms !== 'number' || !Number.isFinite(ms)) throw new TypeError(`session-history: ${what} is not a valid time`)
  return ms
}

function limitsOf(over: Partial<ReadLimits> | undefined): ReadLimits {
  const out = { ...DEFAULT_LIMITS, ...(over ?? {}) }
  for (const [key, value] of Object.entries(out)) {
    if (!Number.isFinite(value) || value <= 0) throw new TypeError(`session-history: limit ${key} must be a positive number`)
  }
  return out
}

const keyOf = (sessionId: string): string => createHash('sha256').update(sessionId).digest('hex').slice(0, 12)
const errCode = (err: unknown): string => String((err as NodeJS.ErrnoException)?.code ?? 'ERR')

/** Reads the session files under the roots and returns counts for the window. */
export async function readSessions(opts: ReadOptions): Promise<ReadResult> {
  if (!Array.isArray(opts.roots) || opts.roots.some((r) => typeof r !== 'string' || !isAbsolute(r))) {
    throw new TypeError('session-history: roots must be absolute folder paths')
  }
  const sinceMs = toMs(opts.since, 'since')
  const untilMs = toMs(opts.until, 'until')
  if (!(sinceMs < untilMs)) throw new TypeError('session-history: since must be before until')
  const limits = limitsOf(opts.limits)
  const reader: SessionReader = opts.reader ?? fsReader
  const now = opts.now ?? Date.now
  const started = now()
  const outOfTime = (): boolean => now() - started > limits.timeBudgetMs

  const skipped = emptySkipped()
  const report: ReadReport = { filesRead: 0, charsRead: 0, linesRead: 0, skipped, stoppedBy: null }
  const env = { sinceIso: new Date(sinceMs).toISOString(), untilIso: new Date(untilMs).toISOString(), skipped, name: nameCache() }

  // 1. List the session files. Links are counted and never followed.
  const found: Array<Omit<Candidate, 'mtimeMs'>> = []
  const walk = async (dir: string, rel: string[]): Promise<void> => {
    if (outOfTime()) {
      report.stoppedBy = 'time'
      return
    }
    if (rel.length > MAX_DEPTH) {
      skipped.foldersTooDeep++
      return
    }
    let entries
    try {
      entries = await reader.list(dir)
    } catch (err) {
      skipped.foldersUnreadable++
      logger.debug(`session-history: a folder could not be listed (${errCode(err)})`)
      return
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const e of entries) {
      if (report.stoppedBy !== null) return
      const path = `${dir.endsWith('/') ? dir : `${dir}/`}${e.name}`
      if (e.kind === 'link') skipped.linksSkipped++
      else if (e.kind === 'dir') await walk(path, [...rel, e.name])
      else if (e.kind === 'file') {
        if (e.name.endsWith('.meta.json')) continue
        const segs = [...rel, e.name]
        if (e.name.endsWith('.jsonl') && SUBAGENT_FILE_RE.test(e.name) && rel.length >= 2 && rel[rel.length - 1] === 'subagents') {
          found.push({ path, kind: 'subagent', sessionId: rel[rel.length - 2] ?? '' })
        } else if (SESSION_FILE_RE.test(e.name) && segs.length <= 2) {
          found.push({ path, kind: 'main', sessionId: e.name.slice(0, -'.jsonl'.length) })
        } else skipped.notSessionFiles++
      } else skipped.notSessionFiles++
    }
  }
  for (const root of opts.roots) {
    const kind = await reader.kind(root)
    if (kind === 'missing') skipped.rootsMissing++
    else if (kind === 'link') skipped.rootsLinked++
    else if (kind !== 'dir') skipped.rootsNotFolder++
    else await walk(root, [])
  }

  // 2. Keep the files touched since the start of the window; the newest `maxFiles` of them.
  const candidates: Candidate[] = []
  for (const f of found) {
    if (outOfTime()) {
      report.stoppedBy = 'time'
      skipped.filesNotReached++
      continue
    }
    try {
      const s = await reader.stat(f.path)
      if (s.mtimeMs < sinceMs) skipped.filesOlderThanWindow++
      else candidates.push({ ...f, mtimeMs: s.mtimeMs })
    } catch (err) {
      skipped.filesStatFailed++
      logger.debug(`session-history: a file could not be checked (${errCode(err)})`)
    }
  }
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  skipped.filesOverLimit += Math.max(0, candidates.length - limits.maxFiles)
  const chosen = candidates.slice(0, limits.maxFiles).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))

  // 3. Read each file line by line.
  const sessions: SessionCounts[] = []
  for (let i = 0; i < chosen.length; i++) {
    const file = chosen[i]
    if (file === undefined) continue
    if (outOfTime()) {
      report.stoppedBy = 'time'
      skipped.filesNotReached += chosen.length - i
      break
    }
    const counter = new FileCounter(env)
    let n = 0
    let timedOut = false
    try {
      for await (const step of reader.lines(file.path, { maxBytes: limits.maxBytesPerFile, maxLineBytes: limits.maxLineBytes })) {
        if ('text' in step) {
          report.linesRead++
          report.charsRead += step.text.length
          counter.line(step.text)
        } else if (step.skipped === 'too-long') skipped.linesTooLong++
        else skipped.filesTruncated++
        if (++n % CHECK_EVERY === 0 && outOfTime()) {
          timedOut = true
          break
        }
      }
      report.filesRead++
    } catch (err) {
      skipped.filesUnreadable++
      logger.debug(`session-history: a file could not be read (${errCode(err)})`)
      continue
    }
    if (timedOut) {
      report.stoppedBy = 'time'
      skipped.filesTruncated++
      skipped.filesNotReached += chosen.length - i - 1
    }
    if (counter.hasActivity) {
      const agentType = file.kind === 'subagent' ? await metaType(reader, file.path, env.name, skipped) : null
      const result = counter.result(file.kind, keyOf(file.sessionId), agentType)
      if (result) sessions.push(result)
    } else skipped.filesWithoutActivityInWindow++
    if (timedOut) break
  }
  sessions.sort(
    (a, b) =>
      (a.firstAt < b.firstAt ? -1 : a.firstAt > b.firstAt ? 1 : 0) ||
      (a.sessionKey < b.sessionKey ? -1 : a.sessionKey > b.sessionKey ? 1 : 0) ||
      (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0) ||
      ((a.agentType ?? '') < (b.agentType ?? '') ? -1 : (a.agentType ?? '') > (b.agentType ?? '') ? 1 : 0),
  )
  return { sessions, report }
}

/** The sub-agent type from the sibling meta file: a name, or null when there is no usable one. */
async function metaType(reader: SessionReader, jsonlPath: string, name: (raw: unknown) => string, skipped: ReadSkipped): Promise<string | null> {
  const metaPath = `${jsonlPath.slice(0, -'.jsonl'.length)}.meta.json`
  try {
    const text = await reader.readSmall(metaPath, META_MAX_BYTES)
    if (text === null) {
      skipped.metaUnreadable++
      return null
    }
    const meta: unknown = JSON.parse(text)
    const type = typeof meta === 'object' && meta !== null ? (meta as Record<string, unknown>).agentType : undefined
    return typeof type === 'string' ? name(type) : null
  } catch (err) {
    if (errCode(err) !== 'ENOENT') skipped.metaUnreadable++
    logger.debug(`session-history: a sub-agent meta file could not be read (${errCode(err)})`)
    return null
  }
}
