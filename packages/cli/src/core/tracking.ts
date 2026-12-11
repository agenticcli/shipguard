import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Finding } from '@agenticcli/shared'
import { cleanPath } from './safe-text.js'
import { ensureShipguardDirIgnored, refuseWrite, saveProblem } from '../utils/paths.js'

/**
 * Finding tracking across runs ("Verified by rescan").
 *
 * What is stored: a fingerprint per active finding, nothing else: rule id, repo-relative file and a hash.
 * The hash is SHA-256 over rule id, file and the finding's position among the same rule's findings in that
 * file (ordered by line, then column). It is NOT derived from the matched text, the evidence, the
 * explanation or the fix text, so the file never holds a secret value (not even a guessable digest of one)
 * and never holds any rule content. Lines may shift without changing identity.
 *
 * File names are stored through cleanPath (hidden characters as visible escapes, like every output). A name that
 * cleanPath changes can no longer be looked up on disk, so such a finding that disappears counts as out of scope, never as fixed.
 *
 * Limit of this identity: when a file has several findings of one rule and one is fixed, the count is right
 * but the entry reported as gone is the last one in order, not necessarily the one that was edited.
 */
export interface Fingerprint {
  rule: string
  file: string
  hash: string
}

export type FixedHow = 'gone' | 'suppressed' | 'out of scope'

export interface FixedEntry {
  rule: string
  file: string
  how: FixedHow
}

export interface TrackingState {
  version: 1
  runId: string
  /** The rules the run used (corpus + categories). Runs with a different scope are never compared. */
  scope: string
  /** Active blocking findings of that run. */
  findings: Fingerprint[]
}

export interface Verified {
  /** false = nothing to compare against (first run, other rule scope, or a partial scan). */
  compared: boolean
  /** Why not compared; null when compared. */
  note: string | null
  /** Earlier findings that are gone from the code. */
  fixed: FixedEntry[]
  /** Earlier findings now suppressed or no longer in scope: needs a person, not counted as fixed. */
  ignored: FixedEntry[]
  /** Findings in this run that were not in the earlier run. */
  new: Array<{ rule: string; file: string }>
  /** Earlier findings still present. */
  open: number
}

const hashOf = (rule: string, file: string, ordinal: number): string =>
  createHash('sha256').update(`${rule}\0${file}\0${ordinal}`).digest('hex').slice(0, 16)

/**
 * Fingerprints of every finding (suppressed ones too). Ordinals count ALL findings of the rule in the file,
 * so a suppression (which also clears `blocking`) keeps its slot.
 */
function fingerprint(findings: readonly Finding[]): { all: Map<string, Fingerprint & { active: boolean; blocking: boolean }> } {
  const groups = new Map<string, Finding[]>()
  for (const f of findings) {
    const k = `${f.id}\0${f.file}`
    const g = groups.get(k)
    if (g) g.push(f)
    else groups.set(k, [f])
  }
  const all = new Map<string, Fingerprint & { active: boolean; blocking: boolean }>()
  for (const g of groups.values()) {
    g.sort((a, b) => (a.line ?? 0) - (b.line ?? 0) || (a.column ?? 0) - (b.column ?? 0))
    g.forEach((f, i) => {
      const hash = hashOf(f.id, f.file, i)
      all.set(hash, { rule: f.id, file: cleanPath(f.file), hash, active: !f.suppressed, blocking: Boolean(f.blocking) })
    })
  }
  return { all }
}

export function stateFrom(runId: string, scope: string, findings: readonly Finding[]): TrackingState {
  const { all } = fingerprint(findings)
  return {
    version: 1,
    runId,
    scope,
    findings: [...all.values()].filter((f) => f.active && f.blocking).map(({ rule, file, hash }) => ({ rule, file, hash })),
  }
}

/**
 * Pure: compare the earlier state with this run's findings.
 * `outOfScope(file)` says the file can no longer be read by this scan (deleted, ignored, not scanned).
 */
export function computeVerified(
  prev: TrackingState | null,
  scope: string,
  findings: readonly Finding[],
  outOfScope: (file: string) => boolean,
): Verified {
  const empty = (note: string): Verified => ({ compared: false, note, fixed: [], ignored: [], new: [], open: 0 })
  if (!prev) return empty('first run, nothing to compare')
  if (prev.scope !== scope) return empty('the rules differ from the last run, not compared')

  const { all } = fingerprint(findings)
  const prevHashes = new Set(prev.findings.map((f) => f.hash))
  const fixed: FixedEntry[] = []
  const ignored: FixedEntry[] = []
  let open = 0
  for (const p of prev.findings) {
    const now = all.get(p.hash)
    if (now?.active && now.blocking) open++
    else if (now?.active === false) ignored.push({ rule: p.rule, file: p.file, how: 'suppressed' })
    else if (outOfScope(p.file)) ignored.push({ rule: p.rule, file: p.file, how: 'out of scope' })
    else fixed.push({ rule: p.rule, file: p.file, how: 'gone' })
  }
  const added = [...all.values()].filter((f) => f.active && f.blocking && !prevHashes.has(f.hash)).map((f) => ({ rule: f.rule, file: f.file }))
  return { compared: true, note: null, fixed, ignored, new: added, open }
}

/** The one printed line. N of N = earlier findings a person was not left with (fixed + still open). */
export function verifiedLine(v: Verified): string {
  const of = v.fixed.length + v.open
  const base = `Verified by rescan: ${v.fixed.length} of ${of} fixed, ${v.new.length} new, ${v.ignored.length} ignored`
  return v.compared ? base : `${base} (${v.note})`
}

/** Extra line when every earlier blocking finding is fixed and nothing blocks now. */
export function allFixedLine(v: Verified, activeBlocking: number): string | null {
  return v.compared && v.fixed.length > 0 && v.open === 0 && activeBlocking === 0 ? `Fixed: all ${v.fixed.length} earlier blocking findings are gone.` : null
}

const TRACK_FILE = '.shipguard/tracked.json'

export function readTracking(cwd: string, warn: (m: string) => void): TrackingState | null {
  const p = join(cwd, TRACK_FILE)
  if (!existsSync(p)) return null
  try {
    const j = JSON.parse(readFileSync(p, 'utf-8')) as TrackingState
    if (j?.version !== 1 || typeof j.runId !== 'string' || typeof j.scope !== 'string' || !Array.isArray(j.findings)) throw new Error('unexpected shape')
    return j
  } catch (err) {
    warn(`Could not read ${TRACK_FILE} (${err instanceof Error ? err.message : err}); the fixed count starts again.`)
    return null
  }
}

export function writeTracking(cwd: string, state: TrackingState, warn: (m: string) => void): void {
  const p = join(cwd, TRACK_FILE)
  if (refuseWrite(cwd, TRACK_FILE, 'the fixed count')) return
  ensureShipguardDirIgnored(cwd)
  try {
    mkdirSync(dirname(p), { recursive: true })
    const tmp = `${p}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(state), { encoding: 'utf-8', mode: 0o600 })
    renameSync(tmp, p)
  } catch (err) {
    if (!saveProblem(err)) warn(`Could not write ${TRACK_FILE} (${err instanceof Error ? err.message : err}); the fixed count is off for this run.`)
  }
}
