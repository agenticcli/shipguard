/**
 * modules/consent.ts: the consent store for reads outside the scan root (plan v9 section 1.1).
 *
 * One ask, from a terminal, stored in the user config dir. No consent = no read, and one line says so.
 * What cannot create a consent (each one tested): `--yes`, an environment variable, a run without a
 * terminal, and a hand-written file. `recordConsent` has no flag or env input that answers for the user;
 * the file carries a proof only `recordConsent` writes (a keyed hash over the scope, the time and, for the home-folder
 * questions, the question text, with a random key made on first use), so a file written by hand is refused and a
 * yes to an older wording is asked again.
 *
 * Honest limit: a local agent can open a pseudo-terminal, so no text says consent "cannot be faked".
 * The key sits next to the consent file (both 0600 in a 0700 folder, and a file others can read is refused),
 * so the proof stops a hand-written or edited file, a file copied from another machine and another user's
 * reach; it does not stop a program running as the same user, which can read the key, or can answer the
 * question itself on a pseudo-terminal. A keyring would not change that for a same-user program, and ShipGuard
 * has no native keyring dependency, so the key stays a private file.
 */
import { createInterface } from 'node:readline/promises'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { hmac } from '@noble/hashes/hmac.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { readConfigText, writeConfigText, removeConfigFile } from '../core/config-store.js'
import { getConfigDir, isSafeMode } from '../core/telemetry-config.js'
import { detectCi } from '../core/telemetry.js'
import { logger } from '../utils/logger.js'
import type { ConsentScope } from './types.js'

export const CONSENT_FILE = 'consent.json'
export const KEY_FILE = 'consent.key'
const MAX_BYTES = 8 * 1024

export const CONSENT_QUESTIONS: Record<ConsentScope, string> = {
  'user-level-read':
    'ShipGuard can read your agent setup folders on this machine (for example ~/.claude and ~/.codex) to count skills, plugins and MCP servers. ' +
    'It reads only, starts nothing, and sends nothing. Allow it? [y/N] ',
  'machine-settings-read':
    'ShipGuard can check a short fixed list of agent settings on this machine: your Claude Code settings (~/.claude/settings.json and the managed settings file), ' +
    '~/.codex/config.toml, the MCP servers in ~/.claude.json and ~/.cursor/mcp.json. It reads only those files, shows setting names and file paths (never values), and sends nothing. Allow it? [y/N] ',
  'agent-reach-read':
    "ShipGuard will now read your coding agents' settings files in your home folder (including the managed settings under /etc/codex), the names (not values) of key-like shell variables, " +
    'and the agent versions from their install links. It also opens your shell start-up files (~/.bashrc, ~/.bash_profile, ~/.profile, ~/.zshrc, ~/.zprofile, ~/.zshenv), ' +
    'your git settings (~/.gitconfig, ~/.config/git/config) and the scripts inside your home skill folders (for unpinned installs and risky shell), and checks export values for keys typed in. ' +
    'Values are checked in memory and never kept, shown or sent: only a yes or no comes out. ' +
    'It checks which files that usually hold keys exist, by name and permissions only, never inside. ' +
    'It starts nothing. Nothing it reads is sent. Full list: shipguard agents --what-it-reads. Allow? [y/N] ',
  'session-history-read':
    "ShipGuard will now read all of your coding agent's saved session files (in ~/.claude/projects, a very large history only in part), " +
    'and it reads them again on every `shipguard agents` run, including --json runs, which never ask. ' +
    'From each line it takes only the tool name, the tool server name, the skill name, the sub-agent type name, the guard script name inside a hook command, the time of the line, whether the skip-permission flag was on, and the first word of each shell command (never the arguments), ' +
    'plus the names of typed slash commands and permission and hook refusals, to count what you used and to compare it with what your settings allow. Full list: shipguard agents --what-it-reads. ' +
    'It may show counts and names: no message, command argument, path or file content is kept, shown or sent. ' +
    'Only counts are kept, in your project\'s findings file (no names are saved), and nothing is sent. Nothing leaves this machine. ' +
    'Allow? [y/N] ',
}

/**
 * Scopes whose stored yes is tied to the text of the question it answered: a changed text is asked again. The two questions
 * that never changed keep their earlier yes (proof over scope and time only).
 */
const TEXT_BOUND_SCOPES: ReadonlySet<ConsentScope> = new Set<ConsentScope>(['agent-reach-read', 'session-history-read'])

/** Scopes whose question waits as long as the person needs (a person ran the command and is reading it). */
const NO_TIMEOUT_SCOPES: ReadonlySet<ConsentScope> = new Set<ConsentScope>(['agent-reach-read', 'session-history-read'])

export interface ConsentDeps {
  /** The config folder; default ~/.config/shipguard. */
  dir?: string
  now?: () => number
  /** Both stdin and stdout are a terminal and no CI signal is set. */
  isTerminal?: () => boolean
  /** Ask the question and return the person's answer; null = no answer in time (counts as no, nothing is stored). */
  ask?: (question: string) => Promise<boolean | null>
  /** How long the default question waits for an answer (default 20 s). Ignored for a scope that has no timeout. */
  timeoutMs?: number
  /** Where the default question reads and writes (tests). Default: stdin and stderr. */
  io?: { input: NodeJS.ReadableStream; output: NodeJS.WritableStream }
  /** Store a "no" so the same question is not asked again by a scan (default: not stored). */
  rememberDecline?: boolean
}

const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')

function proofFor(key: string, scope: ConsentScope, at: string): string {
  const enc = new TextEncoder()
  // A text-bound scope also covers a fingerprint of the question text, so a yes given to an older wording does not count.
  const message = TEXT_BOUND_SCOPES.has(scope)
    ? `consent-v2\n${scope}\n${hex(sha256(enc.encode(CONSENT_QUESTIONS[scope])))}\n${at}`
    : `consent-v1\n${scope}\n${at}`
  return hex(hmac(sha256, enc.encode(key), enc.encode(message)))
}

function readKey(dir: string): string | null {
  const read = readConfigText(join(dir, KEY_FILE), 256)
  return read.state === 'ok' && /^[0-9a-f]{64}$/.test(read.text.trim()) ? read.text.trim() : null
}

type Grants = Record<string, { at: string; proof: string }>
/** A recorded "no" (scope -> time): it only stops the question being asked again; it grants nothing, so a hand-written one is harmless. */
type Declines = Record<string, string>

function readStore(dir: string): { grants: Grants; declines: Declines } {
  const read = readConfigText(join(dir, CONSENT_FILE), MAX_BYTES)
  if (read.state !== 'ok') {
    if (read.state === 'unsafe') logger.warn(`[shipguard] consent file ignored (${read.why}); no consent is recorded`)
    return { grants: {}, declines: {} }
  }
  try {
    const parsed = JSON.parse(read.text) as { grants?: unknown; declines?: unknown }
    const obj = (v: unknown): boolean => typeof v === 'object' && v !== null && !Array.isArray(v)
    return { grants: obj(parsed?.grants) ? (parsed.grants as Grants) : {}, declines: obj(parsed?.declines) ? (parsed.declines as Declines) : {} }
  } catch (err) {
    logger.warn(`[shipguard] consent file is not valid JSON and is ignored: ${err instanceof Error ? err.message : String(err)}`)
    return { grants: {}, declines: {} }
  }
}

const readGrants = (dir: string): Grants => readStore(dir).grants

function writeStore(dir: string, grants: Grants, declines: Declines, narrowing = false): boolean {
  if (Object.keys(grants).length === 0 && Object.keys(declines).length === 0) return removeConfigFile(join(dir, CONSENT_FILE))
  const body = { version: 1, grants, ...(Object.keys(declines).length > 0 ? { declines } : {}) }
  return writeConfigText(dir, CONSENT_FILE, JSON.stringify(body, null, 2) + '\n', narrowing)
}

/** True when the person answered "no" to this question before (so a scan does not ask again). */
export function hasDeclined(scope: ConsentScope, deps: Pick<ConsentDeps, 'dir'> = {}): boolean {
  return typeof readStore(deps.dir ?? getConfigDir()).declines[scope] === 'string'
}

/** True only for a consent that `recordConsent` wrote on this machine (valid proof). Reads nothing outside the config dir. */
export function hasConsent(scope: ConsentScope, deps: Pick<ConsentDeps, 'dir'> = {}): boolean {
  const dir = deps.dir ?? getConfigDir()
  const grant = readGrants(dir)[scope]
  if (!grant || typeof grant.at !== 'string' || typeof grant.proof !== 'string') return false
  const key = readKey(dir)
  return key !== null && proofFor(key, scope, grant.at) === grant.proof
}

export type RecordConsentResult = { ok: true } | { ok: false; reason: 'NOT_A_TERMINAL' | 'DECLINED' | 'TIMED_OUT' | 'WRITE_FAILED' }

/** A question left unanswered this long is a "no" (a stuck run must not wait for ever on a question nobody sees). */
export const ASK_TIMEOUT_MS = 20_000

/**
 * Ask on the terminal. Returns the answer, or null when nothing was answered in time (nothing is stored then).
 * `timeoutMs` null = wait without a limit; then a closed input or Ctrl-C counts as "no" so the question cannot hang.
 */
export async function askOnTerminal(
  question: string,
  timeoutMs: number | null = ASK_TIMEOUT_MS,
  io: { input: NodeJS.ReadableStream; output: NodeJS.WritableStream } = { input: process.stdin, output: process.stderr },
): Promise<boolean | null> {
  const rl = createInterface({ input: io.input, output: io.output })
  const ctl = new AbortController()
  const timer = timeoutMs === null ? null : setTimeout(() => ctl.abort(), timeoutMs)
  try {
    if (timeoutMs === null) {
      const closed = new Promise<boolean>((resolve) => rl.once('close', () => resolve(false)))
      rl.once('SIGINT', () => rl.close())
      const asked = rl.question(question).then(
        (answer) => /^y(es)?$/i.test(answer.trim()),
        (err: unknown) => {
          // The question was cut short (input closed): that is a "no".
          logger.debug(`consent question ended without an answer: ${err instanceof Error ? err.message : String(err)}`)
          return false
        },
      )
      return await Promise.race([asked, closed])
    }
    // A closed input (Ctrl-D, end of file) leaves a timed question pending for the whole limit: count it as "no" at once.
    const closed = new Promise<boolean>((resolve) => rl.once('close', () => resolve(false)))
    const asked = rl.question(question, { signal: ctl.signal }).then((answer) => /^y(es)?$/i.test(answer.trim()))
    asked.catch(() => undefined)
    return await Promise.race([asked, closed])
  } catch (err) {
    if (ctl.signal.aborted) {
      io.output.write(`\nNo answer in ${Math.round((timeoutMs ?? 0) / 1000)} seconds: counted as no.\n`)
      return null
    }
    throw err
  } finally {
    if (timer !== null) clearTimeout(timer)
    rl.close()
  }
}

const defaultIsTerminal = (): boolean => Boolean(process.stdin.isTTY) && Boolean(process.stdout.isTTY) && !detectCi()

/** Ask once, from a terminal, and store the answer. Without a terminal nothing is asked and nothing is stored. */
export async function recordConsent(scope: ConsentScope, deps: ConsentDeps = {}): Promise<RecordConsentResult> {
  const isTerminal = deps.isTerminal ?? defaultIsTerminal
  if (!isTerminal()) return { ok: false, reason: 'NOT_A_TERMINAL' }
  const waitMs = NO_TIMEOUT_SCOPES.has(scope) ? null : (deps.timeoutMs ?? ASK_TIMEOUT_MS)
  const answered = await (deps.ask ?? ((q) => askOnTerminal(q, waitMs, deps.io)))(CONSENT_QUESTIONS[scope])
  if (answered === null) return { ok: false, reason: 'TIMED_OUT' }
  const dir = deps.dir ?? getConfigDir()
  const at = new Date((deps.now ?? Date.now)()).toISOString()
  if (!answered) {
    // Remember the "no" only when the caller asked for it (a scan asks once); the write may fail, and then the question simply comes back.
    if (deps.rememberDecline) {
      const store = readStore(dir)
      writeStore(dir, store.grants, { ...store.declines, [scope]: at })
    }
    return { ok: false, reason: 'DECLINED' }
  }
  let key = readKey(dir)
  if (key === null) {
    key = randomBytes(32).toString('hex')
    if (!writeConfigText(dir, KEY_FILE, key + '\n')) return { ok: false, reason: 'WRITE_FAILED' }
  }
  const store = readStore(dir)
  const declines = { ...store.declines }
  delete declines[scope]
  const grants = { ...store.grants, [scope]: { at, proof: proofFor(key, scope, at) } }
  return writeStore(dir, grants, declines) ? { ok: true } : { ok: false, reason: 'WRITE_FAILED' }
}

/** Remove one consent (the file is rewritten without it). With `declined`, also record a "no" so a scan does not ask again. */
export function revokeConsent(scope: ConsentScope, deps: Pick<ConsentDeps, 'dir' | 'now'> & { declined?: boolean } = {}): boolean {
  const dir = deps.dir ?? getConfigDir()
  const store = readStore(dir)
  delete store.grants[scope]
  // Safe mode writes nothing new: the grant is removed, but a new "no" is not recorded.
  const declines = deps.declined && !isSafeMode() ? { ...store.declines, [scope]: new Date((deps.now ?? Date.now)()).toISOString() } : store.declines
  return writeStore(dir, store.grants, declines, true)
}
