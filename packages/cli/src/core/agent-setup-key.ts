/**
 * core/agent-setup-key.ts: the local secret behind the tag on a masked agent-setup text (see `cleanText` in setup.ts).
 * A random 32-byte key per install, kept in `agent-setup-mask.key` of the CLI's own config folder (the one that holds the
 * login and telemetry files: folder mode 700 when this code creates it, file mode 600, created on first use). The key is
 * never printed and never put in a report, history, telemetry, hook text or log. If it cannot be read or created, there is
 * NO key: the caller emits the plain mask without a tag (never an unkeyed hash, never a per-run random key).
 */
import { chmodSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import { getConfigDir } from './telemetry-config.js'
import { logger } from '../utils/logger.js'

export const MASK_KEY_NAME = 'agent-setup-mask.key'
const KEY_BYTES = 32
const MIN_BYTES = 16

const cache = new Map<string, Buffer | null>()

/** The install's mask key, or null when it can neither be read nor created. Never throws. */
export function maskKey(dir: string = getConfigDir()): Buffer | null {
  if (cache.has(dir)) return cache.get(dir) ?? null
  const key = readOrCreate(dir)
  cache.set(dir, key)
  return key
}

/** Test hook: forget the cached keys. */
export function resetMaskKeyCache(): void {
  cache.clear()
}

function readOrCreate(dir: string): Buffer | null {
  const file = join(dir, MASK_KEY_NAME)
  try {
    const st = lstatSync(file, { throwIfNoEntry: false })
    if (st) {
      if (!st.isFile() || st.size > 256) throw new Error('the key file is not a small regular file')
      const hex = readFileSync(file, 'utf-8').trim()
      if (!/^[0-9a-f]+$/.test(hex) || hex.length < MIN_BYTES * 2 || hex.length % 2 !== 0) throw new Error('the key file has a wrong shape')
      return Buffer.from(hex, 'hex')
    }
    const key = randomBytes(KEY_BYTES)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const tmp = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
    try {
      writeFileSync(tmp, key.toString('hex') + '\n', { encoding: 'utf-8', flag: 'wx', mode: 0o600 })
      if (process.platform !== 'win32') chmodSync(tmp, 0o600)
      renameSync(tmp, file)
    } catch (err) {
      rmSync(tmp, { force: true })
      throw err
    }
    return key
  } catch (err) {
    logger.warn(`ShipGuard has no agent setup key, so masked texts carry no tag: ${err instanceof Error ? err.message : String(err)}`)
    return null
  }
}
