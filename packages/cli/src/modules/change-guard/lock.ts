/**
 * change-guard/lock.ts: the user-level lock file. Written and read only here.
 *
 * Location: ~/.config/shipguard/agent.lock.json (mode 600 in a 700 folder, written atomically). It holds names, values and
 * hashes of settings content only (see types.ts); never key-file contents or project source.
 *
 * `lockSha256` covers the rest of the file, so a hand edit or a half-written file is noticed. It is not a signature: a
 * program that can write the file can also recompute it, which is why `approve` says so. A lock that cannot be trusted is
 * reported as such (missing, unreadable, tampered), never as "all quiet".
 */
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { readConfigText, writeConfigText } from '../../core/config-store.js'
import { getConfigDir } from '../../core/telemetry-config.js'
import { logger } from '../../utils/logger.js'
import { toEntries } from './entries.js'
import { ENTRY_KINDS, LOCK_SCHEMA, type AttrValue, type LockBody, type LockEntry, type LockFile, type SetupFacts } from './types.js'

export const LOCK_FILE = 'agent.lock.json'
const MAX_LOCK_BYTES = 4 * 1024 * 1024

export const lockPath = (dir: string = getConfigDir()): string => join(dir, LOCK_FILE)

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

const hashBody = (body: LockBody): string => createHash('sha256').update(stableStringify(body)).digest('hex')

export function buildLock(facts: SetupFacts, approvedAt: string, scannerVersion: string): LockFile {
  const body: LockBody = { schema: LOCK_SCHEMA, approvedAt, scannerVersion, entries: toEntries(facts).map(({ key, kind, attrs }) => ({ key, kind, attrs })) }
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

export type ReadLockResult =
  | { state: 'ok'; lock: LockFile }
  | { state: 'missing' }
  | { state: 'unreadable'; why: string }
  | { state: 'tampered'; why: string }

const isAttr = (v: unknown): v is AttrValue =>
  v === null || typeof v === 'string' || typeof v === 'boolean' || (Array.isArray(v) && v.every((x) => typeof x === 'string'))

function validEntry(e: unknown): e is LockEntry {
  if (e === null || typeof e !== 'object') return false
  const o = e as Record<string, unknown>
  if (typeof o.key !== 'string' || typeof o.kind !== 'string' || !(ENTRY_KINDS as readonly string[]).includes(o.kind)) return false
  if (o.attrs === null || typeof o.attrs !== 'object' || Array.isArray(o.attrs)) return false
  return Object.values(o.attrs as Record<string, unknown>).every(isAttr)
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
  if (
    o === null || typeof o !== 'object' || o.schema !== LOCK_SCHEMA || typeof o.approvedAt !== 'string' ||
    typeof o.scannerVersion !== 'string' || typeof o.lockSha256 !== 'string' || !Array.isArray(o.entries) || !o.entries.every(validEntry)
  ) {
    return { state: 'tampered', why: 'the file does not have the lock layout' }
  }
  const { lockSha256, ...body } = o as unknown as LockFile
  if (hashBody(body as LockBody) !== lockSha256) return { state: 'tampered', why: 'the file does not match its own hash (it was edited outside ShipGuard)' }
  return { state: 'ok', lock: o as unknown as LockFile }
}
