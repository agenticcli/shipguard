import { execFileSync, type ExecFileSyncOptions } from 'node:child_process'
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { decodeUtf8Strict } from '@agenticcli/matcher-contract'

// Untranslated, parseable git output: a translated warning must never hide an unreadable folder.
const GIT_ENV: NodeJS.ProcessEnv = { ...process.env, LC_ALL: 'C', LANGUAGE: 'C' }

/**
 * Config git runs with inside a scanned folder. The folder's own .git/config is untrusted input: without
 * these, a core.fsmonitor command or a hooks path set there would run when git reads the folder.
 */
export const SAFE_GIT_FLAGS: readonly string[] = ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null']
/** For the two calls that must READ core.hooksPath (setup, uninstall): fsmonitor off, hooks path left alone. */
const FSMONITOR_OFF: readonly string[] = ['-c', 'core.fsmonitor=false']

/**
 * Every filter driver the repository or the user's git config defines, switched off. A `.gitattributes` line
 * (`* filter=x`) plus `filter.x.clean` / `.smudge` / `.process` in .git/config makes `status` and `diff` run
 * `clean` and a checkout run `smudge`; empty values stop all three. Fails closed: a driver name git cannot
 * be told about on the command line throws instead of being left running.
 */
function filterOverrides(cwd: string, env: NodeJS.ProcessEnv | undefined): string[] {
  let out: string
  try {
    out = execFileSync('git', [...FSMONITOR_OFF, 'config', '--name-only', '-z', '--get-regexp', '^filter\\.'], {
      cwd,
      env: env ?? GIT_ENV,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch (err) {
    // Exit 1 = no key matches: nothing to switch off.
    if (err && typeof err === 'object' && (err as { status?: unknown }).status === 1) return []
    const stderr = err && typeof err === 'object' && 'stderr' in err ? String((err as { stderr?: unknown }).stderr ?? '') : ''
    throw new GitCommandError('git config --get-regexp ^filter.', stderr || (err instanceof Error ? err.message : String(err)))
  }
  const names = new Set<string>()
  for (const key of out.split('\0')) {
    if (!key.startsWith('filter.')) continue
    const last = key.lastIndexOf('.')
    if (last <= 'filter.'.length - 1) continue
    names.add(key.slice('filter.'.length, last))
  }
  const flags: string[] = []
  for (const n of names) {
    if (n === '' || n.includes('=') || n.includes('\n')) throw new GitCommandError('git filter drivers', `cannot switch off the filter driver named ${JSON.stringify(n)}`)
    for (const v of ['clean', 'smudge', 'process']) flags.push('-c', `filter.${n}.${v}=`)
    flags.push('-c', `filter.${n}.required=false`)
  }
  return flags
}

export interface GitRunOptions extends ExecFileSyncOptions {
  /** The call reads core.hooksPath (setup, uninstall): keep that setting visible. Default false. */
  readsHooksPath?: boolean
}

/**
 * THE way ShipGuard runs git in a folder it does not own (a source guard test fails any other git call).
 * Runs `git <safe flags> <args>` with cwd `cwd`. Returns the raw bytes.
 */
export function gitBuf(cwd: string, args: string[], opts: GitRunOptions = {}): Buffer {
  const { readsHooksPath, ...rest } = opts
  const base = readsHooksPath ? FSMONITOR_OFF : SAFE_GIT_FLAGS
  const env = rest.env ?? GIT_ENV
  const out = execFileSync('git', [...base, ...filterOverrides(cwd, env), ...args], { ...rest, cwd, env })
  return out as Buffer
}

/** Like gitBuf, decoded as UTF-8. */
export function gitText(cwd: string, args: string[], opts: GitRunOptions = {}): string {
  return gitBuf(cwd, args, opts).toString('utf-8')
}

export function isGitRepo(dir: string): boolean {
  try {
    gitBuf(dir, ['rev-parse', '--is-inside-work-tree'], { stdio: 'pipe', env: GIT_ENV })
    return true
  } catch {
    return false
  }
}

/**
 * Error thrown when `git` itself fails while collecting changed files — as
 * opposed to git succeeding and genuinely reporting zero changed files.
 *
 * Root cause: the old getChangedFiles had a bare `catch { return [] }`,
 * so ANY git failure (a corrupted index, a git binary that doesn't understand
 * a flag, a transient I/O error) was indistinguishable from "no files changed"
 * — a `--changed` scan would silently scan zero files and report SAFE. The old
 * `git diff --name-only HEAD 2>/dev/null || git diff --name-only` shell
 * redirect is ALSO guaranteed-broken on Windows cmd.exe (no `2>/dev/null`,
 * no `||` fallback semantics) — every git invocation there would throw and
 * be swallowed into the same silent empty array.
 *
 * Fix: getChangedFiles() no longer shells out through a string command (which
 * needed the broken `2>/dev/null || ...` fallback in the first place) — it
 * uses execFileSync with argv arrays for each git invocation, and captures
 * stderr instead of discarding it. On a genuine git failure it throws
 * GitCommandError (caller decides how to fail loud); it returns `[]` ONLY
 * when git actually ran successfully and reported no changes.
 */
export class GitCommandError extends Error {
  constructor(
    /** The git subcommand that failed, e.g. "git diff --name-only HEAD". */
    public readonly command: string,
    /** Captured stderr from the failed git invocation. */
    public readonly stderr: string,
  ) {
    super(`git command failed: ${command}${stderr ? ` — ${stderr.trim()}` : ''}`)
    this.name = 'GitCommandError'
  }
}

function runGit(dir: string, args: string[], warnings?: string[]): Buffer {
  const command = `git ${args.join(' ')}`
  // git can exit 0 and still say "warning: could not open directory 'x/': Permission denied" on
  // stderr, leaving that folder out of the listing. When the caller asks for warnings, stderr goes to
  // a private temp file (execFileSync returns stdout only) and is read back after the call.
  let errDir: string | undefined
  let errFd: number | undefined
  if (warnings) {
    try {
      errDir = mkdtempSync(join(tmpdir(), 'sg-git-err-'))
      errFd = openSync(join(errDir, 'stderr'), 'w')
    } catch (err) {
      // Cannot capture warnings: fail closed (the caller cannot prove git listed everything).
      throw new GitCommandError(command, `cannot capture git warnings: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  try {
    // Raw bytes: git file names are bytes, not necessarily valid UTF-8. They are decoded one by one
    // (strictly) by the caller; decoding the whole output lossily would alias different files.
    const out = gitBuf(dir, args, {
      stdio: ['pipe', 'pipe', errFd ?? 'pipe'],
      env: GIT_ENV,
    })
    if (warnings && errDir) {
      closeSync(errFd as number)
      errFd = undefined
      const text = readFileSync(join(errDir, 'stderr'), 'utf8')
      for (const line of text.split('\n')) if (line.trim()) warnings.push(line.trim())
    }
    return out
  } catch (err: unknown) {
    let stderr =
      err && typeof err === 'object' && 'stderr' in err
        ? String((err as { stderr?: unknown }).stderr ?? '')
        : err instanceof Error
          ? err.message
          : String(err)
    if (!stderr && errDir) {
      try {
        stderr = readFileSync(join(errDir, 'stderr'), 'utf8')
      } catch (readErr) {
        stderr = `git stderr unreadable: ${readErr instanceof Error ? readErr.message : String(readErr)}`
      }
    }
    throw new GitCommandError(command, stderr)
  } finally {
    if (errFd !== undefined) {
      try { closeSync(errFd) } catch (e) { void e /* already closed */ }
    }
    if (errDir) rmSync(errDir, { recursive: true, force: true })
  }
}

export interface ChangedFiles {
  /** Exact file names relative to the scan directory (never trimmed, never lossily decoded). */
  paths: string[]
  /** Changed files whose name is not valid UTF-8: they cannot be addressed safely, so they are never read. Lossy display names. */
  unaddressable: string[]
  /** Changed files that git reports outside the scan directory (not scanned, not degraded). */
  outsideScope: number
  /** Folders (or other paths) git warned it could not read: their files are NOT in the listing. DEGRADED. */
  unreadable: string[]
}

/** Split NUL-separated git output into raw entries; empty entries are dropped, nothing is trimmed. */
function splitNul(out: Buffer): Buffer[] {
  const entries: Buffer[] = []
  let start = 0
  for (let i = 0; i < out.length; i++) {
    if (out[i] === 0) {
      if (i > start) entries.push(out.subarray(start, i))
      start = i + 1
    }
  }
  if (start < out.length) entries.push(out.subarray(start))
  return entries
}

/**
 * Collect the set of changed files (staged + unstaged + untracked) for `dir`.
 *
 * Callers MUST call isGitRepo(dir) first. Throws GitCommandError on a genuine git failure; an empty
 * result means git ran successfully and there are genuinely zero changed files.
 *
 * Exactness:
 *  - Every command uses `-z`: names are NUL-separated, never quoted, and never trimmed, so a file
 *    called "secret.ts " cannot alias "secret.ts".
 *  - Names are parsed as BYTES and decoded strictly one by one; an invalid-UTF-8 name is reported in
 *    `unaddressable` and never scanned as a different (U+FFFD) file.
 *  - `-c diff.relative=false` makes `git diff` print repository-root-relative paths even when the
 *    user's config says otherwise; `ls-files --full-name` does the same. The scan-directory prefix
 *    (`rev-parse --show-prefix`) is then stripped, so a nested scan root joins correctly.
 */
export function getChangedFilesDetailed(dir: string): ChangedFiles {
  // `git diff --name-only HEAD` fails in a repo with no commits yet (no HEAD). That is expected in a
  // fresh repo: fall back to nothing, without masking a REAL git failure.
  let diffOutput: Buffer
  try {
    diffOutput = runGit(dir, ['-c', 'diff.relative=false', 'diff', '--ignore-submodules=all', '--name-only', '-z', 'HEAD'])
  } catch (err) {
    if (err instanceof GitCommandError && /unknown revision|ambiguous argument|bad revision/i.test(err.stderr)) {
      diffOutput = Buffer.alloc(0)
    } else {
      throw err
    }
  }

  const stagedOutput = runGit(dir, ['-c', 'diff.relative=false', 'diff', '--ignore-submodules=all', '--cached', '--name-only', '-z'])
  const gitWarnings: string[] = []
  const untrackedOutput = runGit(dir, ['ls-files', '--others', '--exclude-standard', '--full-name', '-z'], gitWarnings)
  // git can exit 0 and still leave a folder out ("warning: could not open directory 'locked/':
  // Permission denied"). Fail closed: ANY stderr line during this listing (warning:, fatal:, or text in
  // another language or wording) means the listing may be incomplete, so it degrades the scan. git runs
  // with LC_ALL=C so the lines are English, but the check does not depend on the words.
  const unreadable: string[] = gitWarnings.map((w) => w.match(/'([^']+)'/)?.[1] ?? w)
  // Prefix of the scan directory inside the repository ("" at the root, "app/" below it).
  const prefix = Buffer.from(runGit(dir, ['rev-parse', '--show-prefix']).toString('latin1').replace(/\r?\n$/, ''), 'latin1')

  const seen = new Set<string>()
  const paths: string[] = []
  const unaddressable: string[] = []
  let outsideScope = 0
  for (const output of [diffOutput, stagedOutput, untrackedOutput]) {
    for (const raw of splitNul(output)) {
      const key = raw.toString('latin1')
      if (seen.has(key)) continue
      seen.add(key)
      if (prefix.length > 0 && !(raw.length > prefix.length && raw.subarray(0, prefix.length).equals(prefix))) {
        outsideScope++
        continue
      }
      const rel = raw.subarray(prefix.length)
      const decoded = decodeUtf8Strict(rel)
      if (decoded.ok) paths.push(decoded.text)
      else unaddressable.push(rel.toString('utf8'))
    }
  }
  return { paths, unaddressable, outsideScope, unreadable }
}

/** Convenience wrapper: the addressable changed paths only. */
export function getChangedFiles(dir: string): string[] {
  return getChangedFilesDetailed(dir).paths
}

/** Untracked files and folders that .gitignore (and the other standard git excludes) hide. */
export interface GitIgnored {
  /** Ignored files, relative to the scan directory. */
  files: Set<string>
  /** Ignored folders, relative to the scan directory, each ending in `/`. */
  dirs: string[]
  /** True when `rel` is an ignored file or lies under an ignored folder. */
  isIgnored(rel: string): boolean
}

/**
 * What git itself treats as ignored under `dir` (`git ls-files --others --ignored --exclude-standard`).
 * A TRACKED file is never listed, even when a .gitignore pattern matches it, so it stays scanned.
 * Returns null when `dir` is not a git work tree or git fails: the caller then ignores nothing,
 * so a git problem can only ever lead to MORE files being scanned, never fewer (a failure is logged).
 * Names that are not valid UTF-8 are not listed here (they stay scanned).
 */
export function listGitIgnored(dir: string, warn: (msg: string) => void): GitIgnored | null {
  if (!isGitRepo(dir)) return null
  let out: Buffer
  try {
    out = runGit(dir, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'])
  } catch (err) {
    warn(`[shipguard] Could not ask git which files are ignored; scanning git-ignored files too: ${err instanceof Error ? err.message : String(err)}`)
    return null
  }
  const files = new Set<string>()
  const dirs: string[] = []
  for (const raw of splitNul(out)) {
    const decoded = decodeUtf8Strict(raw)
    if (!decoded.ok) continue
    if (decoded.text.endsWith('/')) dirs.push(decoded.text)
    else files.add(decoded.text)
  }
  return { files, dirs, isIgnored: (rel) => files.has(rel) || dirs.some((d) => rel.startsWith(d)) }
}

/**
 * The files git tracks under `dir` (`git ls-files -z`), relative to `dir`. Returns null when `dir` is not a
 * git work tree or git fails: the caller then says nothing about tracking. Names that are not valid UTF-8 are skipped.
 */
export function listGitTracked(dir: string): Set<string> | null {
  if (!isGitRepo(dir)) return null
  let out: Buffer
  try {
    out = runGit(dir, ['ls-files', '-z'])
  } catch {
    return null
  }
  const files = new Set<string>()
  for (const raw of splitNul(out)) {
    const decoded = decodeUtf8Strict(raw)
    if (decoded.ok) files.add(decoded.text)
  }
  return files
}
