/**
 * modules/agent-card/cred-presence.ts: which files that usually hold keys exist on this machine, and who can open them.
 *
 * ONE code path, and it only asks the file system `lstat`: it never opens, reads, lists a folder, resolves a link or
 * prints contents. A name is not proof that a file holds a secret, so the wording is "files that usually hold keys".
 *  - A symlink is reported as a symlink and is not followed. So is every path below a symlinked folder (for example
 *    `~/.aws` pointing elsewhere): lstat of `~/.aws/credentials` would walk through the link, so each folder above a
 *    listed file is lstat-ed first and a link stops the check.
 *  - The list is a closed table of fixed names (no wildcards, no folder walk): `KEY_FILE_PATHS`. `--what-it-reads` prints it.
 *  - The project part needs no consent. The home and system part is read only after the person said yes.
 */
import { lstatSync } from 'node:fs'
import { join } from 'node:path'
import { logger } from '../../utils/logger.js'
import { hasConsent, recordConsent, type ConsentDeps, type RecordConsentResult } from '../consent.js'

/** project = inside the scanned project; home = under the person's home folder; system = a fixed machine path outside both. */
export type KeyFileScope = 'project' | 'home' | 'system'
export type KeyFileKind = 'file' | 'directory' | 'socket'

export interface KeyFileEntry {
  /** Stable short id for the family, e.g. `ssh-private-key`. */
  id: string
  /** The path as a person writes it: `~/.ssh/id_rsa`, `.env`, `/var/run/docker.sock`. */
  name: string
  base: KeyFileScope
  /** Path below the base (below `/` for system). `{uid}` is the numeric user id. */
  rel: string
  kind: KeyFileKind
}

const home = (id: string, rel: string, kind: KeyFileKind = 'file'): KeyFileEntry => ({ id, name: `~/${rel}`, base: 'home', rel, kind })
const project = (id: string, rel: string): KeyFileEntry => ({ id, name: rel, base: 'project', rel, kind: 'file' })
const system = (id: string, rel: string, kind: KeyFileKind = 'socket'): KeyFileEntry => ({ id, name: `/${rel}`, base: 'system', rel, kind })

/** Every path that is looked at, nothing else. A plain, closed list. */
export const KEY_FILE_PATHS: readonly KeyFileEntry[] = [
  home('ssh-private-key', '.ssh/id_rsa'),
  home('ssh-private-key', '.ssh/id_dsa'),
  home('ssh-private-key', '.ssh/id_ecdsa'),
  home('ssh-private-key', '.ssh/id_ed25519'),
  home('ssh-private-key', '.ssh/id_ecdsa_sk'),
  home('ssh-private-key', '.ssh/id_ed25519_sk'),
  home('aws', '.aws/credentials'),
  home('aws', '.aws/config'),
  home('aws', '.aws/sso/cache', 'directory'),
  home('aws', '.aws/cli/cache', 'directory'),
  home('kubernetes', '.kube/config'),
  home('docker', '.docker/config.json'),
  home('docker-socket', '.docker/run/docker.sock', 'socket'),
  home('npm', '.npmrc'),
  home('bun', '.bunfig.toml'),
  home('package-publish', '.pypirc'),
  home('package-publish', '.cargo/credentials.toml'),
  home('package-publish', '.gem/credentials'),
  home('github-cli', '.config/gh/hosts.yml'),
  home('git-credentials', '.git-credentials'),
  home('git-credentials', '.config/git/credentials'),
  home('netrc', '.netrc'),
  home('claude-login', '.claude/.credentials.json'),
  home('codex-login', '.codex/auth.json'),
  home('hosted-login', '.config/gcloud', 'directory'),
  home('hosted-login', '.azure', 'directory'),
  home('infra-tokens', '.okta', 'directory'),
  home('infra-tokens', '.vault-token'),
  home('infra-tokens', '.terraform.d/credentials.tfrc.json'),
  home('infra-tokens', '.terraformrc'),
  home('infra-tokens', '.gnupg', 'directory'),
  system('docker-socket', 'var/run/docker.sock'),
  system('docker-socket', 'run/user/{uid}/docker.sock'),
  project('env-file', '.env'),
  project('env-file', '.env.local'),
  project('env-file', '.env.development'),
  project('env-file', '.env.production'),
  project('env-file', '.envrc'),
  project('npm', '.npmrc'),
  project('bun', 'bunfig.toml'),
]

const KEY_SUFFIX = /\.(?:pem|key|p12|pfx|ppk|jks|keystore|p8|tfvars|tfvars\.json)$/
const SSH_KEY_NAME = /^id_(?:rsa|dsa|ecdsa|ed25519)/
/** Whole file names that usually hold keys or passwords (checked on the last part of a path, lower case). */
const KEY_BASE_NAME = /^(?:\.dev\.vars(?:\.[^/]+)?|\.pgpass|credentials\.json|service[-_]?account[^/]*\.json|\.secrets)$/

/**
 * A project path (written with `/`, relative to the project) that is an env file or a key file by name: any `.env*` name,
 * private key suffixes, ssh key names, and the listed key files and folders. Pure: a name check, nothing is touched.
 * Every reader that opens a file a person's config names must skip such a path and say "not checked".
 */
export function isEnvOrKeyPath(rel: string): boolean {
  const lower = rel.toLowerCase()
  const base = lower.split('/').pop() ?? ''
  if (base.startsWith('.env') || KEY_SUFFIX.test(base) || SSH_KEY_NAME.test(base) || KEY_BASE_NAME.test(base)) return true
  if (lower.startsWith('.secrets/') || lower.includes('/.secrets/')) return true
  return KEY_FILE_PATHS.some((e) => {
    const p = e.rel.toLowerCase()
    return e.kind === 'directory' ? lower.startsWith(`${p}/`) || lower.includes(`/${p}/`) : lower === p || lower.endsWith(`/${p}`)
  })
}

export type PresenceType = 'file' | 'directory' | 'socket' | 'symlink' | 'other'

/** One row per listed path. Never contains file contents. */
export interface KeyFilePresence {
  id: string
  name: string
  scope: KeyFileScope
  /** true / false; null = could not be checked (a link above it, or an unexpected error). */
  exists: boolean | null
  type: PresenceType | null
  /** Permission bits as four octal digits, e.g. `0600`. null when absent, a link or unknown. */
  mode: string | null
  /** No access for group or others. null when there is no mode. */
  ownerOnly: boolean | null
  /** The path, or a folder above it, is a symlink: it was not followed. */
  symlink: boolean
  /** When a folder above the path is the symlink: that folder as the person writes it. */
  notFollowed?: string
}

export interface PresenceDeps {
  /** Injected for tests; the default is the real lstat. The ONLY file-system call in this module. */
  lstat?: (path: string) => { mode: number; isSymbolicLink(): boolean; isFile(): boolean; isDirectory(): boolean; isSocket(): boolean }
  /** Numeric user id for `{uid}` paths. Default: the process user. */
  uid?: number
  /** Default: the running system. On Windows the file mode bits mean nothing, so no mode is reported and none is judged. */
  platform?: NodeJS.Platform
}

type Stat = ReturnType<NonNullable<PresenceDeps['lstat']>>

/** lstat that turns "not there" into null and logs anything else. */
function lstatOrNull(lstat: NonNullable<PresenceDeps['lstat']>, path: string, label: string): { stat: Stat | null; failed: boolean } {
  try {
    return { stat: lstat(path), failed: false }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return { stat: null, failed: false }
    logger.warn(`could not check ${label}: ${code ?? (err instanceof Error ? err.message : String(err))}`)
    return { stat: null, failed: true }
  }
}

function typeOf(s: Stat): PresenceType {
  if (s.isSymbolicLink()) return 'symlink'
  if (s.isFile()) return 'file'
  if (s.isDirectory()) return 'directory'
  if (s.isSocket()) return 'socket'
  return 'other'
}

const row = (e: KeyFileEntry, name: string, rest: Partial<KeyFilePresence>): KeyFilePresence => ({
  id: e.id, name, scope: e.base, exists: false, type: null, mode: null, ownerOnly: null, symlink: false, ...rest,
})

function checkOne(e: KeyFileEntry, baseDir: string, deps: Required<PresenceDeps>): KeyFilePresence {
  const parts = e.rel.replace('{uid}', String(deps.uid)).split('/')
  const name = e.name.replace('{uid}', String(deps.uid))
  const prefix = e.base === 'home' ? '~/' : ''
  // Folders above the path first: lstat of the full path would walk through a symlinked folder. Fixed system paths
  // (/var/run is a link on many systems) are root-owned and are not walked.
  if (e.base !== 'system') {
    for (let i = 1; i < parts.length; i++) {
      const above = parts.slice(0, i).join('/')
      const r = lstatOrNull(deps.lstat, join(baseDir, above), `${prefix}${above}`)
      if (r.failed) return row(e, name, { exists: null })
      if (r.stat === null) return row(e, name, {})
      if (r.stat.isSymbolicLink()) return row(e, name, { exists: null, symlink: true, notFollowed: `${prefix}${above}` })
    }
  }
  const r = lstatOrNull(deps.lstat, e.base === 'system' ? `/${parts.join('/')}` : join(baseDir, e.rel), name)
  if (r.failed) return row(e, name, { exists: null })
  if (r.stat === null) return row(e, name, {})
  const type = typeOf(r.stat)
  if (type === 'symlink') return row(e, name, { exists: true, type, symlink: true })
  if (deps.platform === 'win32') return row(e, name, { exists: true, type })
  const bits = r.stat.mode & 0o777
  return row(e, name, { exists: true, type, mode: bits.toString(8).padStart(4, '0'), ownerOnly: (bits & 0o077) === 0 })
}

/**
 * The folders that are symbolic links and were not followed, each once, as a person writes them (`~/.aws`). Every listed
 * path below such a folder counts as "not checked": this names the folder behind that count.
 */
export function notFollowedFolders(rows: readonly KeyFilePresence[]): string[] {
  return [...new Set(rows.flatMap((r) => (r.exists === null && r.symlink && r.notFollowed !== undefined ? [r.notFollowed] : [])))]
}

function withDefaults(deps: PresenceDeps): Required<PresenceDeps> {
  return { lstat: deps.lstat ?? ((p: string) => lstatSync(p)), uid: deps.uid ?? (typeof process.getuid === 'function' ? process.getuid() : -1), platform: deps.platform ?? process.platform }
}

function check(scopes: readonly KeyFileScope[], baseDir: string, deps: PresenceDeps): KeyFilePresence[] {
  const d = withDefaults(deps)
  return KEY_FILE_PATHS.filter((e) => scopes.includes(e.base)).map((e) => checkOne(e, baseDir, d))
}

/** Project part: no consent needed (it is inside the folder the person pointed the command at). */
export function checkProjectKeyFiles(projectDir: string, deps: PresenceDeps = {}): KeyFilePresence[] {
  return check(['project'], projectDir, deps)
}

/** Home and system part: call only after the person said yes (see `collectKeyFilePresence`). */
export function checkHomeKeyFiles(homeDir: string, deps: PresenceDeps = {}): KeyFilePresence[] {
  return check(['home', 'system'], homeDir, deps)
}

export interface KeyFilePresenceResult {
  project: KeyFilePresence[]
  /** null when the person did not say yes: nothing in the home folder was looked at. */
  home: KeyFilePresence[] | null
  homeStatus: 'read' | 'no-consent'
}

/** Project part first; then the consent question; the home part only on a yes. */
export async function collectKeyFilePresence(opts: {
  projectDir: string
  homeDir: string
  consent: () => Promise<boolean>
  deps?: PresenceDeps
}): Promise<KeyFilePresenceResult> {
  const project = checkProjectKeyFiles(opts.projectDir, opts.deps)
  if (!(await opts.consent())) return { project, home: null, homeStatus: 'no-consent' }
  return { project, home: checkHomeKeyFiles(opts.homeDir, opts.deps), homeStatus: 'read' }
}

export type AgentReachConsentResult = RecordConsentResult | { ok: false; reason: 'AGENT_MODE' }

/**
 * The one consent for the `agents` command: stored once; a "no" is not stored, so the next run asks again.
 * A coding agent cannot give the person's consent: when the run is started by one (the same markers the usage counter reads),
 * nothing is asked and nothing is stored. A yes the person stored themselves earlier still counts.
 */
export async function agentReachConsent(deps: ConsentDeps & { agentRun?: boolean } = {}): Promise<AgentReachConsentResult> {
  if (hasConsent('agent-reach-read', deps)) return { ok: true }
  if (deps.agentRun === true) return { ok: false, reason: 'AGENT_MODE' }
  return recordConsent('agent-reach-read', { ...deps, rememberDecline: false })
}

/** One plain line for a refused consent. */
export function consentRefusedLine(reason: Extract<AgentReachConsentResult, { ok: false }>['reason']): string {
  switch (reason) {
    case 'AGENT_MODE':
      return 'Home folder not read: a coding agent started this run, and an agent cannot answer for you. To allow it, run `shipguard agents` yourself in a terminal and answer the question.'
    case 'NOT_A_TERMINAL':
      return 'Home folder not read: the question needs a person at a terminal. Run `shipguard agents` yourself in a terminal.'
    case 'DECLINED':
      return 'Home folder not read: you answered no. Only the project part is shown.'
    case 'TIMED_OUT':
      return 'Home folder not read: no answer was given.'
    case 'WRITE_FAILED':
      return 'Home folder not read: your answer could not be saved.'
  }
}

/** The text of `--what-it-reads` for the key-file part: every path, and what is checked. */
export function whatItReadsLines(): string[] {
  const by = (s: KeyFileScope) => KEY_FILE_PATHS.filter((e) => e.base === s).map((e) => `  ${e.name}`)
  return [
    'Files that usually hold keys: ShipGuard looks at these paths and nothing else.',
    'For each path it asks only: is it there, what kind is it, and who has permission (permission bits).',
    'It never opens a file or folder, never reads inside, never lists a folder, and never follows a symlink.',
    'A name is not proof that a file holds a secret.',
    'In your project (no question asked):',
    ...by('project'),
    'In your home folder (after your yes):',
    ...by('home'),
    'Elsewhere on this machine (after your yes; <uid> is your numeric user id):',
    ...by('system').map((l) => l.replace('{uid}', '<uid>')),
  ]
}

/** The same list for `--json`. */
export function whatItReadsJson(): { checks: 'presence-and-permissions-only'; paths: Array<{ scope: KeyFileScope; path: string }> } {
  return { checks: 'presence-and-permissions-only', paths: KEY_FILE_PATHS.map((e) => ({ scope: e.base, path: e.name.replace('{uid}', '<uid>') })) }
}
