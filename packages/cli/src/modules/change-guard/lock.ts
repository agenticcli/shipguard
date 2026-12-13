/**
 * change-guard/lock.ts: the user-level lock file. Written and read only here.
 *
 * Location: ~/.config/shipguard/agent.lock.json (mode 600 in a 700 folder, written atomically). It holds names, values and
 * keyed hashes of settings content only (see types.ts); never key-file contents, rule text, project folders or project source.
 * One baseline per project: a project is named by a keyed hash of its folder, so switching projects compares like with like,
 * and a project that was never approved is reported as that, never as "all quiet".
 *
 * The key for those hashes is 32 random bytes in `agent.lock.key` beside the lock (mode 600, never a symlink). Without it a
 * lock file cannot be used to confirm a guess at a short secret inside a rule. A lock whose key is missing or unusable is
 * reported as unreadable, and a lock that was written with another key is reported as that.
 *
 * `lockSha256` covers the rest of the file, so a hand edit or a half-written file is noticed. It is not a signature: a
 * program that can write the file can also recompute it, which is why `approve` says so. A lock that cannot be trusted is
 * reported as such (missing, unreadable, tampered), never as "all quiet".
 */
import { createHash, randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { readConfigText, writeConfigText } from '../../core/config-store.js'
import { getConfigDir } from '../../core/telemetry-config.js'
import { logger } from '../../utils/logger.js'
import { keyedHash, toEntries } from './entries.js'
import {
  ENTRY_KINDS, LOCK_SCHEMA, MAX_PROJECTS, type AttrValue, type LockBody, type LockEntry, type LockFile, type ProjectBaseline, type SetupFacts,
} from './types.js'

export const LOCK_FILE = 'agent.lock.json'
const MAX_LOCK_BYTES = 4 * 1024 * 1024

export const KEY_FILE = 'agent.lock.key'
const KEY_CHECK_WORD = 'lock-key-check'
const KEY_HEX = /^[0-9a-f]{64}$/
/** The earlier lock layouts this program knows it replaced. */
const OLDER_SCHEMA = /^shipguard-agent-lock\/[12]$/
/** A lock-shaped schema name with any other number: not an older layout this program knows, so it is not trusted. */
const UNKNOWN_SCHEMA = /^shipguard-agent-lock\/[0-9]+$/
const PROJECT_ID = /^[0-9a-f]{64}$/

export const lockPath = (dir: string = getConfigDir()): string => join(dir, LOCK_FILE)
export const saltPath = (dir: string = getConfigDir()): string => join(dir, KEY_FILE)

/** JSON with object keys in sorted order at every level, so equal content is equal bytes. */
export function stableStringify(value: unknown, indent?: number): string {
  const sortKeys = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sortKeys)
    if (v !== null && typeof v === 'object') {
      const o = v as Record<string, unknown>
      return Object.fromEntries(Object.keys(o).sort().map((k) => [k, sortKeys(o[k])]))
    }
    return v
  }
  return JSON.stringify(sortKeys(value), null, indent)
}

export type SaltResult = { ok: true; salt: string } | { ok: false; state: 'missing' | 'unusable'; why: string }

/** The per-machine key beside the lock. Read with the same checks as the lock: a regular file, owner-only, small. */
export function loadSalt(dir: string = getConfigDir()): SaltResult {
  const read = readConfigText(saltPath(dir), 256)
  if (read.state === 'missing') return { ok: false, state: 'missing', why: 'the key file beside it is missing' }
  if (read.state === 'unsafe') return { ok: false, state: 'unusable', why: `the key file beside it cannot be used (${read.why})` }
  const text = read.text.trim()
  return KEY_HEX.test(text) ? { ok: true, salt: text } : { ok: false, state: 'unusable', why: 'the key file beside it is not a valid key' }
}

/** Writes a fresh random key (replacing a file or link that is there) and reads it back, so what is used is what is on disk. */
function createSalt(dir: string): SaltResult {
  if (!writeConfigText(dir, KEY_FILE, randomBytes(32).toString('hex') + '\n')) {
    logger.warn('[shipguard] the key file for the approved-setup lock could not be written (safe mode, a read-only folder or a full disk)')
    return { ok: false, state: 'unusable', why: 'the key file could not be written' }
  }
  return loadSalt(dir)
}

/** Names the baseline of one project: a keyed hash of its folder (or of "no project"), never the folder itself. */
export const projectIdOf = (salt: string, facts: SetupFacts): string => keyedHash(salt, `project:${facts.project ?? ''}`)

export const keyCheckOf = (salt: string): string => keyedHash(salt, KEY_CHECK_WORD)

const hashBody = (body: LockBody): string => createHash('sha256').update(stableStringify(body)).digest('hex')

/** The lock with this project's baseline replaced by the setup now. Other projects are kept, up to MAX_PROJECTS (the oldest approval goes first). */
export function buildLock(facts: SetupFacts, approvedAt: string, scannerVersion: string, salt: string, previous: LockFile | null = null): LockFile {
  const id = projectIdOf(salt, facts)
  const baseline: ProjectBaseline = { approvedAt, entries: toEntries(facts, salt).map(({ key, kind, attrs }) => ({ key, kind, attrs })) }
  const projects: Record<string, ProjectBaseline> = { ...(previous?.projects ?? {}), [id]: baseline }
  const others = Object.keys(projects).filter((k) => k !== id).sort((x, y) => (projects[x]?.approvedAt ?? '').localeCompare(projects[y]?.approvedAt ?? ''))
  for (const old of others.slice(0, Math.max(0, others.length + 1 - MAX_PROJECTS))) delete projects[old]
  const body: LockBody = { schema: LOCK_SCHEMA, scannerVersion, keyCheck: keyCheckOf(salt), projects }
  return { ...body, lockSha256: hashBody(body) }
}

export type WriteLockResult = { ok: true; path: string } | { ok: false; reason: string }

export function writeLock(lock: LockFile, dir: string = getConfigDir()): WriteLockResult {
  const ok = writeConfigText(dir, LOCK_FILE, stableStringify(lock, 2) + '\n')
  if (!ok) {
    logger.warn('[shipguard] the approved-setup lock could not be written (safe mode, a read-only folder or a full disk)')
    return { ok: false, reason: 'the lock file could not be written' }
  }
  return { ok: true, path: lockPath(dir) }
}

/**
 * Records the setup now as approved for its project. A readable lock that matches a usable key keeps its other projects; any
 * other state (missing, unreadable, tampered, older, a replaced key) starts over with an empty lock. The key itself is kept
 * when it is usable; a new one is made only when it is missing or unusable.
 */
export function approveSetup(facts: SetupFacts, approvedAt: string, scannerVersion: string, dir: string = getConfigDir()): WriteLockResult {
  const old = readLock(dir)
  const key = loadSalt(dir)
  const usable = old.state === 'ok' && key.ok && old.lock.keyCheck === keyCheckOf(key.salt)
  const salt = key.ok ? key : createSalt(dir)
  if (!salt.ok) return { ok: false, reason: salt.why }
  return writeLock(buildLock(facts, approvedAt, scannerVersion, salt.salt, usable && old.state === 'ok' ? old.lock : null), dir)
}

export type ReadLockResult =
  | { state: 'ok'; lock: LockFile }
  | { state: 'missing' }
  | { state: 'unreadable'; why: string }
  | { state: 'tampered'; why: string }
  /** Written by an older version of ShipGuard: it cannot be compared, so it is approved again. */
  | { state: 'older' }
  /** A lock-shaped file with a layout number this version does not know (newer, or written by hand): never trusted. */
  | { state: 'unknown-schema' }

const isAttr = (v: unknown): v is AttrValue =>
  v === null || typeof v === 'string' || typeof v === 'boolean' || (Array.isArray(v) && v.every((x) => typeof x === 'string'))

function validEntry(e: unknown): e is LockEntry {
  if (e === null || typeof e !== 'object') return false
  const o = e as Record<string, unknown>
  if (typeof o.key !== 'string' || typeof o.kind !== 'string' || !(ENTRY_KINDS as readonly string[]).includes(o.kind)) return false
  if (o.attrs === null || typeof o.attrs !== 'object' || Array.isArray(o.attrs)) return false
  return Object.values(o.attrs as Record<string, unknown>).every(isAttr)
}

function validProjects(p: unknown): p is Record<string, ProjectBaseline> {
  if (p === null || typeof p !== 'object' || Array.isArray(p)) return false
  return Object.entries(p as Record<string, unknown>).every(([id, b]) => {
    if (!PROJECT_ID.test(id) || b === null || typeof b !== 'object') return false
    const o = b as Record<string, unknown>
    return typeof o.approvedAt === 'string' && Array.isArray(o.entries) && o.entries.every(validEntry)
  })
}

export function readLock(dir: string = getConfigDir()): ReadLockResult {
  const read = readConfigText(lockPath(dir), MAX_LOCK_BYTES)
  if (read.state === 'missing') return { state: 'missing' }
  if (read.state === 'unsafe') return { state: 'unreadable', why: read.why }
  let parsed: unknown
  try {
    parsed = JSON.parse(read.text)
  } catch (err) {
    logger.debug(`change-guard: lock is not valid JSON: ${err instanceof Error ? err.message : String(err)}`)
    return { state: 'tampered', why: 'the file is not valid JSON' }
  }
  const o = parsed as Record<string, unknown> | null
  if (o !== null && typeof o === 'object' && typeof o.schema === 'string' && o.schema !== LOCK_SCHEMA) {
    if (OLDER_SCHEMA.test(o.schema)) return { state: 'older' }
    if (UNKNOWN_SCHEMA.test(o.schema)) return { state: 'unknown-schema' }
  }
  if (
    o === null || typeof o !== 'object' || o.schema !== LOCK_SCHEMA || typeof o.keyCheck !== 'string' || typeof o.scannerVersion !== 'string' ||
    typeof o.lockSha256 !== 'string' || !validProjects(o.projects)
  ) {
    return { state: 'tampered', why: 'the file does not have the lock layout' }
  }
  const { lockSha256, ...body } = o as unknown as LockFile
  if (hashBody(body as LockBody) !== lockSha256) return { state: 'tampered', why: 'the file does not match its own hash (it was edited outside ShipGuard)' }
  return { state: 'ok', lock: o as unknown as LockFile }
}
