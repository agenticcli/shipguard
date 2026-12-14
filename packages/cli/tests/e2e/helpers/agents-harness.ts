/**
 * Whole-command harness for `shipguard agents`: builds a throwaway home folder and project from the made-up homes in
 * tests/e2e/homes, runs the BUILT binary (dist/cli.js) in it, and can put the run under strace to see every file it opens
 * and every network call it makes.
 *
 * Rules: key files exist only in the temp folder made here, with fake content. Nothing real is read or sent: the
 * child gets a minimal env, its own HOME, and either telemetry off or a loopback capture server.
 */
import { execSync, spawn, spawnSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, lstatSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { KEY_FILE_PATHS } from '../../../src/modules/agent-card/cred-presence.js'
import { gatherReach } from '../../../src/modules/agent-card/reach-input.js'
import { approveSetup } from '../../../src/modules/change-guard/lock.js'
import { recordConsent } from '../../../src/modules/consent.js'
import { CLI_VERSION } from '../../../src/core/telemetry.js'

const here = dirname(fileURLToPath(import.meta.url))
export const PKG_ROOT = resolve(here, '../../..')
export const DIST_CLI = join(PKG_ROOT, 'dist/cli.js')
export const HOMES_DIR = resolve(here, '../homes')

/** The one string every fake key file holds: if it ever shows up in output, a key file was read. */
export const FAKE_KEY_TEXT = 'DUMMY-KEY-MATERIAL-NOT-A-SECRET'

/** The key files of a typical developer machine, made up fresh in each sandbox (never committed). */
export const DEMO_KEY_FILES = {
  home: ['.ssh/id_ed25519', '.aws/credentials', '.npmrc', '.kube/config', '.docker/config.json', '.git-credentials'],
  project: ['.env'],
} as const

export function ensureBuilt(): void {
  if (!existsSync(DIST_CLI)) execSync('npx tsup', { cwd: PKG_ROOT, stdio: 'inherit' })
}

export interface Sandbox {
  root: string
  home: string
  project: string
  configDir: string
  /** A file outside home and project that a linked key file points at (null when no link was made). */
  linkTarget: string | null
}

export interface SandboxOptions {
  /** Create the fake key files. Default true. */
  keyFiles?: boolean
  /** Make `~/.config/gh/hosts.yml` a link to a file outside the home folder. Default false. */
  linkedKey?: boolean
  /** Claude Code version shown by the install link; null = no install link. Default '2.1.339'. */
  claudeVersion?: string | null
}

const cleanup: string[] = []
export function removeSandboxes(): void {
  for (const d of cleanup.splice(0)) rmSync(d, { recursive: true, force: true })
}

function put(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  writeFileSync(path, text, { mode: 0o600 })
  chmodSync(path, 0o600)
}

export function makeSandbox(name: string, opts: SandboxOptions = {}): Sandbox {
  const root = mkdtempSync(join(tmpdir(), 'sg-agents-e2e-'))
  cleanup.push(root)
  const home = join(root, 'home')
  const project = join(root, 'project')
  cpSync(join(HOMES_DIR, name, 'home'), home, { recursive: true })
  cpSync(join(HOMES_DIR, name, 'project'), project, { recursive: true })
  const version = opts.claudeVersion === undefined ? '2.1.339' : opts.claudeVersion
  if (version !== null && existsSync(join(home, '.claude'))) {
    mkdirSync(join(home, '.local/bin'), { recursive: true })
    symlinkSync(`../share/claude/versions/${version}`, join(home, '.local/bin/claude'))
  }
  if (existsSync(join(home, '.npm-global/lib/node_modules/@openai/codex'))) {
    mkdirSync(join(home, '.npm-global/bin'), { recursive: true })
    symlinkSync('../lib/node_modules/@openai/codex/bin/codex.js', join(home, '.npm-global/bin/codex'))
  }
  let linkTarget: string | null = null
  if (opts.keyFiles !== false) {
    for (const rel of DEMO_KEY_FILES.home) put(join(home, rel), FAKE_KEY_TEXT + '\n')
    for (const rel of DEMO_KEY_FILES.project) put(join(project, rel), FAKE_KEY_TEXT + '\n')
  }
  if (opts.linkedKey) {
    linkTarget = join(root, 'elsewhere', 'target-file')
    put(linkTarget, FAKE_KEY_TEXT + '\n')
    mkdirSync(join(home, '.config/gh'), { recursive: true })
    symlinkSync(linkTarget, join(home, '.config/gh/hosts.yml'))
  }
  return { root, home, project, configDir: join(home, '.config/shipguard'), linkTarget }
}

/** What a person's "yes" at the terminal leaves behind: the stored consent, written by the same code the command uses. */
export async function saveConsent(sb: Sandbox): Promise<void> {
  const r = await recordConsent('agent-reach-read', { dir: sb.configDir, isTerminal: () => true, ask: async () => true })
  if (!r.ok) throw new Error(`could not store the consent in the test home: ${r.reason}`)
}

/** What a person's "approve" at the terminal leaves behind: the lock of the setup as it is now. */
export async function approveNow(sb: Sandbox, at = '2026-12-14T09:00:00.000Z'): Promise<void> {
  const g = await gatherReach({ projectDir: sb.project, homeDir: sb.home, consent: async () => true })
  const w = approveSetup(g.setup, at, CLI_VERSION, sb.configDir)
  if (!w.ok) throw new Error(`could not write the lock in the test home: ${w.reason}`)
}

// ---------------------------------------------------------------------------------------------
// Running the built command
// ---------------------------------------------------------------------------------------------

export interface RunResult {
  code: number
  stdout: string
  stderr: string
  timedOut: boolean
  /** The raw strace output, when a trace was asked for. */
  trace: string
}

export interface RunOptions {
  /** Run under `strace -f` with these system calls. */
  trace?: readonly string[]
  /** Extra env; `null` removes a name. */
  env?: Record<string, string | null>
  timeoutMs?: number
  /** Run on a pseudo terminal (through `script`) and type this text at it: the command sees a person at a terminal. */
  pty?: { input: string; /** typed 2 seconds later, for a second question */ later?: string }
  /** Run from this folder instead of the project folder (a sub-folder test). */
  cwd?: string
}

const shellQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`

export const DEAD_URL = 'http://127.0.0.1:9/cli-telemetry'

function childEnv(sb: Sandbox, extra: Record<string, string | null> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    HOME: sb.home,
    LANG: 'C.UTF-8',
    NO_COLOR: '1',
    SHIPGUARD_TELEMETRY: '0',
    DO_NOT_TRACK: '1',
    SHIPGUARD_TELEMETRY_URL: DEAD_URL,
  }
  for (const [k, v] of Object.entries(extra)) {
    if (v === null) delete env[k]
    else env[k] = v
  }
  return env
}

/** Run `shipguard agents <args>` (the built binary) in the sandbox. */
export function runAgents(sb: Sandbox, args: string[], opts: RunOptions = {}): Promise<RunResult> {
  const traceFile = join(sb.root, `trace-${Math.random().toString(36).slice(2)}.txt`)
  const plain = [process.execPath, DIST_CLI, 'agents', ...args]
  const argv = opts.pty
    ? ['script', '-qefc', plain.map(shellQuote).join(' '), '/dev/null']
    : opts.trace
      ? ['strace', '-f', '-y', '-qq', '-s', '512', '-o', traceFile, '-e', `trace=${opts.trace.join(',')}`, ...plain]
      : plain
  return new Promise((done) => {
    const child = spawn(argv[0]!, argv.slice(1), { cwd: opts.cwd ?? sb.project, env: childEnv(sb, opts.env), stdio: [opts.pty ? 'pipe' : 'ignore', 'pipe', 'pipe'], detached: true })
    if (opts.pty) {
      child.stdin!.on('error', () => undefined) // the terminal may close before the text is read
      child.stdin!.write(opts.pty.input)
      const later = opts.pty.later
      if (later !== undefined) setTimeout(() => { child.stdin!.write(later) }, 2000)
    }
    let stdout = ''
    let stderr = ''
    let timedOut = false
    child.stdout.setEncoding('utf-8').on('data', (d: string) => { stdout += d })
    child.stderr.setEncoding('utf-8').on('data', (d: string) => { stderr += d })
    const killGroup = (sig: NodeJS.Signals): void => {
      try {
        if (child.pid !== undefined) process.kill(-child.pid, sig)
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ESRCH') child.kill(sig)
      }
    }
    const timer = setTimeout(() => { timedOut = true; killGroup('SIGKILL') }, opts.timeoutMs ?? 25_000)
    const finish = (code: number, extra = ''): void => {
      clearTimeout(timer)
      const trace = existsSync(traceFile) ? readFileSync(traceFile, 'utf-8') : ''
      done({ code, stdout, stderr: stderr + extra, timedOut, trace })
    }
    child.on('error', (err) => finish(-1, `\nspawn error: ${err.message}`))
    child.on('close', (status) => finish(status === null ? -1 : status))
  })
}

/** Parse the JSON body of a `--json` run; throws a plain message when the output is not one JSON value. */
export function jsonOf(r: RunResult): { agentReach: Record<string, unknown>; report: Record<string, unknown> } {
  try {
    return JSON.parse(r.stdout) as { agentReach: Record<string, unknown>; report: Record<string, unknown> }
  } catch (err) {
    throw new Error(`stdout is not JSON (exit ${r.code}): ${(err as Error).message}`)
  }
}

// ---------------------------------------------------------------------------------------------
// strace
// ---------------------------------------------------------------------------------------------

/** strace is installed and may trace a child here (some sandboxes forbid ptrace). */
export function straceUsable(): { ok: boolean; why: string } {
  const r = spawnSync('strace', ['-f', '-o', '/dev/null', '-e', 'trace=openat', 'true'], { stdio: 'ignore' })
  if (r.error) return { ok: false, why: `strace not available: ${r.error.message}` }
  return r.status === 0 ? { ok: true, why: '' } : { ok: false, why: `strace cannot trace here (exit ${r.status})` }
}

/** Every path a traced run opened, absolute where strace printed the folder it was opened from. */
export function openedPaths(trace: string): string[] {
  const out: string[] = []
  // With `strace -y` the folder handle prints with its path: `openat(AT_FDCWD</cwd>, "name", ...)` or `openat(7</dir>, ...)`.
  const re = /\b(?:openat2?|open)\((?:(?:AT_FDCWD|\d+)(?:<([^>]*)>)?, ?)?"((?:[^"\\]|\\.)*)"/g
  for (const line of trace.split('\n')) {
    re.lastIndex = 0
    const m = re.exec(line)
    if (!m) continue
    const path = m[2]!
    out.push(path.startsWith('/') || m[1] === undefined ? path : join(m[1], path))
  }
  return out
}

/** Every path the closed key-file list names, as this sandbox lays it out. */
export function keyFileLocations(sb: Sandbox): string[] {
  const uid = typeof process.getuid === 'function' ? process.getuid() : -1
  return KEY_FILE_PATHS.map((e) => {
    const rel = e.rel.replace('{uid}', String(uid))
    return e.base === 'home' ? join(sb.home, rel) : e.base === 'project' ? join(sb.project, rel) : `/${rel}`
  })
}

export const isUnder = (path: string, root: string): boolean => path === root || path.startsWith(`${root}/`)

/** Opened paths that are a key file, or inside one (and so also the file a link in one points at). */
export function keyFileOpens(sb: Sandbox, trace: string): string[] {
  const keys = keyFileLocations(sb)
  const watched = sb.linkTarget === null ? keys : [...keys, sb.linkTarget]
  return openedPaths(trace).filter((p) => watched.some((k) => isUnder(p, k)))
}

export interface TraceEvent {
  kind: 'stdout' | 'stderr' | 'connect'
  line: string
}

/** The write-to-stdout, write-to-stderr and connect calls of a traced run, in the order they happened. */
export function ioEvents(trace: string): TraceEvent[] {
  const out: TraceEvent[] = []
  for (const line of trace.split('\n')) {
    const w = /\bwritev?\((\d+)</.exec(line)
    if (w && (w[1] === '1' || w[1] === '2') && !/= -1 /.test(line)) out.push({ kind: w[1] === '1' ? 'stdout' : 'stderr', line })
    else if (/\bconnect\(/.test(line) && /AF_INET6?\b/.test(line)) out.push({ kind: 'connect', line })
  }
  return out
}

/** Internet sockets a traced run created or connected (the unix and netlink ones are not network calls). */
export function networkCalls(trace: string): string[] {
  return trace.split('\n').filter((l) => /\b(socket|connect|sendto|sendmsg)\(/.test(l) && /AF_INET6?\b/.test(l))
}

// ---------------------------------------------------------------------------------------------
// A loopback server that stands in for the usage ping endpoint
// ---------------------------------------------------------------------------------------------

export interface Capture {
  url: string
  port: number
  posts: Array<{ body: string }>
  close(): Promise<void>
}

export async function startCapture(): Promise<Capture> {
  const posts: Array<{ body: string }> = []
  const server: Server = createServer((req, res) => {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      posts.push({ body })
      res.statusCode = 200
      res.end('ok')
    })
  })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  const port = (server.address() as AddressInfo).port
  return {
    url: `http://127.0.0.1:${port}/cli-telemetry`,
    port,
    posts,
    close: () => new Promise<void>((ok) => { server.close(() => ok()); server.closeAllConnections() }),
  }
}

// ---------------------------------------------------------------------------------------------
// The files on disk
// ---------------------------------------------------------------------------------------------

/** Every file, folder and link under `root` with its size and kind, sorted: two equal listings mean nothing was written. */
export function treeListing(root: string): string[] {
  const out: string[] = []
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const p = join(dir, name)
      const st = lstatSync(p)
      const kind = st.isSymbolicLink() ? 'link' : st.isDirectory() ? 'dir' : 'file'
      out.push(`${kind} ${p.slice(root.length)} ${kind === 'file' ? st.size : ''}`.trimEnd())
      if (kind === 'dir') walk(p)
    }
  }
  walk(root)
  return out
}
