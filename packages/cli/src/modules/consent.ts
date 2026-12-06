/**
 * modules/consent.ts: the consent store for reads outside the scan root (plan v9 section 1.1).
 *
 * One ask, from a terminal, stored in the user config dir. No consent = no read, and one line says so.
 * What cannot create a consent (each one tested): `--yes`, an environment variable, a run without a
 * terminal, and a hand-written file. `recordConsent` has no flag or env input that answers for the user;
 * the file carries a proof only `recordConsent` writes (a keyed hash over the scope and the time, with a
 * random key made on first use), so a file written by hand is refused.
 *
 * Honest limit: a local agent can open a pseudo-terminal, so no text says consent "cannot be faked".
 */
import { createInterface } from 'node:readline/promises'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { hmac } from '@noble/hashes/hmac.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { readConfigText, writeConfigText, removeConfigFile } from '../core/config-store.js'
import { getConfigDir } from '../core/telemetry-config.js'
import { detectCi } from '../core/telemetry.js'
import { logger } from '../utils/logger.js'
import type { ConsentScope } from './types.js'

const CONSENT_FILE = 'consent.json'
const KEY_FILE = 'consent.key'
const MAX_BYTES = 8 * 1024

export const CONSENT_QUESTIONS: Record<ConsentScope, string> = {
  'user-level-read':
    'ShipGuard can read your agent setup folders on this machine (for example ~/.claude and ~/.codex) to count skills, plugins and MCP servers. ' +
    'It reads only, starts nothing, and sends nothing. Allow it? [y/N] ',
}

export interface ConsentDeps {
  /** The config folder; default ~/.config/shipguard. */
  dir?: string
  now?: () => number
  /** Both stdin and stdout are a terminal and no CI signal is set. */
  isTerminal?: () => boolean
  /** Ask the question and return the person's answer. */
  ask?: (question: string) => Promise<boolean>
}

const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')

function proofFor(key: string, scope: ConsentScope, at: string): string {
  const enc = new TextEncoder()
  return hex(hmac(sha256, enc.encode(key), enc.encode(`consent-v1\n${scope}\n${at}`)))
}

function readKey(dir: string): string | null {
  const read = readConfigText(join(dir, KEY_FILE), 256)
  return read.state === 'ok' && /^[0-9a-f]{64}$/.test(read.text.trim()) ? read.text.trim() : null
}

function readGrants(dir: string): Record<string, { at: string; proof: string }> {
  const read = readConfigText(join(dir, CONSENT_FILE), MAX_BYTES)
  if (read.state !== 'ok') {
    if (read.state === 'unsafe') logger.warn(`[shipguard] consent file ignored (${read.why}); no consent is recorded`)
    return {}
  }
  try {
    const parsed: unknown = JSON.parse(read.text)
    const grants = (parsed as { grants?: unknown })?.grants
    return typeof grants === 'object' && grants !== null && !Array.isArray(grants) ? (grants as Record<string, { at: string; proof: string }>) : {}
  } catch (err) {
    logger.warn(`[shipguard] consent file is not valid JSON and is ignored: ${err instanceof Error ? err.message : String(err)}`)
    return {}
  }
}

/** True only for a consent that `recordConsent` wrote on this machine (valid proof). Reads nothing outside the config dir. */
export function hasConsent(scope: ConsentScope, deps: Pick<ConsentDeps, 'dir'> = {}): boolean {
  const dir = deps.dir ?? getConfigDir()
  const grant = readGrants(dir)[scope]
  if (!grant || typeof grant.at !== 'string' || typeof grant.proof !== 'string') return false
  const key = readKey(dir)
  return key !== null && proofFor(key, scope, grant.at) === grant.proof
}

export type RecordConsentResult = { ok: true } | { ok: false; reason: 'NOT_A_TERMINAL' | 'DECLINED' | 'WRITE_FAILED' }

async function askOnTerminal(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stderr })
  try {
    const answer = await rl.question(question)
    return /^y(es)?$/i.test(answer.trim())
  } finally {
    rl.close()
  }
}

const defaultIsTerminal = (): boolean => Boolean(process.stdin.isTTY) && Boolean(process.stdout.isTTY) && !detectCi()

/** Ask once, from a terminal, and store the answer. Without a terminal nothing is asked and nothing is stored. */
export async function recordConsent(scope: ConsentScope, deps: ConsentDeps = {}): Promise<RecordConsentResult> {
  const isTerminal = deps.isTerminal ?? defaultIsTerminal
  if (!isTerminal()) return { ok: false, reason: 'NOT_A_TERMINAL' }
  const answered = await (deps.ask ?? askOnTerminal)(CONSENT_QUESTIONS[scope])
  if (!answered) return { ok: false, reason: 'DECLINED' }
  const dir = deps.dir ?? getConfigDir()
  let key = readKey(dir)
  if (key === null) {
    key = randomBytes(32).toString('hex')
    if (!writeConfigText(dir, KEY_FILE, key + '\n')) return { ok: false, reason: 'WRITE_FAILED' }
  }
  const at = new Date((deps.now ?? Date.now)()).toISOString()
  const grants = { ...readGrants(dir), [scope]: { at, proof: proofFor(key, scope, at) } }
  return writeConfigText(dir, CONSENT_FILE, JSON.stringify({ version: 1, grants }, null, 2) + '\n') ? { ok: true } : { ok: false, reason: 'WRITE_FAILED' }
}

/** Remove one consent (the file is rewritten without it). */
export function revokeConsent(scope: ConsentScope, deps: Pick<ConsentDeps, 'dir'> = {}): boolean {
  const dir = deps.dir ?? getConfigDir()
  const grants = readGrants(dir)
  delete grants[scope]
  if (Object.keys(grants).length === 0) return removeConfigFile(join(dir, CONSENT_FILE))
  return writeConfigText(dir, CONSENT_FILE, JSON.stringify({ version: 1, grants }, null, 2) + '\n')
}
