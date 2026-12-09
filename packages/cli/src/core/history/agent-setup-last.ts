/**
 * core/history/agent-setup-last.ts: the memory behind the change line. Keeps the agent-setup fact set of the last local scan
 * in one small JSON file, `.shipguard/agent-setup-last.json`, of the REAL repo.
 *
 *  - A hook run scans a fresh temporary extraction, so its child reads and writes in the repo folder the gate handed it
 *    (core/history/scan-id.ts gateReuseFor), keyed by the commit. A plain scan uses the folder it scans, keyed by its
 *    content identity (git head + changed paths, or a folder listing).
 *  - A file, not the SQLite history store: it needs no Node 22.5 (`node:sqlite`), so a Node 20 hook behaves the same, and
 *    it adds no schema version that an older ShipGuard in the same repo would refuse to open.
 *  - Two states are kept: the current one (its key and facts) and the one before it. A rerun on the SAME key compares with
 *    the state before it, so "push 2 again" prints the same line; a NEW key compares with the current one and moves it down.
 *  - A fresh checkout (CI) has no file: the scan prints the facts and no change line (`basis: 'none'`).
 *  - Never trusted: a path that leaves the project, a file over 256 KB, a wrong shape or a wrong version is ignored; the
 *    scan always gets its answer and this never throws.
 */
import { mkdirSync, lstatSync, readFileSync, renameSync, writeFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { logger } from '../../utils/logger.js'
import { ensureShipguardDirIgnored, refuseWrite } from '../../utils/paths.js'
import { resolveContentIdentity, resolveListingIdentity } from './identity.js'
import type { GateReuse } from './scan-id.js'
import { changeLine, type FactSet } from '../../modules/agent-inventory/changes.js'
import type { ChangeBasis } from '../../modules/agent-inventory/setup.js'

export const SETUP_FILE = '.shipguard/agent-setup-last.json'
const MAX_BYTES = 256 * 1024
const MAX_FACTS = 500
const MAX_TEXT = 400

interface State {
  key: string | null
  set: FactSet
}
interface Saved {
  version: 1
  current: State
  previous: FactSet | null
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const count = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < 1_000_000

function readSet(v: unknown): FactSet | null {
  if (!isObj(v) || !isObj(v.counts) || !Array.isArray(v.facts) || v.facts.length > MAX_FACTS) return null
  const c = v.counts
  if (!count(c.settings) || !count(c.skills) || !count(c.plugins) || !count(c.mcpFiles)) return null
  const facts: FactSet['facts'] = []
  for (const f of v.facts) {
    if (!isObj(f) || typeof f.key !== 'string' || typeof f.text !== 'string' || f.key.length > MAX_TEXT || f.text.length > MAX_TEXT) return null
    facts.push({ key: f.key, text: f.text })
  }
  // A memory written before instruction files were counted has no `instructions`: read as 0 (the first compare then shows them as moved, once).
  const instructions = c.instructions === undefined ? 0 : c.instructions
  if (!count(instructions)) return null
  return { counts: { settings: c.settings, skills: c.skills, plugins: c.plugins, mcpFiles: c.mcpFiles, instructions }, facts }
}

function load(root: string): Saved | null {
  try {
    if (refuseWrite(root, SETUP_FILE, 'the agent setup memory')) return null
    const file = join(root, SETUP_FILE)
    const st = lstatSync(file, { throwIfNoEntry: false })
    if (!st) return null
    if (!st.isFile() || st.size > MAX_BYTES) {
      logger.debug(`agent-inventory: ${SETUP_FILE} is not a small regular file; ignored`)
      return null
    }
    const raw: unknown = JSON.parse(readFileSync(file, 'utf-8'))
    if (!isObj(raw) || raw.version !== 1 || !isObj(raw.current)) return null
    const key = raw.current.key
    const set = readSet(raw.current.set)
    const previous = raw.previous === null ? null : readSet(raw.previous)
    if ((key !== null && typeof key !== 'string') || set === null || (raw.previous !== null && previous === null)) return null
    return { version: 1, current: { key, set }, previous }
  } catch (err) {
    logger.debug(`agent-inventory: ${SETUP_FILE} ignored: ${err instanceof Error ? err.message : String(err)}`)
    return null
  }
}

function save(root: string, saved: Saved): void {
  const tmp = join(root, `${SETUP_FILE}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`)
  try {
    if (refuseWrite(root, SETUP_FILE, 'the agent setup memory')) return
    ensureShipguardDirIgnored(root)
    mkdirSync(dirname(join(root, SETUP_FILE)), { recursive: true })
    writeFileSync(tmp, JSON.stringify(saved) + '\n', { encoding: 'utf-8', flag: 'wx', mode: 0o600 })
    renameSync(tmp, join(root, SETUP_FILE))
  } catch (err) {
    // Loud enough to find, never fatal: the scan's own answer does not depend on the save.
    logger.warn(`ShipGuard could not save the agent setup for the next scan's change line: ${err instanceof Error ? err.message : String(err)}`)
    try {
      rmSync(tmp, { force: true })
    } catch (rmErr) {
      logger.debug(`agent-inventory: temporary file not removed: ${rmErr instanceof Error ? rmErr.message : String(rmErr)}`)
    }
  }
}

const capped = (set: FactSet): FactSet => (set.facts.length > MAX_FACTS ? { ...set, facts: set.facts.slice(0, MAX_FACTS) } : set)

/**
 * Compare `now` with the last local scan of this repo and remember it. `key` names the state being scanned (null = it
 * cannot be named: every scan is then a new state). Returns the change line, or null with the basis that explains it.
 */
export function compareAndRecord(root: string, key: string | null, now: FactSet): { change: string | null; basis: ChangeBasis } {
  const set = capped(now)
  const saved = load(root)
  if (saved === null) {
    save(root, { version: 1, current: { key, set }, previous: null })
    return { change: null, basis: 'none' }
  }
  const sameState = key !== null && saved.current.key === key
  const baseline = sameState ? saved.previous : saved.current.set
  save(root, { version: 1, current: { key, set }, previous: sameState ? saved.previous : saved.current.set })
  if (baseline === null) return { change: null, basis: 'none' }
  return { change: changeLine(baseline, set), basis: 'last-scan' }
}

/**
 * Where the memory lives and what names the state being scanned. A gate child (`gate` = its hand-over): the real repo and
 * the commit. Any other scan: the scanned folder and its content identity (null when it cannot be worked out).
 */
export function setupTarget(cwd: string, gate: GateReuse | undefined): { root: string; key: string | null } {
  if (gate) return { root: gate.dir, key: `gate-commit:${gate.commit}` }
  const id = resolveContentIdentity(cwd, ['.shipguard/']) ?? resolveListingIdentity(cwd, ['.shipguard/'])
  return { root: cwd, key: id ? `content:${id}` : null }
}
