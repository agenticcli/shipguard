/**
 * agent-card/read-paths.ts: the one list of every path pattern `shipguard agents` may look at, and the one file it writes.
 *
 * `--what-it-reads` prints this list. It is built from the same constants the readers use (the control-file map, the key-file
 * table, the instruction-file names, the install links, the fact table's path lines, the findings-file name), so a path a reader
 * gains shows up here. A few paths are written once in `EXTRA_PATHS` because their readers build them inline; the test
 * `tests/modules/agent-card/read-paths.test.ts` fails when a reader names a path that is not in the printed list.
 *
 * Nothing here reads a file. Each entry says how the path is used:
 *   read     the file is opened and parsed (settings, tool-server and hook files, instruction files)
 *   listed   the folder's entry names and kinds are listed; the files inside are opened only where a line says so
 *   checked  presence, kind and permission bits only; never opened
 */

import { LOCK_FILE } from '../change-guard/lock.js'
import { CONSENT_FILE, KEY_FILE } from '../consent.js'
import { CONTROL_FILES } from './control-files.js'
import { KEY_FILE_PATHS, whatItReadsJson as keyFilesJson, whatItReadsLines as keyFilesLines, type KeyFileScope } from './cred-presence.js'
import { TABLE } from './facts/table/index.js'
import { FILES as INSTRUCTION_FILES } from './facts/code/startup-instr.js'
import { DEP_ROOTS } from './facts/code/startup-misc.js'
import { MANAGED } from '../agent-inventory/machine.js'
import { CODEX_INSTALL_LINKS, CODEX_PACKAGE, CODEX_PACKAGE_HOME_DIRS, CODEX_SYSTEM_LINKS, STANDALONE } from './resolve-codex.js'
import { CLAUDE_PACKAGE, INSTALL_LINKS, PACKAGE_HOME_DIRS, PACKAGE_SYSTEM_DIRS, PACKAGE_WINDOWS_DIR, SYSTEM_LINKS } from './version.js'

/** The findings file: the same JSON `--json` prints, written in the project on every run (replaced each time). */
export const FINDINGS_FILE = '.shipguard/agents-report.json'
/** The one-line ignore file written beside it (through the guarded helper). */
const GITIGNORE_FILE = '.shipguard/.gitignore'
/** The release floor, in the home folder: read and updated when a signed-in run asks the server for rules (with a lock file and a temporary copy beside it while it is updated). */
const FLOOR_FILE = '.shipguard/release-floor.json'
const FLOOR_WRITES = [`~/${FLOOR_FILE}`, `~/${FLOOR_FILE}.lock`, '~/.shipguard/.floor-tmp-<process id and time>.json']
/** The sign-in file, in the settings folder: rewritten only when a signed-in run renews an expired sign-in (with a temporary copy beside it while it is written). */
const SIGN_IN_FILE = '.config/shipguard/credentials.json'
const SIGN_IN_WRITES = [`~/${SIGN_IN_FILE}`, `~/${SIGN_IN_FILE}.<process id and random>.tmp`]

export type ReadScope = 'project' | 'home' | 'system'
export type ReadUse = 'read' | 'listed' | 'checked'
export interface ReadPath {
  scope: ReadScope
  path: string
  use: ReadUse
  what: string
}

const FOLDER_ROLES = new Set(['agents', 'skills', 'plugins'])

/** Paths the readers build inline (no shared constant): one place, guarded by the drift test. */
const EXTRA_PATHS: readonly ReadPath[] = [
  { scope: 'project', path: '.codex/hooks.json', use: 'read', what: 'Codex hooks' },
  { scope: 'project', path: '.claude/commands/', use: 'read', what: 'the command files inside are opened' },
  { scope: 'project', path: '.cursor/rules/', use: 'read', what: 'the .md and .mdc rule files inside are opened (checked for hidden text; a fingerprint is kept, not the text)' },
  { scope: 'project', path: '.codex/rules/', use: 'read', what: 'the .rules files inside are opened (saved command rules; not when the project is untrusted)' },
  { scope: 'home', path: '.codex/rules/', use: 'read', what: 'the .rules files inside are opened (saved command rules)' },
  { scope: 'system', path: '/etc/codex/rules/', use: 'read', what: 'the .rules files inside are opened (saved command rules)' },
  { scope: 'system', path: '/etc/codex/hooks.json', use: 'read', what: 'Codex hooks' },
  { scope: 'project', path: 'Dockerfile', use: 'read', what: 'looked at for skip-checks flags on agent commands and for secrets typed into ARG or ENV lines' },
  { scope: 'project', path: 'docker-compose.yml', use: 'read', what: 'environment and args entries are looked at for secrets typed in' },
  { scope: 'project', path: 'docker-compose.yaml', use: 'read', what: 'environment and args entries are looked at for secrets typed in' },
  { scope: 'project', path: 'compose.yml', use: 'read', what: 'environment and args entries are looked at for secrets typed in' },
  { scope: 'project', path: 'compose.yaml', use: 'read', what: 'environment and args entries are looked at for secrets typed in' },
  { scope: 'home', path: '.bashrc', use: 'read', what: 'export lines are looked at for secrets typed in, and agent start lines for skip-checks flags (nothing from a line is kept or shown)' },
  { scope: 'home', path: '.bash_profile', use: 'read', what: 'export lines are looked at for secrets typed in, and agent start lines for skip-checks flags (nothing from a line is kept or shown)' },
  { scope: 'home', path: '.profile', use: 'read', what: 'export lines are looked at for secrets typed in, and agent start lines for skip-checks flags (nothing from a line is kept or shown)' },
  { scope: 'home', path: '.zshrc', use: 'read', what: 'export lines are looked at for secrets typed in, and agent start lines for skip-checks flags (nothing from a line is kept or shown)' },
  { scope: 'home', path: '.zprofile', use: 'read', what: 'export lines are looked at for secrets typed in, and agent start lines for skip-checks flags (nothing from a line is kept or shown)' },
  { scope: 'home', path: '.zshenv', use: 'read', what: 'export lines are looked at for secrets typed in, and agent start lines for skip-checks flags (nothing from a line is kept or shown)' },
  { scope: 'home', path: '.config/shipguard/credentials.json', use: 'read', what: "ShipGuard's own sign-in file, opened only when you are signed in, to ask the server for your plan's rules (never shown; rewritten only when an expired sign-in is renewed, see Written below)" },
  { scope: 'home', path: '.config/shipguard/account.jws', use: 'read', what: 'your cached plan record, opened only when you are signed in and the server could not be asked (it is verified before use)' },
  { scope: 'project', path: '<script named by a project hook setting>', use: 'read', what: 'a script inside the project that a hook runs is read for auto-allow output, writes to agent config and fetched text handed to the agent; at most 20 scripts; a name that is an env file or a key file is never opened' },
  { scope: 'project', path: 'root folder file names (example, secret-manager and secrets-note files)', use: 'listed', what: 'file names only; env files are never opened' },
  { scope: 'project', path: '.sops.yaml', use: 'listed', what: 'its name only: a secret manager is set up' },
  { scope: 'project', path: '.sops.yml', use: 'listed', what: 'its name only: a secret manager is set up' },
  { scope: 'project', path: '.doppler.yaml', use: 'listed', what: 'its name only: a secret manager is set up' },
  { scope: 'project', path: '.infisical.json', use: 'listed', what: 'its name only: a secret manager is set up' },
  { scope: 'project', path: '.claude/skills/*/scripts/', use: 'read', what: 'the script files inside (.sh .py .js .rb) are opened for unpinned installs and risky shell; at most 12 per skill' },
  { scope: 'home', path: '.claude/skills/*/scripts/', use: 'read', what: 'the script files inside (.sh .py .js .rb) are opened for unpinned installs and risky shell; at most 12 per skill' },
  { scope: 'project', path: '.devcontainer/devcontainer.json', use: 'read', what: 'dev container flags' },
  { scope: 'project', path: '.devcontainer.json', use: 'read', what: 'dev container flags' },
  { scope: 'project', path: '.github/workflows/', use: 'read', what: 'the .yml files inside are opened for how they call the coding agents' },
  { scope: 'project', path: '../.git (each parent folder, up to but never including the home folder)', use: 'checked', what: 'only whether a .git entry exists there, to find the project root; this happens before any consent, stops at the first one found, and nothing inside is opened' },
  { scope: 'project', path: '.git/config', use: 'read', what: 'repository settings' },
  { scope: 'project', path: '.git/info/exclude', use: 'read', what: 'git ignore text' },
  { scope: 'project', path: '.git/index', use: 'read', what: 'which files git tracks (names only)' },
  { scope: 'project', path: '.gitignore', use: 'read', what: 'git ignore text' },
  { scope: 'project', path: '.gitattributes', use: 'read', what: 'git attributes' },
  { scope: 'project', path: '.env*', use: 'checked', what: 'names and permissions only: the project folder is listed, an env file is never opened' },
  { scope: 'project', path: 'package.json', use: 'read', what: 'install scripts, dependency versions and package manager settings (nothing is installed or looked up)' },
  { scope: 'project', path: 'pnpm-workspace.yaml', use: 'read', what: 'package manager install settings' },
  { scope: 'project', path: 'package-lock.json', use: 'checked', what: 'presence only: whether dependency versions are locked (also npm-shrinkwrap.json, pnpm-lock.yaml, yarn.lock, bun.lock, bun.lockb)' },
  { scope: 'project', path: '<file named by a tool server launch line>', use: 'read', what: 'only a .js, .mjs, .cjs, .ts or .py file a tool server\'s launch line names inside the project, for the tool descriptions written in it (never run); a name that is an env file or a key file is never opened' },
  { scope: 'home', path: FLOOR_FILE, use: 'read', what: 'the newest rulebook release number this machine has accepted, so an older release is refused; opened only when you are signed in and the server is asked for your rules (it is also updated, see Written below; no rule text is in it)' },
  { scope: 'home', path: '.codex/hooks.json', use: 'read', what: 'Codex hooks' },
  { scope: 'home', path: '.codex/managed_config.toml', use: 'read', what: 'Codex managed settings' },
  { scope: 'home', path: '.claude/commands/', use: 'read', what: 'the command files inside are opened' },
  { scope: 'home', path: '.claude/plugins/installed_plugins.json', use: 'read', what: 'installed plugin records' },
  { scope: 'home', path: '.claude/plugins/known_marketplaces.json', use: 'read', what: 'plugin marketplace records' },
  { scope: 'home', path: '.claude/plugins/<marketplace folder>/.git/HEAD', use: 'read', what: 'the commit a plugin marketplace clone is at (the folder is the one known_marketplaces.json names inside .claude/plugins/, normally marketplaces/<name>)' },
  { scope: 'home', path: '.claude/plugins/<marketplace folder>/.git/refs/heads/*', use: 'read', what: 'the commit a plugin marketplace clone is at (the branch file HEAD names)' },
  { scope: 'home', path: '.claude/plugins/<marketplace folder>/.git/packed-refs', use: 'read', what: 'the commit a plugin marketplace clone is at (when the branch file is not there)' },
  { scope: 'home', path: '.claude/plugins/marketplaces/*/.claude-plugin/marketplace.json', use: 'read', what: 'where each plugin of a marketplace comes from and whether that source is fixed' },
  { scope: 'home', path: '.claude/plugins/cache/*/*/', use: 'listed', what: 'the installed versions of each plugin (folder names only)' },
  { scope: 'home', path: '.claude/plugins/cache/*/*/*/package.json', use: 'read', what: 'whether an installed plugin version has an install script (script names only)' },
  { scope: 'home', path: '.claude/plugins/cache/*/*/*/hooks/hooks.json', use: 'read', what: 'what a plugin hook launches (whether it is fixed to a version)' },
  { scope: 'home', path: '.agents/.skill-lock.json', use: 'read', what: 'where loose skills came from (skill names only)' },
  { scope: 'project', path: 'skills-lock.json', use: 'read', what: 'where loose skills came from (skill names only)' },
  { scope: 'home', path: '.claude/projects/', use: 'listed', what: 'file permission bits only; the files are never opened, except after your own separate yes (next lines)' },
  { scope: 'home', path: '.claude/projects/*/*.jsonl', use: 'read', what: 'only after your own session-history yes: session files are read line by line for counts and names (tool, tool server, skill, hook and sub-agent names, typed slash command names, the time of each line, whether the skip-permission flag was on, first word of a shell command); every run (also --json) reads all of them for used versus granted, and --week reads the files touched in the last 14 days again for the look-back; no session text is kept or sent, and the findings file keeps counts only (no names)' },
  { scope: 'home', path: '.claude/projects/*/*/subagents/agent-*.jsonl', use: 'read', what: 'only after your own session-history yes: sub-agent session files, same counts and names only' },
  { scope: 'home', path: '.claude/projects/*/*/subagents/agent-*.meta.json', use: 'read', what: 'only after your own session-history yes: the sub-agent type name' },
  { scope: 'home', path: '.codex/sessions/', use: 'listed', what: 'file permission bits only; the files are never opened' },
  { scope: 'home', path: '.gitconfig', use: 'read', what: 'git settings' },
  { scope: 'home', path: '.config/git/config', use: 'read', what: 'git settings' },
  { scope: 'home', path: `${STANDALONE}/current`, use: 'checked', what: 'Codex install folder (version only)' },
  { scope: 'system', path: '/etc/codex/config.toml', use: 'read', what: 'Codex system settings' },
  { scope: 'system', path: '/etc/codex/managed_config.toml', use: 'read', what: 'Codex managed settings' },
  { scope: 'system', path: '/etc/codex/requirements.toml', use: 'read', what: 'Codex managed limits' },
]

/** Agent and skill folders have their files opened (the header of each is parsed); a plugins folder is only listed. */
const BODY_ROLES = new Set(['agents', 'skills'])

function controlUse(path: string, roles: readonly string[]): ReadUse {
  if (roles.some((r) => BODY_ROLES.has(r))) return 'read'
  return path.endsWith('/') || roles.some((r) => FOLDER_ROLES.has(r)) ? 'listed' : 'read'
}

/** Every path pattern the command may read, built from the reader constants. Key files are listed apart (`KEY_FILE_PATHS`). */
export function readPaths(): ReadPath[] {
  const out: ReadPath[] = []
  for (const c of CONTROL_FILES) {
    const opened = controlUse(c.path, c.roles) === 'read' && c.path.endsWith('/')
    out.push({ scope: c.scope, path: c.path, use: controlUse(c.path, c.roles), what: `${c.agent === 'codex' ? 'Codex' : 'Claude Code'} ${c.roles.join(', ')}${opened ? ' (the files inside are opened)' : ''}${c.needsTrust ? ' (project told to trust)' : ''}` })
  }
  for (const f of INSTRUCTION_FILES) out.push({ scope: 'project', path: f, use: 'read', what: 'instruction file (a fingerprint is kept, not the text)' })
  for (const root of DEP_ROOTS) out.push({ scope: 'project', path: `${root}/`, use: 'listed', what: 'looked at for agent folders inside it (names only)' })
  for (const l of INSTALL_LINKS) out.push({ scope: 'home', path: l, use: 'checked', what: 'where the install link points (Claude Code version)' })
  for (const l of CODEX_INSTALL_LINKS) out.push({ scope: 'home', path: l, use: 'checked', what: 'where the install link points (Codex version)' })
  for (const l of [...SYSTEM_LINKS, ...CODEX_SYSTEM_LINKS]) out.push({ scope: 'system', path: l, use: 'checked', what: 'where the install link points (version)' })
  // The package file of each agent package, in each place an npm global install lands (and where an install link leads: the version field is all that is used).
  const pkgFile = (root: string, pkg: string): string => `${root}/node_modules/${pkg}/package.json`
  for (const [pkg, homeDirs] of [[CLAUDE_PACKAGE, [...PACKAGE_HOME_DIRS, PACKAGE_WINDOWS_DIR]], [CODEX_PACKAGE, [...CODEX_PACKAGE_HOME_DIRS, PACKAGE_WINDOWS_DIR]]] as const) {
    for (const d of homeDirs) out.push({ scope: 'home', path: pkgFile(d, pkg), use: 'read', what: 'agent package version' })
    for (const d of PACKAGE_SYSTEM_DIRS) out.push({ scope: 'system', path: pkgFile(d, pkg), use: 'read', what: 'agent package version' })
    out.push({ scope: 'system', path: pkgFile('<where an install link leads>', pkg), use: 'read', what: 'agent package version, only where a link in the install links above leads (the link is looked at, never followed further)' })
  }
  // The managed Claude Code settings file of each platform.
  for (const p of Object.values(MANAGED)) out.push({ scope: 'system', path: p, use: 'read', what: 'Claude Code managed settings' })
  out.push({ scope: 'system', path: '<each PATH folder>/<name of a file in an installed plugin bin folder>', use: 'checked', what: 'whether a program of that name is already on PATH (kind only, nothing opened); a PATH folder inside your home folder is looked at only after your yes' })
  for (const line of TABLE) {
    if (line.source !== 'path' || typeof line.path !== 'string') continue
    const home = line.path.startsWith('~/')
    out.push({ scope: home ? 'home' : 'project', path: home ? line.path.slice(2) : line.path, use: 'checked', what: 'presence and permissions only' })
  }
  out.push(...EXTRA_PATHS)
  const seen = new Set<string>()
  return out.filter((p) => {
    const k = `${p.scope}\u0000${p.path}`
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
}

const SCOPE_TITLE: Record<ReadScope, string> = {
  project: 'In your project:',
  home: 'In your home folder (after your yes):',
  system: 'Elsewhere on this machine (after your yes):',
}

const USE_WORD: Record<ReadUse, string> = { read: 'read', listed: 'listed', checked: 'presence only' }

/** The text of `--what-it-reads`: every path pattern read or listed, the key files (presence and modes only, never opened), and what is written. */
export function allReadLines(): string[] {
  const all = readPaths()
  const lines: string[] = [
    'Everything `shipguard agents` may look at on this machine. Nothing it reads is sent anywhere.',
    'read = opened and parsed · listed = entry names and kinds only · presence only = never opened.',
  ]
  for (const scope of ['project', 'home', 'system'] as const) {
    lines.push(SCOPE_TITLE[scope])
    for (const p of all.filter((x) => x.scope === scope)) lines.push(`  ${scope === 'home' ? '~/' : ''}${p.path}  (${USE_WORD[p.use]}: ${p.what})`)
  }
  lines.push(
    'Also: the names (never the values) of key-like variables in your shell, and the agent versions from their install links.',
    'Written (only these, each only inside your project, the ShipGuard settings folder or the ShipGuard folder in your home folder, never through a link):',
    `  ${FINDINGS_FILE}  (the JSON \`shipguard agents --json\` prints, with the look-back cut to counts: no tool, server, hook or sub-agent name; replaced each run, read back on the next run to compare)`,
    `  ${GITIGNORE_FILE}  (one line, \`*\`, so the folder is never committed; written once)`,
    `  ${LOCK_FILE}  (your approval of the setup, in the ShipGuard settings folder)`,
    `  ${CONSENT_FILE} and ${KEY_FILE}  (your answers to the home-folder and session-history questions and their seal, in the ShipGuard settings folder)`,
    `  ~/${FLOOR_FILE}  (the release floor: only when you are signed in and the server is asked for your rules; with a lock file and a temporary copy beside it while it is updated)`,
    `  ~/${SIGN_IN_FILE}  (your sign-in file, only when an expired sign-in is renewed; with a temporary copy beside it while it is written)`,
    '',
    ...keyFilesLines(),
  )
  return lines
}

export interface ReadPathsJson {
  checks: 'presence-and-permissions-only'
  /** The key files: presence and permission bits only, never opened. */
  paths: Array<{ scope: KeyFileScope; path: string }>
  /** Every other path pattern the command may look at. */
  reads: ReadPath[]
  /** What the command writes. */
  writes: string[]
}

/** The same list for `--json`. */
export function allReadJson(): ReadPathsJson {
  return { ...keyFilesJson(), reads: readPaths(), writes: [FINDINGS_FILE, GITIGNORE_FILE, LOCK_FILE, CONSENT_FILE, KEY_FILE, ...FLOOR_WRITES, ...SIGN_IN_WRITES] }
}

export { KEY_FILE_PATHS }
