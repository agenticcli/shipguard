import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import type { Finding } from '@agenticcli/shared'
import { cleanPath } from './safe-text.js'
import { ensureShipguardDirIgnored, pathEscapeReason, refuseWrite, saveProblem, writeFileAtomic } from '../utils/paths.js'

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
  /** Active warnings (findings that do not block) of that run. Absent in a file written before warnings were tracked. */
  warnings?: Fingerprint[]
}

/** The comparison of one kind of finding (blocking, or warnings) with the earlier run. */
export interface KindVerified {
  /** Earlier findings that are gone from the code. */
  fixed: FixedEntry[]
  /** Earlier findings now suppressed or no longer in scope: needs a person, not counted as fixed. */
  ignored: FixedEntry[]
  /** Findings in this run that were not in the earlier run. */
  new: Array<{ rule: string; file: string }>
  /** Earlier findings still present. */
  open: number
  /** Hashes of the new findings, for the SARIF output. Left out of the JSON. */
  newHashes: string[]
}

export interface Verified extends KindVerified {
  /** false = nothing to compare against (first run, other rule scope, or a partial scan). */
  compared: boolean
  /** Why not compared; null when compared. */
  note: string | null
  /** The same comparison for warnings; compared: false when the earlier file did not track warnings. */
  warnings: KindVerified & { compared: boolean }
}

const emptyKind = (): KindVerified => ({ fixed: [], ignored: [], new: [], open: 0, newHashes: [] })

export const notCompared = (note: string): Verified => ({ ...emptyKind(), compared: false, note, warnings: { ...emptyKind(), compared: false } })

type Tracked = Fingerprint & { active: boolean; blocking: boolean; source: Finding }

const hashOf = (rule: string, file: string, ordinal: number): string =>
  createHash('sha256').update(`${rule}\0${file}\0${ordinal}`).digest('hex').slice(0, 16)

/**
 * Fingerprints of every finding (suppressed ones too). Ordinals count ALL findings of the rule in the file,
 * so a suppression (which also clears `blocking`) keeps its slot, and a blocking finding and a warning of one
 * rule and file never share a hash.
 */
function fingerprint(findings: readonly Finding[]): Map<string, Tracked> {
  const groups = new Map<string, Finding[]>()
  for (const f of findings) {
    const k = `${f.id}\0${f.file}`
    const g = groups.get(k)
    if (g) g.push(f)
    else groups.set(k, [f])
  }
  const all = new Map<string, Tracked>()
  for (const g of groups.values()) {
    g.sort((a, b) => (a.line ?? 0) - (b.line ?? 0) || (a.column ?? 0) - (b.column ?? 0))
    g.forEach((f, i) => {
      const hash = hashOf(f.id, f.file, i)
      all.set(hash, { rule: f.id, file: cleanPath(f.file), hash, active: !f.suppressed, blocking: Boolean(f.blocking), source: f })
    })
  }
  return all
}

const strip = ({ rule, file, hash }: Fingerprint): Fingerprint => ({ rule, file, hash })

export function stateFrom(runId: string, scope: string, findings: readonly Finding[]): TrackingState {
  const active = [...fingerprint(findings).values()].filter((f) => f.active)
  return {
    version: 1,
    runId,
    scope,
    findings: active.filter((f) => f.blocking).map(strip),
    warnings: active.filter((f) => !f.blocking).map(strip),
  }
}

/** Earlier findings of one kind against this run's findings of that kind. */
function diffKind(prev: readonly Fingerprint[], all: Map<string, Tracked>, blocking: boolean, outOfScope: (file: string) => boolean): KindVerified {
  const prevHashes = new Set(prev.map((f) => f.hash))
  const out = emptyKind()
  for (const p of prev) {
    const now = all.get(p.hash)
    if (now?.active && now.blocking === blocking) out.open++
    else if (now?.active === false) out.ignored.push({ rule: p.rule, file: p.file, how: 'suppressed' })
    else if (outOfScope(p.file)) out.ignored.push({ rule: p.rule, file: p.file, how: 'out of scope' })
    else out.fixed.push({ rule: p.rule, file: p.file, how: 'gone' })
  }
  for (const f of all.values()) {
    if (f.active && f.blocking === blocking && !prevHashes.has(f.hash)) {
      out.new.push({ rule: f.rule, file: f.file })
      out.newHashes.push(f.hash)
    }
  }
  return out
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
  if (!prev) return notCompared('first run, nothing to compare')
  if (prev.scope !== scope) return notCompared('the rules differ from the last run, not compared')
  const all = fingerprint(findings)
  const blocking = diffKind(prev.findings, all, true, outOfScope)
  const warnings = prev.warnings ? { ...diffKind(prev.warnings, all, false, outOfScope), compared: true } : { ...emptyKind(), compared: false }
  return { ...blocking, compared: true, note: null, warnings }
}

/** The one printed line. N of N = earlier findings a person was not left with (fixed + still open). */
export function verifiedLine(v: Verified): string {
  const of = v.fixed.length + v.open
  const base = `Verified by rescan: ${v.fixed.length} of ${of} fixed, ${v.new.length} new, ${v.ignored.length} ignored`
  return v.compared ? base : `${base} (${v.note})`
}

/** The warnings line, only when there are warnings to talk about (earlier or now). Same counting as the blocking line. */
export function warningsLine(v: Verified): string | null {
  const w = v.warnings
  if (!v.compared || !w.compared || w.fixed.length + w.ignored.length + w.new.length + w.open === 0) return null
  return `Warnings: ${w.fixed.length} of ${w.fixed.length + w.open} fixed, ${w.new.length} new, ${w.ignored.length} ignored`
}

export type BaselineState = 'new' | 'unchanged'

/**
 * For the SARIF output: the state of each active finding of this run (new, or unchanged since the earlier run), and the
 * earlier findings that are gone (SARIF "absent"). Nothing is said when there was nothing to compare against, and warnings
 * get no state when the earlier run did not track them. Suppressed and out-of-scope findings are not "absent": they are not fixed.
 */
export function baselineOf(findings: readonly Finding[], v: Verified): { states: Map<Finding, BaselineState>; absent: FixedEntry[] } {
  const states = new Map<Finding, BaselineState>()
  if (!v.compared) return { states, absent: [] }
  for (const t of fingerprint(findings).values()) {
    if (!t.active) continue
    const kind = t.blocking ? v : v.warnings
    if (!t.blocking && !v.warnings.compared) continue
    states.set(t.source, kind.newHashes.includes(t.hash) ? 'new' : 'unchanged')
  }
  return { states, absent: [...v.fixed, ...(v.warnings.compared ? v.warnings.fixed : [])] }
}

const kindJson = (k: KindVerified) => ({ fixed: k.fixed, ignored: k.ignored, new: k.new, open: k.open })

/** The JSON form: the same comparison without the SARIF-only hashes. */
export function verifiedJson(v: Verified): Record<string, unknown> {
  return {
    compared: v.compared,
    note: v.note,
    ...kindJson(v),
    warnings: { compared: v.warnings.compared, ...kindJson(v.warnings) },
    line: verifiedLine(v),
    warningsLine: warningsLine(v),
  }
}

/** Extra line when every earlier blocking finding is fixed and nothing blocks now. */
export function allFixedLine(v: Verified, activeBlocking: number): string | null {
  return v.compared && v.fixed.length > 0 && v.open === 0 && activeBlocking === 0 ? `Fixed: all ${v.fixed.length} earlier blocking findings are gone.` : null
}

const TRACK_FILE = '.shipguard/tracked.json'

/** A state file is a few KB; anything bigger than this is not one. */
const MAX_STATE_BYTES = 1_000_000
const RULE_ID = /^[A-Za-z0-9._:-]{1,128}$/
const HASH = /^[0-9a-f]{16}$/

/** One entry of a state file, checked and cleaned (hidden characters as visible escapes), or null when it is not a valid entry. */
function entryOf(e: unknown): Fingerprint | null {
  if (typeof e !== 'object' || e === null) return null
  const { rule, file, hash } = e as Record<string, unknown>
  if (typeof rule !== 'string' || !RULE_ID.test(rule)) return null
  if (typeof file !== 'string' || file.length === 0 || file.length > 4096) return null
  if (typeof hash !== 'string' || !HASH.test(hash)) return null
  return { rule, file: cleanPath(file), hash }
}

function entriesOf(list: unknown): Fingerprint[] | null {
  if (!Array.isArray(list)) return null
  const out: Fingerprint[] = []
  for (const e of list) {
    const entry = entryOf(e)
    if (!entry) return null
    out.push(entry)
  }
  return out
}

/**
 * Read a tracking-state file. `what` names it in the warning. The file comes from the scanned repo, so nothing in it is trusted:
 * a symbolic link or a file that is not a plain small file is not read, every entry is checked, and the warning never quotes the file.
 * On any problem: one plain warning, and null (nothing is compared).
 */
function readState(p: string, what: string, outcome: string, warn: (m: string) => void): TrackingState | null {
  try {
    const st = lstatSync(p)
    if (!st.isFile() || st.size > MAX_STATE_BYTES) throw new Error('not a plain state file')
    const j = JSON.parse(readFileSync(p, 'utf-8')) as Record<string, unknown> | null
    if (j?.version !== 1 || typeof j.runId !== 'string' || typeof j.scope !== 'string') throw new Error('unexpected shape')
    const findings = entriesOf(j.findings)
    const warnings = j.warnings === undefined ? undefined : entriesOf(j.warnings)
    if (!findings || warnings === null) throw new Error('unexpected shape')
    return { version: 1, runId: j.runId, scope: j.scope, findings, ...(warnings ? { warnings } : {}) }
  } catch {
    warn(`Could not read ${what}; ${outcome}`)
    return null
  }
}

export function readTracking(cwd: string, warn: (m: string) => void): TrackingState | null {
  // The file, or a folder on the way to it, may be a symbolic link planted by the repo: not followed.
  if (pathEscapeReason(cwd, TRACK_FILE) !== null) {
    warn(`Could not read ${TRACK_FILE}; the fixed count starts again.`)
    return null
  }
  const p = join(cwd, TRACK_FILE)
  if (!existsSync(p)) return null
  return readState(p, TRACK_FILE, 'the fixed count starts again.', warn)
}

/** The committed baseline named by --baseline: the same format as the local state file. Null (with a warning) when it cannot be read. */
export function readBaseline(file: string, warn: (m: string) => void): TrackingState | null {
  return readState(file, `the baseline ${cleanPath(file)}`, 'nothing is compared.', warn)
}

function writeState(p: string, state: TrackingState, mode: number): void {
  mkdirSync(dirname(p), { recursive: true })
  writeFileAtomic(p, JSON.stringify(state), mode)
}

export function writeTracking(cwd: string, state: TrackingState, warn: (m: string) => void): void {
  const p = join(cwd, TRACK_FILE)
  if (refuseWrite(cwd, TRACK_FILE, 'the fixed count')) return
  ensureShipguardDirIgnored(cwd)
  try {
    writeState(p, state, 0o600)
  } catch (err) {
    if (!saveProblem(err)) warn(`Could not write ${TRACK_FILE} (${err instanceof Error ? err.message : err}); the fixed count is off for this run.`)
  }
}

/** --write-baseline: the same state, for the user to commit. Inside the project only, never through a symbolic link. */
export function writeBaseline(cwd: string, file: string, state: TrackingState, warn: (m: string) => void): void {
  if (refuseWrite(cwd, file, 'the baseline')) return
  try {
    writeState(resolve(cwd, file), state, 0o644)
  } catch (err) {
    if (!saveProblem(err)) warn(`Could not write the baseline ${file} (${err instanceof Error ? err.message : err}).`)
  }
}
