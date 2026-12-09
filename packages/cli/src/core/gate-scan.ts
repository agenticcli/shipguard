/**
 * gate-scan.ts — the parts of the gate that touch git, the file system and the scan process.
 *
 *  - read the target repository and the commits (git, untranslated output);
 *  - extract ONE commit into a private temp folder (never the working tree);
 *  - run `shipguard scan --all --json --strict --report` on that folder as a child process, killed
 *    at the budget it was given (the gate's deadline lives in the caller);
 *  - read the scan JSON into the small shape the gate prints from. Both the 0.12 shape (schema 6)
 *    and the 0.13 shape (schema 7) are read: old keys keep their meaning, new keys sit beside them.
 *
 * Why an extraction and not `git archive`: `git archive` honours `export-ignore` in .gitattributes,
 * so a committed file could hide itself from the scan. `ls-tree` plus `cat-file --batch` writes the stored
 * bytes of every tracked file, whatever the attributes or filters say, and never touches the real index,
 * the working tree or any ref.
 */
import { spawn } from 'node:child_process'
import { gitBuf, gitText } from './git.js'
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { pathEscapeReason, refuseWrite } from '../utils/paths.js'
import { logger } from '../utils/logger.js'
import { occurrenceKey } from './gate-state.js'
import { writeGateHandover } from './history/scan-id.js'
import { firstSentence, type GateFinding, type NotScanned, type ScanSummary } from './gate-text.js'
import { fixGuidance } from './fix-guidance.js'
import { safeServerText } from './safe-text.js'
import { secretScreenLabel } from './redact.js'
import type { Finding } from '@agenticcli/shared'

/** Variables git itself exports to a hook: they would point every command below at the hook's own repository. */
const GIT_LOCATION_VARS = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_PREFIX', 'GIT_OBJECT_DIRECTORY']

function inheritedEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env }
  for (const name of GIT_LOCATION_VARS) delete env[name]
  return env
}

const GIT_ENV: NodeJS.ProcessEnv = {
  ...inheritedEnv(),
  LC_ALL: 'C',
  LANGUAGE: 'C',
  GIT_TERMINAL_PROMPT: '0',
  // A hook never fetches: a missing blob in a partial clone is an error, not a download.
  GIT_NO_LAZY_FETCH: '1',
  GIT_LFS_SKIP_SMUDGE: '1',
}

/** Run git and return stdout exactly as printed, or null when git fails (the caller decides what that means). */
function gitRaw(dir: string, args: string[]): string | null {
  try {
    return gitText(dir, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: GIT_ENV,
      maxBuffer: 64 * 1024 * 1024,
    })
  } catch {
    return null
  }
}

/** Run git and return trimmed stdout, or null when git fails (the caller decides what that means). */
export function git(dir: string, args: string[]): string | null {
  return gitRaw(dir, args)?.trim() ?? null
}

/** The repository top level containing `dir`, or null when `dir` is not inside a git work tree. */
export function repoTopLevel(dir: string): string | null {
  if (!existsSync(dir)) return null
  const top = git(dir, ['rev-parse', '--show-toplevel'])
  return top ? resolve(top) : null
}

/** The commit a name resolves to, or null. Names that start with `-` are never passed to git. */
export function resolveCommit(dir: string, name: string): string | null {
  if (!name || name.startsWith('-')) return null
  const sha = git(dir, ['rev-parse', '--verify', '--quiet', `${name}^{commit}`])
  return sha && /^[0-9a-f]{40,64}$/.test(sha) ? sha : null
}

/** Upper bound for the refs one `--all` / `--mirror` / `--tags` push may name before the gate refuses to guess. */
export const MAX_PUSHED_REFS = 200

/** The commits of every ref under `prefixes` (deduplicated, labelled by the short ref name); null when there are too many or git fails. */
export function listRefCommits(dir: string, prefixes: string[]): Array<{ sha: string; label: string }> | null {
  const names = gitRaw(dir, ['for-each-ref', '--format=%(refname)', ...prefixes])
  if (names === null) return null
  const refs = names.split('\n').filter(Boolean)
  if (refs.length > MAX_PUSHED_REFS) return null
  const seen = new Set<string>()
  const out: Array<{ sha: string; label: string }> = []
  for (const ref of refs) {
    const sha = resolveCommit(dir, ref)
    if (!sha) return null
    if (seen.has(sha)) continue
    seen.add(sha)
    out.push({ sha, label: ref.replace(/^refs\/(heads|tags)\//, '') })
  }
  return out
}

/** `HEAD of main`, or `HEAD (detached)`. */
export function headLabel(dir: string): string {
  const branch = git(dir, ['symbolic-ref', '--short', '-q', 'HEAD'])
  return branch ? `HEAD of ${branch}` : 'HEAD (detached)'
}

export interface WorkingTreeOptions {
  /** Also list untracked files: never pushed or scanned, so a pass must not call the tree "clean". */
  untracked?: boolean
  /** `index`: only what is NOT staged (a merge in progress has its result staged). Default `head`. */
  against?: 'head' | 'index'
}

/** Files that differ from HEAD (plus untracked ones when asked), never `.shipguard/`. null = git could not say: unknown, never "clean". */
export function uncommittedFiles(dir: string, opts: WorkingTreeOptions = {}): string[] | null {
  const out = gitRaw(dir, ['status', '--ignore-submodules=all', '--porcelain=v1', '-z', `--untracked-files=${opts.untracked ? 'normal' : 'no'}`])
  if (out === null) return null
  if (!out) return []
  const entries = out.split('\0')
  const files: string[] = []
  for (let i = 0; i < entries.length; i++) {
    const r = entries[i]
    if (r.length <= 3) continue
    const x = r[0]
    const y = r[1]
    // a rename or copy is followed by an entry with the old path
    if (x === 'R' || x === 'C' || y === 'R' || y === 'C') i++
    if (opts.against === 'index' && y === ' ') continue
    const path = r.slice(3)
    if (path === '.shipguard' || path.startsWith('.shipguard/')) continue
    files.push(path)
  }
  return files
}

/** The tree the index holds (`git write-tree`). In a pre-merge-commit hook that is the merge result: git writes MERGE_HEAD only AFTER the hook. `indexFile` = the hook's GIT_INDEX_FILE, absolute. */
export function stagedTree(dir: string, indexFile?: string): string | null {
  try {
    const env = { ...GIT_ENV, ...(indexFile ? { GIT_INDEX_FILE: resolve(dir, indexFile) } : {}) }
    const out = gitText(dir, ['write-tree'], { env, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
    return /^[0-9a-f]{40,64}$/.test(out) ? out : null
  } catch (err) {
    logger.debug(`gate: git write-tree failed: ${err instanceof Error ? err.message.split('\n')[0] : String(err)}`)
    return null
  }
}

/** Most bytes one `cat-file --batch` call is asked for; a bigger single file gets a call of its own. */
const BATCH_BYTES = 32 * 1024 * 1024

interface TreeEntry {
  mode: string
  sha: string
  size: number
  path: Buffer
}

/** `ls-tree -r -z --long`: "<mode> <type> <sha> <size>\t<path>\0" per file; trees are not listed. */
function listTree(topLevel: string, sha: string): TreeEntry[] {
  const out = gitBuf(topLevel, ['ls-tree', '-r', '-z', '--long', sha], { stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 512 * 1024 * 1024 })
  const entries: TreeEntry[] = []
  let start = 0
  while (start < out.length) {
    let end = out.indexOf(0, start)
    if (end === -1) end = out.length
    const rec = out.subarray(start, end)
    start = end + 1
    const tab = rec.indexOf(9)
    if (tab === -1) throw new Error('unreadable tree listing')
    const m = /^(\d{6}) (blob|commit) ([0-9a-f]{40,64}) +(\d+|-)$/.exec(rec.subarray(0, tab).toString('latin1'))
    if (m === null) throw new Error('unreadable tree listing')
    entries.push({ mode: m[1] as string, sha: m[3] as string, size: m[4] === '-' ? 0 : Number(m[4]), path: Buffer.from(rec.subarray(tab + 1)) })
  }
  return entries
}

/** A tree entry path must stay inside the extraction: no empty, `.`, `..` or `.git` part (and no `\` or `:` parts where those split paths). */
function safeParts(path: Buffer): Buffer[] {
  const parts: Buffer[] = []
  let start = 0
  for (;;) {
    const at = path.indexOf(0x2f, start)
    const part = path.subarray(start, at === -1 ? path.length : at)
    const text = part.toString('latin1')
    if (text === '' || text === '.' || text === '..' || text.toLowerCase() === '.git') throw new Error(`unsafe path in the commit: ${JSON.stringify(path.toString('utf-8'))}`)
    if (process.platform === 'win32' && /[\\:]/.test(text)) throw new Error(`unsafe path in the commit: ${JSON.stringify(path.toString('utf-8'))}`)
    parts.push(part)
    if (at === -1) return parts
    start = at + 1
  }
}

function blobContents(topLevel: string, batch: TreeEntry[]): Buffer[] {
  const total = batch.reduce((n, e) => n + e.size + 128, 0)
  const out = gitBuf(topLevel, ['cat-file', '--batch'], { input: batch.map((e) => `${e.sha}\n`).join(''), stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: total + 1024 * 1024 })
  const blobs: Buffer[] = []
  let at = 0
  for (const e of batch) {
    const nl = out.indexOf(10, at)
    const header = nl === -1 ? '' : out.subarray(at, nl).toString('latin1')
    const m = /^([0-9a-f]{40,64}) blob (\d+)$/.exec(header)
    if (m === null || m[1] !== e.sha) throw new Error(`object ${e.sha.slice(0, 7)} could not be read`)
    const size = Number(m[2])
    const body = Buffer.from(out.subarray(nl + 1, nl + 1 + size))
    if (body.length !== size) throw new Error(`object ${e.sha.slice(0, 7)} is cut short`)
    blobs.push(body)
    at = nl + 1 + size + 1
  }
  return blobs
}

/**
 * Extract the tracked tree of one commit into a new private folder; returns its path. Caller removes it.
 * The raw stored bytes are written (`ls-tree` + `cat-file --batch`), so no clean/smudge filter, eol rule or
 * attribute of the scanned repository runs, and nothing is hidden or changed on the way.
 */
export function extractCommit(topLevel: string, sha: string): string {
  const root = mkdtempSync(join(tmpdir(), 'shipguard-gate-'))
  const dest = join(root, 'tree')
  mkdirSync(dest)
  const at = (parts: Buffer[]): Buffer => Buffer.concat([Buffer.from(dest + sep), ...parts.flatMap((p, i) => (i === 0 ? [p] : [Buffer.from(sep), p]))])
  try {
    const entries = listTree(topLevel, sha)
    const links: Array<{ parts: Buffer[]; target: Buffer }> = []
    let batch: TreeEntry[] = []
    let batchBytes = 0
    const flush = (): void => {
      if (batch.length === 0) return
      const blobs = blobContents(topLevel, batch)
      batch.forEach((e, i) => {
        const parts = safeParts(e.path)
        const body = blobs[i] as Buffer
        if (e.mode === '120000') links.push({ parts, target: body })
        else writeFileSync(at(parts), body, { flag: 'wx', mode: e.mode.endsWith('755') ? 0o755 : 0o644 })
      })
      batch = []
      batchBytes = 0
    }
    // Folders first for every entry (a symbolic link is made last, so nothing is ever written through one).
    for (const e of entries) {
      const parts = safeParts(e.path)
      mkdirSync(at(parts.slice(0, e.mode === '160000' ? parts.length : -1)), { recursive: true })
    }
    for (const e of entries) {
      if (e.mode === '160000') continue
      if (batch.length > 0 && batchBytes + e.size > BATCH_BYTES) flush()
      batch.push(e)
      batchBytes += e.size
    }
    flush()
    const real = realpathSync(dest)
    for (const l of links) {
      const parent = at(l.parts.slice(0, -1))
      const st = lstatSync(parent)
      const here = realpathSync(parent)
      if (!st.isDirectory() || (here !== real && !here.startsWith(real + sep))) throw new Error('a symbolic link in the commit sits outside the extraction')
      symlinkSync(l.target, at(l.parts))
    }
  } catch (err) {
    rmSync(root, { recursive: true, force: true })
    throw new Error(`could not read commit ${sha.slice(0, 7)}: ${err instanceof Error ? err.message : String(err)}`)
  }
  // ShipGuard's own folder is never project content, and a committed `.shipguard/` (a symlinked
  // report file, say) must not steer where this run writes its report. Removing a symlink removes
  // the link, never its target.
  rmSync(join(dest, '.shipguard'), { recursive: true, force: true })
  return dest
}

/** Remove an extraction made by extractCommit (its parent folder holds the private index too). */
export function removeExtraction(dest: string): void {
  try {
    rmSync(resolve(dest, '..'), { recursive: true, force: true })
  } catch (err) {
    logger.warn(`Could not remove the temporary scan folder ${dest}: ${err instanceof Error ? err.message : String(err)}`)
  }
}

export interface ScanRun {
  exitCode: number | null
  stdout: string
  timedOut: boolean
  stderrTail: string
}

const MAX_STDOUT_BYTES = 32 * 1024 * 1024

/** Run the scan on `dir` as a child process of this same program, killed at `budgetMs`. */
export function runScanChild(opts: { cliEntry: string; dir: string; budgetMs: number; host: string; top?: string; sha?: string }): Promise<ScanRun> {
  // The extraction is a fresh temp folder every run, so the child gets the real repo folder + commit through a private
  // file next to it (history/scan-id.ts gateReuseFor), not through the environment: a rerun on the same commit reuses
  // the scan id. Without it the child still scans; it just mints a fresh id (logged).
  if (opts.top && opts.sha) {
    try {
      writeGateHandover(opts.dir, { dir: opts.top, commit: opts.sha })
    } catch (err) {
      logger.warn(`Could not hand the repo identity to the scan child (a rerun on this commit gets a new scan id): ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  return new Promise((resolveRun) => {
    const child = spawn(process.execPath, [opts.cliEntry, 'scan', '--all', '--json', '--strict', '--report'], {
      cwd: opts.dir,
      env: { ...inheritedEnv(), SHIPGUARD_GATE_KIND: opts.host },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const chunks: Buffer[] = []
    let size = 0
    let stderrTail = ''
    let timedOut = false
    child.stdout.on('data', (b: Buffer) => {
      size += b.length
      if (size <= MAX_STDOUT_BYTES) chunks.push(b)
      else child.kill('SIGKILL')
    })
    child.stderr.on('data', (b: Buffer) => {
      stderrTail = (stderrTail + b.toString('utf-8')).slice(-2000)
    })
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, Math.max(1, opts.budgetMs))
    child.on('error', (err) => {
      clearTimeout(timer)
      resolveRun({ exitCode: null, stdout: '', timedOut, stderrTail: `${stderrTail}\n${err.message}`.trim() })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolveRun({ exitCode: code, stdout: Buffer.concat(chunks).toString('utf-8'), timedOut, stderrTail })
    })
  })
}

/** Copy the reports the scan wrote in the extraction into the real repo, so the paths in the text are real. */
export function copyReports(extracted: string, topLevel: string, runId: string | null): string | null {
  const from = join(extracted, '.shipguard', 'reports')
  if (!existsSync(from) || pathEscapeReason(extracted, '.shipguard/reports') !== null) return null
  const to = join(topLevel, '.shipguard', 'reports')
  // The folder, the three file names and the runs/ folder it copies into: any symlink or escape means nothing is copied.
  const targets = ['.shipguard/reports', '.shipguard/reports/latest.md', '.shipguard/reports/latest.json', '.shipguard/reports/runs']
  if (targets.map((t) => refuseWrite(topLevel, t, 'the report')).some(Boolean)) return null
  try {
    mkdirSync(to, { recursive: true })
    for (const name of ['latest.md', 'latest.json']) {
      if (existsSync(join(from, name))) cpSync(join(from, name), join(to, name))
    }
    if (runId) {
      const runs = join(from, 'runs')
      if (existsSync(runs)) cpSync(runs, join(to, 'runs'), { recursive: true })
    }
    return existsSync(join(to, 'latest.md')) ? '.shipguard/reports/latest.md' : null
  } catch (err) {
    logger.warn(`Could not copy the scan report into ${to}: ${err instanceof Error ? err.message : String(err)}`)
    return null
  }
}

// ---------------------------------------------------------------------------
// Reading the scan JSON
// ---------------------------------------------------------------------------

type Json = Record<string, unknown>
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null)
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

const REASON_WORDS: Record<string, string> = {
  FILE_TOO_LARGE: 'too large',
  FILE_KEYS_ONLY: 'over the size cap: checked for keys only',
  UNSCANNED_UNKNOWN_BINARY: 'binary data, unknown format',
  INVALID_UTF8: 'not valid text (UTF-8)',
  FILE_UNREADABLE: 'could not be read',
  UNREADABLE_FILE: 'could not be read',
  SYMLINK_SKIPPED: 'symlink, not followed',
  SYMLINK_OUTSIDE_ROOT: 'symlink pointing outside the folder, not followed',
  OUTPUT_TRUNCATED: 'not reached: the file or size limit stopped the scan',
  NO_FILES_SCANNED: 'nothing was scanned',
}

function reasonFor(code: string, bytes: number | null, detail: string | null): string {
  const base = REASON_WORDS[code] ?? detail ?? code
  return bytes !== null && code === 'FILE_TOO_LARGE' ? `${base} (${Math.round(bytes / 1024)} KB)` : base
}

function fixText(f: Json): string | null {
  const fix = isObj(f.fixInfo) ? f.fixInfo : f.fix
  if (isObj(fix) && str(fix.summary)) return firstSentence(String(fix.summary))
  if (typeof fix === 'string' && fix.trim()) return firstSentence(fix)
  const rec = str(f.recommendation)
  return rec ? firstSentence(rec) : null
}

/** The whole fix text of a finding (no first-sentence cut), for a rulebook finding whose text is the rule's own. */
function wholeFixText(f: Json): string | null {
  const fix = isObj(f.fixInfo) ? f.fixInfo : f.fix
  const text = isObj(fix) ? str(fix.summary) : typeof fix === 'string' ? str(fix.trim()) : null
  return text ? text.trim().replace(/\s+/g, ' ') : null
}

/** The detected stack names of the scan (`nextjs@16` is `nextjs`), the same input the scan screen gives fixGuidance. */
function stackNames(j: Json): string[] {
  const stack = isObj(j.stack) ? j.stack : {}
  return (Array.isArray(stack.detected) ? stack.detected : []).filter((s): s is string => typeof s === 'string').map((s) => s.split('@')[0])
}

/** `36 chars, value hidden` for a secret finding, read from the JSON evidence object; the value itself is never in it. */
function secretLabelOf(raw: Json): string | null {
  if (str(raw.category) !== 'secrets') return null
  const ev = isObj(raw.evidenceInfo) ? raw.evidenceInfo : null
  return secretScreenLabel(ev && ev.kind === 'secret' && typeof ev.length === 'number' ? ev.length : null)
}

/** The why of a rulebook finding, or null when it only repeats the title (a release without guidance). */
function proWhy(raw: Json, title: string): string | null {
  const why = str(raw.why)
  return why !== null && why.trim() !== title.trim() ? why.trim().replace(/\s+/g, ' ') : null
}

function readFindings(j: Json): GateFinding[] {
  const list = Array.isArray(j.findings) ? j.findings : []
  const stacks = stackNames(j)
  const out: GateFinding[] = []
  for (const raw of list) {
    if (!isObj(raw)) continue
    const id = str(raw.id) ?? str(raw.ruleId) ?? 'unknown'
    const file = str(raw.file) ?? ''
    const title = str(raw.title) ?? id
    const pro = raw.origin === 'rulebook'
    const fix = pro ? wholeFixText(raw) ?? fixText(raw) : fixText(raw)
    // The same guidance the scan screen uses (core/fix-guidance.ts): current wording, not the rule's long title and old fix.
    const g = fixGuidance({ id, title, fix: fix ?? undefined, recommendation: fix ?? undefined } as unknown as Finding, stacks)
    out.push({
      id,
      title: g.what,
      severity: str(raw.severity) ?? 'info',
      file,
      line: num(raw.line),
      blocking: raw.blocking === true && raw.suppressed !== true,
      fix: pro && fix !== null ? fix : g.certainty === 'generic' && fix === null ? null : g.summary,
      ...(pro ? { pro: true, why: proWhy(raw, title) } : {}),
      category: str(raw.category),
      confidence: str(raw.confidence),
      occurrence: str(raw.occurrence) ?? occurrenceKey(id, file),
      secretLabel: secretLabelOf(raw),
    })
  }
  return out
}

function readNotScanned(j: Json): NotScanned[] {
  const out: NotScanned[] = []
  const seen = new Set<string>()
  const add = (file: string | null, code: string, bytes: number | null, detail: string | null, note = false): void => {
    const key = `${code}\0${file ?? ''}`
    if (seen.has(key)) return
    seen.add(key)
    out.push({ file, code, reason: reasonFor(code, bytes, detail), ...(note ? { note: true } : {}) })
  }
  const coverage = isObj(j.coverage) ? j.coverage : {}
  // coverage.notScanned[]: class `stop` (and `counts: true` from 0.13) degrades the verdict; class `note` is listed and
  // does not (0.15); `info` entries (known binaries, special files) are not listed. A 0.13/0.14 scan has no class: counts decides.
  if (Array.isArray(coverage.notScanned)) {
    for (const e of coverage.notScanned) {
      if (!isObj(e) || !str(e.code)) continue
      if (e.class === 'note') add(str(e.file), String(e.code), num(e.bytes), null, true)
      else if (e.class === 'stop' || (e.class === undefined && e.counts !== false)) add(str(e.file), String(e.code), num(e.bytes), null)
    }
  }
  const reasons = Array.isArray(j.degradedReasons) ? j.degradedReasons.filter(isObj) : []
  const coveredCodes = new Set(out.map((n) => n.code))
  const files = isObj(coverage.files) ? coverage.files : {}
  const byList: Array<[string, unknown]> = [
    ['FILE_TOO_LARGE', files.tooLarge],
    ['FILE_KEYS_ONLY', files.keysOnly],
    ['UNSCANNED_UNKNOWN_BINARY', files.unknownBinary],
    ['SYMLINK_SKIPPED', files.symlink],
  ]
  for (const r of reasons) {
    const code = str(r.code)
    if (!code) continue
    if (coveredCodes.has(code)) continue
    const named: string[] = Array.isArray(r.files)
      ? r.files.filter((x): x is string => typeof x === 'string')
      : ((byList.find(([c]) => c === code)?.[1] as unknown[] | undefined) ?? []).filter((x): x is string => typeof x === 'string')
    if (named.length > 0) for (const f of named) add(f, code, null, str(r.detail))
    else add(null, code, null, str(r.detail))
  }
  return out
}

/** `rules.checked` of the scan JSON: the two "checked" lines of a clean result, cleaned like any text that reaches an agent. Nothing when absent or malformed. */
function readChecked(rules: Json): { checked?: { line: string; passedLine: string } } {
  if (!isObj(rules.checked)) return {}
  const line = safeServerText(rules.checked.line, 200)
  const passedLine = safeServerText(rules.checked.passedLine, 60)
  return line && passedLine ? { checked: { line, passedLine } } : {}
}

/** `agentSetup` of the scan JSON: the change line and the facts, each cleaned like any text that reaches an agent; a wrong shape is no block. */
function readAgentSetup(j: Json): ScanSummary['agentSetup'] {
  if (!isObj(j.agentSetup)) return undefined
  const facts = (Array.isArray(j.agentSetup.facts) ? j.agentSetup.facts : [])
    .map((f) => safeServerText(f, 300, { keepFileNames: true }))
    .filter((f): f is string => f !== null)
    .slice(0, 100)
  const list = safeServerText(j.agentSetup.list, 300, { keepFileNames: true })
  return { change: safeServerText(j.agentSetup.change, 600, { keepFileNames: true }), ...(list ? { list } : {}), facts }
}

export interface ParsedScan {
  summary: ScanSummary
  /** `plan.server.usage.state` and the rules receipt, recorded in gate-last.json only. */
  usageState: string | null
  receipt: unknown
  suppressed: Array<{ id: string; file: string }>
  reportMarkdown: string | null
}

const VERDICTS = new Set(['SAFE_TO_SHIP', 'REVIEW_BEFORE_SHIP', 'DO_NOT_SHIP'])

/** Read the scan JSON. Returns null when it is not a scan result (the caller fails closed). */
export function parseScanJson(stdout: string, measuredSeconds: number): ParsedScan | null {
  let j: unknown
  try {
    j = JSON.parse(stdout)
  } catch {
    return null
  }
  if (!isObj(j)) return null
  const verdictObj = isObj(j.verdict) ? j.verdict : {}
  const verdictRaw = str(verdictObj.value) ?? str(j.recommendation)
  if (!verdictRaw || !VERDICTS.has(verdictRaw)) return null
  const coverage = isObj(j.coverage) ? j.coverage : {}
  const findings = readFindings(j)
  const notScanned = readNotScanned(j)
  const filesScanned = num(j.filesScanned) ?? num(coverage.scanned) ?? 0
  const rules = isObj(j.rules) ? j.rules : {}
  const fallback = isObj(rules.fallback) ? str(rules.fallback.code) : null
  const plan = isObj(j.plan) ? j.plan : {}
  const server = isObj(plan.server) ? plan.server : {}
  const usage = isObj(server.usage) ? server.usage : {}
  const report = isObj(j.report) ? j.report : {}
  const run = str(j.runId)
  const degraded = j.degraded === true || verdictObj.complete === false
  const elapsed = num(j.elapsedMs)
  const raw = Array.isArray(j.findings) ? j.findings.filter(isObj) : []
  const suppressed = raw.filter((f) => f.suppressed === true).map((f) => ({ id: str(f.id) ?? 'unknown', file: str(f.file) ?? '' }))
  return {
    summary: {
      verdict: verdictRaw as ScanSummary['verdict'],
      findings,
      filesScanned,
      degraded,
      notScanned,
      filesTotal: num(coverage.discovered) ?? filesScanned + notScanned.filter((n) => n.file).length,
      rulesApplied: num(rules.applied) ?? num(j.rulesApplied),
      corpus: str(rules.corpus),
      runId: run ? run.slice(0, 8) : null,
      seconds: elapsed !== null ? elapsed / 1000 : measuredSeconds,
      fallbackCode: fallback,
      proRulesReason: isObj(rules.proRules) && rules.proRules.ran === false ? str(rules.proRules.reason) : null,
      ...(isObj(j.agentSetup) ? { agentSetup: readAgentSetup(j) } : {}),
      ...readChecked(rules),
    },
    usageState: str(usage.state),
    receipt: rules.receipt ?? null,
    suppressed,
    reportMarkdown: str(report.markdown),
  }
}

/** The error code a failed scan child reported (`{code}` in 0.12, `{error:{code}}` in 0.13), or null. */
export function scanErrorCode(stdout: string): string | null {
  try {
    const j = JSON.parse(stdout) as unknown
    if (!isObj(j)) return null
    if (str(j.code)) return String(j.code)
    if (isObj(j.error) && str(j.error.code)) return String(j.error.code)
  } catch {
    return null
  }
  return null
}
