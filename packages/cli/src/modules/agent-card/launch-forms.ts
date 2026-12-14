/**
 * agent-card/launch-forms.ts: for every way a coding agent launches a tool, say whether the version is fixed.
 * Pure: strings in, plain facts out. No file read, no network, no process started, no package looked up.
 *
 * Facts only: "version not fixed" is an inventory line, never a warning. Anything we cannot read for sure comes back as
 * `unknown` (never a guess), and a launch is only judged when the whole line is understood.
 * A value that may hold a secret (an env value, a URL with a user part) is never copied into the result.
 */
import { scrubSecretShapes } from '../../core/redact.js'
import { SECRET_KEY } from '../agent-inventory/mask-core.js'

export type Pin =
  | 'fixed' // an exact version, a digest or a full commit
  | 'not-fixed' // no version, a range, a dist-tag, a branch
  | 'mutable-tag' // a container tag such as `:1.2`: it can be re-pointed
  | 'local-file' // the code is a file on this machine; it changes when the file does
  | 'runs-fetched' // downloads and runs whatever the address serves now
  | 'opaque' // a shell line we cannot split into one launch
  | 'unknown' // a form we know but this spelling is not readable for sure

export type Form = 'npm-package' | 'python-package' | 'container-image' | 'git-source' | 'installer' | 'local-path' | 'inner-shell' | 'global-install' | 'other-program'

export interface LaunchForm {
  form: Form
  pin: Pin
  /** The launcher word, for example `npx`, `pnpm dlx`, `uvx`, `docker`. */
  launcher: string
  /** Package or image name (no version, no URL, never a credential). Absent for git sources and opaque lines. */
  name?: string
  /** The version, tag or range as written, only when it is plainly a version-like word. */
  spec?: string
  /** The full commit of a git source, only when it is fixed to one (lower case hex). Two fixed revisions differ by this value. */
  commit?: string
  /** One plain sentence for the screen. */
  reason: string
}

const baseName = (p: string): string => (p.replace(/\\/g, '/').split('/').pop() ?? '').toLowerCase().replace(/\.(exe|cmd|bat)$/, '')

/** Split a line into words; quotes group, a backslash is plain text (Windows paths). null = a quote is not closed. */
export function splitWords(line: string): string[] | null {
  const out: string[] = []
  let cur = ''
  let has = false
  let q = ''
  for (const c of line) {
    if (q) {
      if (c === q) q = ''
      else cur += c
    } else if (c === '"' || c === "'") {
      q = c
      has = true
    } else if (/\s/.test(c)) {
      if (has || cur !== '') out.push(cur)
      cur = ''
      has = false
    } else cur += c
  }
  if (q) return null
  if (has || cur !== '') out.push(cur)
  return out
}

// ---- Fetch piped into a shell (installer one-liners) -----------------------------------------------------------------

const FETCHERS = new Set(['curl', 'wget', 'iwr', 'irm', 'invoke-webrequest', 'invoke-restmethod', 'fetch', 'nc', 'ncat'])
const INTERPRETERS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'python', 'python2', 'python3', 'node', 'perl', 'ruby', 'php', 'iex', 'invoke-expression', 'pwsh', 'powershell', 'eval', 'source', '.'])
const PREFIX_WORDS = new Set(['sudo', 'env', 'command', 'exec', 'nohup', 'time', 'nice', 'doas', 'timeout', 'stdbuf'])

interface PrefixOptions {
  /** Short options that take a value (`-u root`, or attached `-uroot`). */
  value: string
  /** Short options that take none. */
  plain: string
  /** Long options without and with a value (`--opt`, `--opt=x`, `--opt x`). */
  longPlain: readonly string[]
  longValue: readonly string[]
  /** Plain words that follow the options before the program (`timeout 10 cmd`). */
  positional?: number
  /** `-5` is an option (nice). */
  numeric?: boolean
}

const PREFIX_OPTIONS: Record<string, PrefixOptions> = {
  sudo: {
    value: 'ugphpCDRTUrt',
    plain: 'EHnSbkKvAPBis',
    longPlain: ['--preserve-env', '--set-home', '--non-interactive', '--stdin', '--login', '--shell', '--background', '--reset-timestamp', '--remove-timestamp', '--askpass', '--preserve-groups'],
    longValue: ['--user', '--group', '--host', '--prompt', '--chdir', '--chroot', '--role', '--type', '--close-from', '--other-user'],
  },
  doas: { value: 'uC', plain: 'ns', longPlain: [], longValue: [] },
  env: { value: 'uC', plain: 'i0v', longPlain: ['--ignore-environment', '--null', '--debug'], longValue: ['--unset', '--chdir'] },
  nice: { value: 'n', plain: '', longPlain: [], longValue: ['--adjustment'], numeric: true },
  timeout: { value: 'ks', plain: 'v', longPlain: ['--foreground', '--preserve-status', '--verbose'], longValue: ['--kill-after', '--signal'], positional: 1 },
  time: { value: 'fo', plain: 'pva', longPlain: ['--portability', '--verbose', '--append'], longValue: ['--format', '--output'] },
  nohup: { value: '', plain: '', longPlain: [], longValue: [] },
  command: { value: '', plain: 'p', longPlain: [], longValue: [] },
  exec: { value: 'a', plain: 'cl', longPlain: [], longValue: [] },
  stdbuf: { value: 'ioe', plain: '', longPlain: [], longValue: ['--input', '--output', '--error'] },
}

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/

/**
 * Where the program starts in a stage's words, after env assignments and wrappers and their options (`sudo -E -u root`,
 * `nice -n 5`, `timeout 10`). `unknown`: a wrapper has an option we do not read, so what runs after it cannot be told, and the
 * answer is "not judged", never "nothing runs".
 */
function skipPrefix(words: readonly string[]): { at: number; unknown: boolean; packageConfigInEnv: boolean } {
  let i = 0
  let packageConfigInEnv = false
  while (i < words.length) {
    const w = words[i]
    if (w === '') {
      i++
      continue
    }
    if (ASSIGNMENT.test(w)) {
      if (/^npm_config_/i.test(w)) packageConfigInEnv = true
      i++
      continue
    }
    const name = baseName(w.replace(/^["'(]+/, ''))
    const spec = PREFIX_OPTIONS[name]
    if (!PREFIX_WORDS.has(name) || spec === undefined) break
    i++
    while (i < words.length && words[i].startsWith('-') && words[i] !== '-') {
      const o = words[i]
      if (o === '--') {
        i++
        break
      }
      if (o.startsWith('--')) {
        const eq = o.indexOf('=')
        const base = eq < 0 ? o : o.slice(0, eq)
        if (spec.longValue.includes(base)) i += eq < 0 ? 2 : 1
        else if (spec.longPlain.includes(base)) i++
        else return { at: i, unknown: true, packageConfigInEnv }
        continue
      }
      if (spec.numeric && /^-\d+$/.test(o)) {
        i++
        continue
      }
      let consumed = 1
      for (let k = 1; k < o.length; k++) {
        const ch = o[k]
        if (spec.value.includes(ch)) {
          if (k === o.length - 1) consumed = 2 // the value is the next word; otherwise it is attached (`-uroot`)
          break
        }
        if (!spec.plain.includes(ch)) return { at: i, unknown: true, packageConfigInEnv }
      }
      i += consumed
    }
    for (let k = 0; k < (spec.positional ?? 0) && i < words.length && !ASSIGNMENT.test(words[i]); k++) i++
  }
  return { at: Math.min(i, words.length), unknown: false, packageConfigInEnv }
}

const stageWordList = (stage: string): string[] => splitWords(stage.trim()) ?? stage.trim().split(/\s+/)

/** Split a shell line at `&&`, `||`, `;`, newline (chunks), outside quotes. Each chunk is then split at a single `|` (stages). */
function chunksOf(line: string): string[][] {
  const chunks: string[][] = []
  let stages: string[] = []
  let cur = ''
  let q = ''
  const push = (): void => {
    stages.push(cur)
    cur = ''
  }
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (q) {
      if (c === q) q = ''
      cur += c
      continue
    }
    if (c === '"' || c === "'") {
      q = c
      cur += c
    } else if ((c === '&' && line[i + 1] === '&') || (c === '|' && line[i + 1] === '|')) {
      push()
      chunks.push(stages)
      stages = []
      i++
    } else if (c === ';' || c === '\n') {
      push()
      chunks.push(stages)
      stages = []
    } else if (c === '|') {
      push()
      if (line[i + 1] === '&') i++
    } else cur += c
  }
  push()
  chunks.push(stages)
  return chunks
}

/** The program a shell stage runs: env assignments and wrappers such as `sudo` skipped, folder and `.exe` removed. */
function stageProgram(stage: string): string {
  const words = stageWordList(stage)
  const p = skipPrefix(words)
  return p.unknown || p.at >= words.length ? '' : baseName(words[p.at].replace(/^["'(]+/, ''))
}

const SUBSTITUTED_FETCH = /(?:<\(|\$\(|`)\s*(?:(?:sudo|env|command)\s+)*(?:curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)\b/i

const SUBST = '\u0001FETCHED\u0001'
const STDIN_FILES = new Set(['-', '/dev/stdin', '/dev/fd/0', '/proc/self/fd/0'])
/** Options that take a value and sit before the script an interpreter runs (so the value is not mistaken for the script). */
const VALUE_FLAGS = new Set(['-o', '+o', '-O', '+O', '--rcfile', '--init-file', '-W', '-X', '-r', '--require', '--import', '-executionpolicy', '-ep', '-workingdirectory', '-wd'])
const CODE_FLAGS = new Set(['-e', '-p', '-E', '--eval', '--print', '-command', '-c', '-encodedcommand'])
const SHELL_PROGRAMS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish'])

/** The words of a stage after the wrappers (`sudo`, `env A=b`, options of a wrapper): [program, ...arguments]. */
function stageWords(stage: string): string[] {
  const words = stageWordList(stage)
  const p = skipPrefix(words)
  if (p.unknown) return []
  return words.slice(p.at).map((w, k) => (k === 0 ? baseName(w.replace(/^["'(]+/, '')) : w))
}

/** Replace each fetch substitution (`$(curl ..)`, `<(curl ..)`, backticks) with a marker, so a word can be asked "is this the fetched text?". */
function markSubstitutions(stage: string): string {
  let out = stage
  for (let guard = 0; guard < 8; guard++) {
    const m = SUBSTITUTED_FETCH.exec(out)
    if (!m) break
    let end = out.length
    if (m[0].startsWith('`')) {
      const close = out.indexOf('`', m.index + 1)
      end = close < 0 ? out.length : close + 1
    } else {
      let depth = 0
      for (let i = m.index + 1; i < out.length; i++) {
        if (out[i] === '(') depth++
        else if (out[i] === ')' && --depth === 0) {
          end = i + 1
          break
        }
      }
    }
    out = out.slice(0, m.index) + SUBST + out.slice(end)
  }
  return out
}

/**
 * What a shell runs. A shell's one-letter flags are switches (`-e`, `-x`, `-u`, `-p`) and can be joined (`-euo pipefail`); only
 * `-c` (the next word is the code), `-s` (read the program from the pipe) and `-o` / `-O` (the next word is an option name) change
 * what runs or take a word. Any other flag, however many, leaves the program to come from the pipe unless a file or code is given.
 */
function shellExecutedInputs(args: string[]): string[] {
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--') continue
    if (STDIN_FILES.has(a)) return ['stdin']
    if (a === '--rcfile' || a === '--init-file') {
      i++
      continue
    }
    if (/^--/.test(a)) continue
    if (/^[-+][A-Za-z]+$/.test(a)) {
      if (/^-[A-Za-z]*c/.test(a)) {
        const code = args[i + 1]
        return code === undefined ? [] : STDIN_FILES.has(code) ? ['stdin'] : [code]
      }
      if (/^-[A-Za-z]*s/.test(a)) return ['stdin']
      if (/[oO]/.test(a)) i++
      continue
    }
    if (a.startsWith('-') || a.startsWith('+')) continue
    return [a]
  }
  return ['stdin']
}

/**
 * What an interpreter stage runs, as evidence: 'stdin' when it reads its program from the pipe, the word itself when the program is
 * a file or a `-c` / `-e` string (an argument), nothing when it only runs a module or reads the pipe as data.
 * `curl u | bash ./setup.sh` runs the file and hands the pipe to it as input: that is not "runs what the address serves".
 */
function executedInputs(words: string[]): string[] {
  const prog = words[0] ?? ''
  const args = words.slice(1)
  if (prog === 'iex' || prog === 'invoke-expression') return ['stdin', ...args]
  if (prog === 'eval') return args
  if (prog === 'source' || prog === '.') {
    const file = args.find((a) => !a.startsWith('-') || a === '-')
    return file === undefined ? [] : STDIN_FILES.has(file) ? ['stdin'] : [file]
  }
  const shell = SHELL_PROGRAMS.has(prog)
  if (shell) return shellExecutedInputs(args)
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    const low = a.toLowerCase()
    if (a === '--') continue
    if (STDIN_FILES.has(a)) return ['stdin']
    if (a === '-m') return []
    if (CODE_FLAGS.has(low)) {
      const code = args[i + 1]
      return code === undefined ? [] : STDIN_FILES.has(code) ? ['stdin'] : [code]
    }
    if (VALUE_FLAGS.has(low) || VALUE_FLAGS.has(a)) {
      i++
      continue
    }
    if (a.startsWith('-') || a.startsWith('+')) continue
    return STDIN_FILES.has(a) ? ['stdin'] : [a]
  }
  return ['stdin']
}

/**
 * True when the line has the structure "a fetcher feeds an interpreter": `curl u | sh`, `iwr u | iex`, `bash <(curl u)`,
 * `python -c "$(curl u)"`, and the interpreter runs that fetched text (its program comes from the pipe or the substitution).
 * A structure test, not a phrase search: `echo "curl x | sh"`, `curl u -o file` and `curl u | bash ./local.sh` are not matches.
 */
export function fetchesAndRuns(line: string): boolean {
  return fetchVerdict(line) === 'runs'
}

/** The file a fetcher stage writes: `-o f`, `--output f`, `-O f` (wget), `> f`. A name we cannot read as a plain word gives nothing. */
function downloadedFiles(stage: string): string[] {
  const w = stageWordList(stage)
  const p = skipPrefix(w)
  if (p.unknown || p.at >= w.length) return []
  const prog = baseName(w[p.at])
  if (!FETCHERS.has(prog)) return []
  const out: string[] = []
  const args = w.slice(p.at + 1)
  const add = (v: string | undefined): void => {
    if (v !== undefined && v !== '' && v !== '-' && !/[$`*?~]/.test(v)) out.push(v)
  }
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (prog === 'curl' && (a === '-o' || a === '--output')) add(args[++i])
    else if (prog === 'curl' && a.startsWith('--output=')) add(a.slice(9))
    else if (prog === 'wget' && (a === '-O' || a === '--output-document')) add(args[++i])
    else if (prog === 'wget' && a.startsWith('--output-document=')) add(a.slice(18))
    else if (a === '>' || a === '>>') add(args[++i])
    else if (/^>>?[^>&]/.test(a)) add(a.replace(/^>>?/, ''))
  }
  return out
}

const plainFile = (f: string): string => f.replace(/^(?:\.\/)+/, '')

/** Does a stage run one of the named files, as the program itself or as the script of an interpreter? */
function runsFile(stage: string, files: ReadonlySet<string>): boolean {
  const w = stageWordList(stage)
  const p = skipPrefix(w)
  if (p.unknown || p.at >= w.length) return false
  if (files.has(plainFile(w[p.at]))) return true
  const words = stageWords(stage)
  return INTERPRETERS.has(words[0] ?? '') && executedInputs(words).some((x) => files.has(plainFile(x)))
}

/**
 * 'runs': a fetcher feeds an interpreter (pipe or substitution), or a file a fetcher wrote is run later in the same line.
 * 'unknown': a wrapper after a fetcher has an option we do not read, so what it runs cannot be told.
 */
function fetchVerdict(line: string): 'runs' | 'unknown' | 'no' {
  let unknown = false
  const chunks = chunksOf(line)
  for (let c = 0; c < chunks.length; c++) {
    const stages = chunks[c]
    const progs = stages.map(stageProgram)
    const f = progs.findIndex((p) => FETCHERS.has(p))
    if (f >= 0) {
      for (let k = f + 1; k < stages.length; k++) {
        if (skipPrefix(stageWordList(stages[k])).unknown) unknown = true
        else if (INTERPRETERS.has(progs[k]) && executedInputs(stageWords(stages[k])).includes('stdin')) return 'runs'
      }
    }
    for (const st of stages) {
      if (!INTERPRETERS.has(stageProgram(st)) || !SUBSTITUTED_FETCH.test(st)) continue
      if (executedInputs(stageWords(markSubstitutions(st))).some((w) => w.includes(SUBST))) return 'runs'
    }
    // Download to a file, run it later in the same line: the names have to be the same plain file name.
    const files = new Set(stages.flatMap(downloadedFiles).map(plainFile))
    if (files.size === 0) continue
    for (let d = c; d < chunks.length; d++) {
      if (chunks[d].some((st) => runsFile(st, files))) return 'runs'
    }
  }
  return unknown ? 'unknown' : 'no'
}

// ---- Version words ---------------------------------------------------------------------------------------------------

/** An exact npm version (a `v` prefix and build part allowed). Ranges, `x`, `*`, dist-tags and partial versions are not exact. */
const NPM_EXACT = /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
/** An exact Python release: digits with dots, optional pre, post and dev parts; no `*`. */
const PY_EXACT = /^\d+(?:\.\d+)*(?:(?:a|b|rc)\d+)?(?:\.?(?:post|dev)\d+)*$/
const FULL_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i
const VERSIONISH = /^[\^~<>=*A-Za-z0-9][\^~<>=*A-Za-z0-9._+|-]{0,39}$/

/** Show a version word only when it looks like one (a URL or path in that place may hold a credential). */
const shown = (v: string): string | undefined => (VERSIONISH.test(v) && !v.includes('..') ? v : undefined)

const NPM_NAME = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[A-Za-z0-9][A-Za-z0-9._~-]*$/

// ---- Git sources -----------------------------------------------------------------------------------------------------

/** `git+https://h/o/r.git@ref`, `git+ssh://git@h/o/r#ref`, `github:o/r#ref`, `o/r#ref`. */
function looksGit(spec: string): boolean {
  return /^git\+[a-z]+:\/\//i.test(spec) || /^git:\/\//i.test(spec) || /^(?:github|gitlab|bitbucket|gist):/i.test(spec) || /^[\w.-]+\/[\w.-]+(?:#.*)?$/.test(spec)
}

function gitForm(launcher: string, spec: string): LaunchForm {
  const hash = spec.indexOf('#')
  const fragment = hash >= 0 ? spec.slice(hash + 1) : ''
  const before = hash >= 0 ? spec.slice(0, hash) : spec
  let ref = ''
  // The ref is the `#ref` fragment (npm style, `#egg=x&subdirectory=y` style parts carry `=` and are not refs) ...
  if (fragment !== '' && !fragment.includes('=')) ref = fragment.replace(/^(?:commit|semver):/, (m) => (m === 'commit:' ? '' : 'semver:'))
  // ... or the `@ref` after the repository path (pip and uv style); a user part before the host is not a ref.
  if (ref === '' && /^git\+[a-z]+:\/\//i.test(before)) {
    const afterScheme = before.slice(before.indexOf('://') + 3)
    const slash = afterScheme.indexOf('/')
    const path = slash >= 0 ? afterScheme.slice(slash + 1) : ''
    const at = path.lastIndexOf('@')
    if (at >= 0) ref = path.slice(at + 1)
  }
  const fixed = FULL_SHA.test(ref)
  return {
    form: 'git-source',
    pin: fixed ? 'fixed' : 'not-fixed',
    launcher,
    ...(fixed ? { commit: ref.toLowerCase() } : {}),
    reason: fixed ? 'git source fixed to a full commit' : ref === '' ? 'git source with no commit named: it follows the default branch' : 'git source follows a branch or tag name, not a full commit',
  }
}

// ---- npm family ------------------------------------------------------------------------------------------------------

const NPM_FLAGS_NO_VALUE = new Set(['-y', '--yes', '-n', '--no', '--no-install', '-q', '--quiet', '--prefer-online', '--prefer-offline', '--offline', '--no-yes', '--bun', '-b', '--silent', '--ignore-scripts', '--no-fund', '--no-audit', '--force', '-f'])
/** Options with a value that do not change where the code comes from. A registry, a user config or an inline call (`--call`, `-c`) are left out on purpose: they are not read. */
const NPM_FLAGS_VALUE = new Set(['-p', '--package', '--cache', '--prefix', '--loglevel', '-w', '--workspace'])
const NPM_FLAGS_EQ_OK = new Set(['--cache', '--prefix', '--loglevel', '--workspace', '--yes', '--no', '--fund', '--audit', '--ignore-scripts', '--prefer-online', '--prefer-offline', '--offline', '--silent', '--quiet', '--force'])

function npmSpecForm(launcher: string, spec: string): LaunchForm {
  if (/^(?:file:|\.{0,2}\/|~\/|\/|[A-Za-z]:[\\/])/.test(spec)) return { form: 'local-path', pin: 'local-file', launcher, reason: 'runs code from a file on this machine' }
  if (/^https?:\/\//i.test(spec)) return { form: 'npm-package', pin: 'unknown', launcher, reason: 'package fetched from a web address: what it serves can change' }
  if (looksGit(spec)) return gitForm(launcher, spec)
  const at = spec.startsWith('@') ? spec.indexOf('@', 1) : spec.indexOf('@')
  const name = at < 0 ? spec : spec.slice(0, at)
  if (!NPM_NAME.test(name)) return { form: 'npm-package', pin: 'unknown', launcher, reason: 'package spelling not readable for sure' }
  if (at < 0) return { form: 'npm-package', pin: 'not-fixed', launcher, name, reason: 'no version named: npm uses whatever matches locally or in the registry' }
  const v = spec.slice(at + 1)
  if (/^(?:npm:|git\+|github:|https?:|file:)/i.test(v)) {
    if (/^(?:git\+|github:)/i.test(v)) return { ...gitForm(launcher, v), name }
    return { form: 'npm-package', pin: 'unknown', launcher, name, reason: 'alias or address instead of a version: not judged' }
  }
  if (NPM_EXACT.test(v)) return { form: 'npm-package', pin: 'fixed', launcher, name, spec: shown(v), reason: 'exact version named' }
  return { form: 'npm-package', pin: 'not-fixed', launcher, name, spec: shown(v), reason: v === '' ? 'empty version: not fixed' : 'a range or tag, not an exact version' }
}

/** `npx`, `bunx`, `pnpm dlx`, `yarn dlx`, `npm exec`, `bun x`: find the package the line runs. */
function npmFamily(launcher: string, rest: string[]): LaunchForm {
  const specs: string[] = []
  let first: string | undefined
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]
    if (a === '--') {
      first ??= rest[i + 1]
      break
    }
    if (a === '-p' || a === '--package') {
      if (rest[i + 1] === undefined) return { form: 'npm-package', pin: 'unknown', launcher, reason: 'package option without a value' }
      specs.push(rest[++i])
    } else if (a.startsWith('--package=')) specs.push(a.slice('--package='.length))
    else if (NPM_FLAGS_VALUE.has(a)) i++
    else if (NPM_FLAGS_NO_VALUE.has(a) || (a.startsWith('--') && a.includes('=') && NPM_FLAGS_EQ_OK.has(a.slice(0, a.indexOf('='))))) continue
    else if (a.startsWith('-')) return { form: 'npm-package', pin: 'unknown', launcher, reason: 'an option we do not read: not judged' }
    else {
      first = a
      break
    }
  }
  const all = specs.length > 0 ? specs : first !== undefined ? [first] : []
  if (all.length === 0) return { form: 'npm-package', pin: 'unknown', launcher, reason: 'no package named' }
  const forms = all.map((s) => npmSpecForm(launcher, s))
  // Several packages: fixed only when every one is fixed; the first non-fixed one is reported.
  return forms.find((f) => f.pin !== 'fixed') ?? forms[0]
}

// ---- Python family ---------------------------------------------------------------------------------------------------

const PY_FLAGS_VALUE = new Set(['--python', '-p', '--directory', '--python-version', '--suffix'])
/** The package index to use: only a web address over https is read; anything else (plain http, a variable) can serve other content. */
const PY_INDEX_FLAGS = new Set(['--index-url', '-i', '--default-index'])
const PY_FLAGS_NO_VALUE = new Set(['--isolated', '--no-cache', '-q', '--quiet', '--refresh', '--offline', '--no-progress', '--native-tls', '--no-config', '--system-site-packages', '--no-index', '--verbose', '-v'])

function pySpecForm(launcher: string, spec: string): LaunchForm {
  if (/^(?:\.{0,2}\/|~\/|\/|file:)/.test(spec)) return { form: 'local-path', pin: 'local-file', launcher, reason: 'runs code from a file on this machine' }
  if (looksGit(spec) && !/^[\w.-]+\/[\w.-]+$/.test(spec)) return gitForm(launcher, spec)
  if (/^https?:\/\//i.test(spec)) return { form: 'python-package', pin: 'unknown', launcher, reason: 'package fetched from a web address: what it serves can change' }
  const m = /^([A-Za-z0-9][A-Za-z0-9._-]*(?:\[[A-Za-z0-9._, -]{1,60}\])?)(?:(===|==|>=|<=|~=|!=|<|>|@)(.*))?$/.exec(spec)
  if (!m) return { form: 'python-package', pin: 'unknown', launcher, reason: 'package spelling not readable for sure' }
  const [, name, op, v] = m
  if (op === undefined) return { form: 'python-package', pin: 'not-fixed', launcher, name, reason: 'no version named: the newest release is used' }
  // `==1.2.3` and uv's own `name@1.2.3` are exact; `==1.*`, `>=`, `~=`, `@latest` are not.
  const exact = (op === '==' || op === '===' || op === '@') && PY_EXACT.test(v)
  return { form: 'python-package', pin: exact ? 'fixed' : 'not-fixed', launcher, name, spec: shown(`${op}${v}`), reason: exact ? 'exact version named' : 'a range or tag, not an exact version' }
}

/** `uvx`, `uv tool run`, `pipx run`. */
function pyFamily(launcher: string, rest: string[]): LaunchForm {
  let spec: string | undefined
  let from: string | undefined
  const withs: string[] = []
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]
    if (a === '--with') {
      if (rest[i + 1] === undefined) return { form: 'python-package', pin: 'unknown', launcher, reason: 'package option without a value' }
      withs.push(rest[++i])
    } else if (a.startsWith('--with=')) withs.push(a.slice('--with='.length))
    else if (a === '--from' || a === '--spec') {
      from = rest[++i]
      if (from === undefined) return { form: 'python-package', pin: 'unknown', launcher, reason: 'source option without a value' }
    } else if (a.startsWith('--from=')) from = a.slice('--from='.length)
    else if (a.startsWith('--spec=')) from = a.slice('--spec='.length)
    else if (PY_INDEX_FLAGS.has(a) || a.startsWith('--index-url=') || a.startsWith('--default-index=')) {
      const value = a.includes('=') ? a.slice(a.indexOf('=') + 1) : rest[++i]
      if (value === undefined || !/^https:\/\/[^\s$%{]+$/i.test(value)) return { form: 'python-package', pin: 'unknown', launcher, reason: 'a package index we cannot read as a secure web address: not judged' }
    } else if (PY_FLAGS_VALUE.has(a)) i++
    else if (PY_FLAGS_NO_VALUE.has(a) || (a.startsWith('--') && PY_FLAGS_VALUE.has(a.slice(0, a.indexOf('='))))) continue
    else if (a.startsWith('-')) return { form: 'python-package', pin: 'unknown', launcher, reason: 'an option we do not read: not judged' }
    else {
      spec = a
      break
    }
  }
  const chosen = from ?? spec
  if (chosen === undefined) return { form: 'python-package', pin: 'unknown', launcher, reason: 'no package named' }
  // Extra `--with` packages float on their own: fixed only when every package named is fixed (same as npx `--package`).
  const forms = [pySpecForm(launcher, chosen), ...withs.map((w) => pySpecForm(launcher, w))]
  return forms.find((f) => f.pin !== 'fixed') ?? forms[0]
}

// ---- Container images ------------------------------------------------------------------------------------------------

const DOCKER_FLAGS_VALUE = new Set(['-e', '--env', '-v', '--volume', '-p', '--publish', '--name', '-w', '--workdir', '-u', '--user', '--network', '--net', '--uts', '--userns', '--cgroupns', '--entrypoint', '--mount', '-l', '--label', '--platform', '--env-file', '--cap-add', '--cap-drop', '-m', '--memory', '--cpus', '--restart', '--add-host', '--hostname', '-h', '--pull', '--security-opt', '--device', '--tmpfs', '--log-driver', '--ulimit', '--pid', '--ipc', '--runtime', '--user-agent', '--group-add', '-a', '--attach', '--cidfile', '--dns'])
const DOCKER_FLAGS_NO_VALUE = new Set(['-i', '--interactive', '-t', '--tty', '-it', '-ti', '--rm', '-d', '--detach', '--init', '--read-only', '--privileged', '--sig-proxy', '-q', '--quiet', '--no-healthcheck', '--oom-kill-disable'])

/**
 * A bind-mount source that is the whole host disk (`/`, `//`, `/./`, `/etc/..`), raw devices (`/dev`, `/dev/sda`), the container
 * engine's own socket, or a path we cannot read for sure (a variable, `~`, or a relative path that climbs out with `..`).
 * The path is resolved first, so dot parts cannot hide the root.
 */
function hostWideSource(src: string): boolean {
  if (/[$`~%]/.test(src)) return true
  const parts: string[] = []
  let climbed = false
  for (const seg of src.split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') {
      if (parts.length > 0) parts.pop()
      else climbed = true
    } else parts.push(seg)
  }
  const socket = parts.length > 0 && /^(?:docker|podman)\.sock$/.test(parts[parts.length - 1])
  if (src.startsWith('/')) return parts.length === 0 || parts[0] === 'dev' || socket
  return climbed || socket
}
/** Capabilities that give a container the host's administrator rights. */
const WIDE_CAPS = new Set(['all', 'sys_admin', 'sys_ptrace', 'sys_module', 'dac_read_search'])

/** Does one container option hand the container host-wide access? `name` is the option, `value` what it was given. */
function hostWideOption(name: string, value: string): boolean {
  if (name === '--privileged') return value !== 'false'
  if (name === '-v' || name === '--volume') return hostWideSource(value.split(':')[0])
  if (name === '--mount') return value.split(',').some((kv) => /^(?:source|src)=/.test(kv) && hostWideSource(kv.slice(kv.indexOf('=') + 1)))
  if (name === '--device') return true // any raw device handed to the container
  if (name === '--pid' || name === '--userns' || name === '--uts' || name === '--ipc' || name === '--network' || name === '--net' || name === '--cgroupns') return value === 'host'
  if (name === '--cap-add') return WIDE_CAPS.has(value.toLowerCase().replace(/^cap_/, ''))
  if (name === '--security-opt') return /unconfined|systempaths/i.test(value)
  return false
}

function imageForm(launcher: string, rest: string[]): LaunchForm {
  let image: string | undefined
  let hostWide = false
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]
    const eq = a.startsWith('--') ? a.indexOf('=') : -1
    if (DOCKER_FLAGS_VALUE.has(a)) {
      if (rest[i + 1] !== undefined && hostWideOption(a, rest[i + 1])) hostWide = true
      i++
    } else if (eq >= 0) {
      if (hostWideOption(a.slice(0, eq), a.slice(eq + 1))) hostWide = true
    } else if (DOCKER_FLAGS_NO_VALUE.has(a)) {
      if (hostWideOption(a, '')) hostWide = true
    } else if (a.startsWith('-')) return { form: 'container-image', pin: 'unknown', launcher, reason: 'an option we do not read: not judged' }
    else {
      image = a
      break
    }
  }
  const out = imageSpecForm(launcher, image)
  // A digest fixes the image, not what it may touch: with host-wide access the answer is "not judged", never "fixed".
  return hostWide && out.pin === 'fixed' ? { ...out, pin: 'unknown', reason: 'image fixed by its digest, but it runs with access to the host, or a mount or device we cannot read for sure: not judged' } : out
}

function imageSpecForm(launcher: string, image: string | undefined): LaunchForm {
  if (image === undefined) return { form: 'container-image', pin: 'unknown', launcher, reason: 'no image named' }
  const digest = /@sha256:([0-9a-f]{64})$/i.test(image)
  const noDigest = image.replace(/@[A-Za-z0-9]+:[0-9a-f]+$/i, '')
  const lastSeg = noDigest.slice(noDigest.lastIndexOf('/') + 1)
  const colon = lastSeg.indexOf(':')
  const tag = colon >= 0 ? lastSeg.slice(colon + 1) : ''
  const name = (colon >= 0 ? noDigest.slice(0, noDigest.length - (lastSeg.length - colon)) : noDigest)
  if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(name)) return { form: 'container-image', pin: 'unknown', launcher, reason: 'image spelling not readable for sure' }
  if (digest) return { form: 'container-image', pin: 'fixed', launcher, name, reason: 'image fixed by its content digest' }
  if (tag === '' || tag.toLowerCase() === 'latest') return { form: 'container-image', pin: 'not-fixed', launcher, name, spec: tag === '' ? undefined : 'latest', reason: 'no tag or latest: the newest image is used' }
  return { form: 'container-image', pin: 'mutable-tag', launcher, name, spec: shown(tag), reason: 'a version tag can be re-pointed to other content; only a digest fixes it' }
}

// ---- Global installs -------------------------------------------------------------------------------------------------

function globalInstall(launcher: string, rest: string[], isNpm: boolean): LaunchForm | null {
  const args = rest.filter((a) => !(a.startsWith('-') && !(isNpm && (a === '-g' || a === '--global'))))
  const hasG = rest.includes('-g') || rest.includes('--global')
  const verb = args[0]
  if (isNpm) {
    if (!hasG || !['i', 'install', 'add'].includes(verb ?? '')) return null
  } else if (verb !== 'install') return null
  const pkgs = args.slice(1).filter((a) => a !== '-g' && a !== '--global')
  if (pkgs.length === 0) return null
  const results = pkgs.map((p) => (isNpm ? npmSpecForm(launcher, p) : pySpecForm(launcher, p)))
  const bad = results.find((r) => r.pin !== 'fixed')
  const r = bad ?? results[0]
  return { ...r, form: 'global-install', reason: bad ? 'installs outside any lock file; ' + r.reason : 'installs outside any lock file, but at an exact version' }
}

// ---- Entry points ----------------------------------------------------------------------------------------------------

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish'])
const FILE_RUNNERS = new Set(['node', 'python', 'python2', 'python3', 'ruby', 'perl', 'php', 'deno', 'bun', 'bash', 'sh', 'zsh'])
const PATHISH = /^(?:\.{1,2}[\\/]|[\\/]|~[\\/]|\$\{?[A-Za-z_]|%[A-Za-z_]+%|[A-Za-z]:[\\/])/

function localForm(launcher: string): LaunchForm {
  return { form: 'local-path', pin: 'local-file', launcher, reason: 'runs code from a file on this machine; it changes when the file does' }
}

function fromWords(words: string[], depth: number): LaunchForm | null {
  if (words.length === 0) return null
  let w = words
  // Windows wrapper: `cmd /c npx x`.
  if (baseName(w[0]) === 'cmd') {
    const k = w.findIndex((x, i) => i > 0 && /^\/[ck]$/i.test(x))
    if (k < 0) return { form: 'inner-shell', pin: 'opaque', launcher: 'cmd', reason: 'a shell wrapper we cannot read' }
    const tail = w.slice(k + 1)
    w = tail.length === 1 && /\s/.test(tail[0]) ? splitWords(tail[0]) ?? [] : tail
    if (w.length === 0) return { form: 'inner-shell', pin: 'opaque', launcher: 'cmd', reason: 'a shell wrapper we cannot read' }
  }
  // Wrappers that do not change what runs: `env A=b npx x`, `sudo`, `exec`.
  // `npm_config_registry=...` changes where a package comes from, as the same option on the command line does.
  // A wrapper option we do not read (`sudo -Z`): what runs after it cannot be told, so not judged.
  const prefix = skipPrefix(w)
  if (prefix.unknown) return { form: 'other-program', pin: 'unknown', launcher: baseName(w[0]), reason: 'a wrapper with an option we do not read: not judged' }
  const packageConfigInEnv = prefix.packageConfigInEnv
  if (prefix.at > 0 && prefix.at < w.length) w = w.slice(prefix.at)
  const prog = baseName(w[0])
  const rest = w.slice(1)

  if (SHELLS.has(prog) || prog === 'cmd') {
    const ci = rest.findIndex((a) => /^-[A-Za-z]*c[A-Za-z]*$/.test(a))
    if (ci >= 0 && rest[ci + 1] !== undefined) return fromLine(rest[ci + 1], depth + 1, prog)
  }
  const npmLaunch = (launcher: string, args: string[]): LaunchForm => {
    const f = npmFamily(launcher, args)
    return packageConfigInEnv && f.pin === 'fixed' ? { ...f, pin: 'unknown', reason: 'a package setting is given in the environment of the command: not judged' } : f
  }
  if (prog === 'npx' || prog === 'bunx') return npmLaunch(prog, rest)
  if ((prog === 'pnpm' || prog === 'yarn') && rest[0] === 'dlx') return npmLaunch(`${prog} dlx`, rest.slice(1))
  if (prog === 'npm' && (rest[0] === 'exec' || rest[0] === 'x')) return npmLaunch('npm exec', rest.slice(1))
  if (prog === 'bun' && rest[0] === 'x') return npmLaunch('bun x', rest.slice(1))
  if (prog === 'uvx') return pyFamily('uvx', rest)
  if (prog === 'uv' && rest[0] === 'tool' && rest[1] === 'run') return pyFamily('uv tool run', rest.slice(2))
  if (prog === 'pipx' && rest[0] === 'run') return pyFamily('pipx run', rest.slice(1))
  if ((prog === 'docker' || prog === 'podman' || prog === 'nerdctl') && rest[0] === 'run') return imageForm(prog, rest.slice(1))
  if (prog === 'npm' || prog === 'pnpm' || prog === 'yarn' || prog === 'bun') return globalInstall(prog, rest, true)
  if (prog === 'pip' || prog === 'pip3') return globalInstall(prog, rest, false)
  if ((prog === 'python' || prog === 'python3') && rest[0] === '-m' && rest[1] === 'pip') return globalInstall('pip', rest.slice(2), false)
  if (PATHISH.test(w[0])) return localForm(prog)
  if (FILE_RUNNERS.has(prog)) {
    const file = rest.find((a) => !a.startsWith('-'))
    const evalFlag = rest.some((a) => a === '-c' || a === '-e' || a === '--eval' || a === '-p' || a === '--print')
    if (file !== undefined && !evalFlag && (PATHISH.test(file) || /\.[A-Za-z0-9]{1,5}$/.test(file))) return localForm(prog)
  }
  return null
}

function fromLine(line: string, depth: number, launcher: string): LaunchForm {
  const verdict = fetchVerdict(line)
  if (verdict === 'runs') return { form: 'installer', pin: 'runs-fetched', launcher, reason: 'downloads a script and runs whatever the address serves now' }
  if (verdict === 'unknown') return { form: 'installer', pin: 'unknown', launcher, reason: 'downloads something and hands it to a wrapper with an option we do not read: not judged' }
  // Pipes, command substitution, `&&`, redirects: more than one thing runs, so it is not one launch.
  const compound = /[|;&<>`\n]|\$\(/.test(line)
  const words = compound ? null : splitWords(line)
  if (!words || depth > 3) return { form: 'inner-shell', pin: 'opaque', launcher, reason: 'a shell line that is not one plain launch: not judged' }
  const inner = fromWords(words, depth)
  if (!inner) return { form: 'inner-shell', pin: 'opaque', launcher, reason: 'a shell line we do not recognize as a package launch' }
  return inner
}

/**
 * Classify what a server (command + args) launches. A launch we do not recognize is `unknown`, never null: for a tool server
 * silence would read as "nothing to say". Null only for an empty command. A one-string command (`"npx -y pkg"`) is split first.
 */
export function classifyLaunch(command: string, args: readonly string[] = []): LaunchForm | null {
  const c = command.trim()
  if (c === '') return null
  // A path with spaces (`C:\Program Files\nodejs\npx`) is one command; anything else with blanks is a whole launch line.
  const words = /\s/.test(c) && !/^(?:[A-Za-z]:[\\/]|\/)/.test(c) ? splitWords(c) : [c]
  if (!words) return { form: 'inner-shell', pin: 'opaque', launcher: 'command', reason: 'a command line with an open quote: not judged' }
  const all = [...words, ...args]
  // A shell program given the whole line as one `-c` argument, or a one-string command holding a pipe.
  if (args.length === 0 && /[|`]|\$\(|<\(|&&|;/.test(c)) return fromLine(c, 0, 'shell')
  return fromWords(all, 0) ?? { form: 'other-program', pin: 'unknown', launcher: baseName(all[0] ?? c) || 'command', reason: 'a program we do not recognize as a package launch: not judged' }
}

/** A whole shell line (a hook command): the same rules, with fetch-and-run and compound lines handled. null = nothing to say. */
export function classifyShellLine(line: string): LaunchForm | null {
  const l = line.trim()
  if (l === '') return null
  const f = fromLine(l, 0, 'shell')
  // A compound line that is not a fetch-and-run is plain shell: nothing to say about versions.
  return f.pin === 'opaque' && f.form === 'inner-shell' && !/^(?:sh|bash|zsh|dash|ksh|fish|cmd)\b/.test(l) ? null : f
}

// ---- Typed-in versus referenced values -------------------------------------------------------------------------------

export type EnvValueClass = 'typed-in' | 'referenced' | 'empty' | 'plain'

// The default after `:-` is capped (256 characters): without a cap, a long run of `${A:-` with no closing brace is scanned to the end
// of the value once per start (quadratic). A default longer than the cap is not read as a reference, so the value counts as typed in.
const REFERENCE = /\$\{[A-Za-z_][A-Za-z0-9_]*(?::?[-=?+][^}]{0,256})?\}|\$[A-Za-z_][A-Za-z0-9_]*|%[A-Za-z_][A-Za-z0-9_]*%|\{env:[A-Za-z_][A-Za-z0-9_]*\}|\$\{input:[A-Za-z0-9_.-]+\}/g
const SCHEME_WORDS = /^(?:bearer|basic|token|apikey|api-key)?[\s:=,"'-]*$/i

/**
 * Is an env or header value a secret typed straight into the file, or a reference to a variable?
 * The name decides whether the value is a secret at all (`GITHUB_TOKEN`, `Authorization`); a value of a known secret shape counts
 * as typed in whatever its name is. A reference with a literal default (`${X:-abc}`) counts as typed in. The value is never returned.
 */
export function classifyEnvValue(name: string, value: string): EnvValueClass {
  if (value.trim() === '') return 'empty'
  const secretName = SECRET_KEY.test(name) || /^authorization$/i.test(name)
  const shapeLooksSecret = scrubSecretShapes(value) !== value
  const refs = value.match(REFERENCE) ?? []
  const hasDefault = refs.some((r) => /^\$\{[^}]*:?[-=][^}]+\}$/.test(r))
  const remainder = value.replace(REFERENCE, '')
  const onlyReferences = refs.length > 0 && SCHEME_WORDS.test(remainder) && !hasDefault
  if (onlyReferences) return 'referenced'
  if (shapeLooksSecret) return 'typed-in'
  if (!secretName) return 'plain'
  return 'typed-in'
}

// ---- Remote server addresses -----------------------------------------------------------------------------------------

export type HostClass = 'public-name' | 'local' | 'private-network' | 'raw-ip' | 'internal-name' | 'set-at-run-time' | 'unreadable'

export interface RemoteTarget {
  hostClass: HostClass
  /** Plain http or ws to a host that is not this machine. */
  plaintext: boolean
  /** The host name only (never a user part, path or query); absent when set at run time or unreadable. */
  host?: string
}

/** Numeric host spellings an address parser accepts besides dotted decimal (`0177.0.0.1`, `0x7f.1`, `2130706433`): the dotted form. */
function looseIpv4(h: string): string | null {
  const parts = h.split('.')
  if (parts.length > 4 || !parts.every((p) => /^(?:0x[0-9a-f]+|0[0-7]*|[1-9][0-9]*)$/i.test(p))) return null
  const n = parts.map((p) => (/^0x/i.test(p) ? parseInt(p, 16) : /^0[0-7]+$/.test(p) ? parseInt(p, 8) : Number(p)))
  const last = n[n.length - 1]
  if (n.slice(0, -1).some((x) => x > 255) || last >= 256 ** (5 - n.length)) return null
  const bytes = [...n.slice(0, -1)]
  for (let k = 4 - bytes.length - 1; k >= 0; k--) bytes.push(Math.floor(last / 256 ** k) % 256)
  return bytes.join('.')
}

/** `::ffff:a.b.c.d` or `::ffff:xxxx:xxxx` (an IPv4 address inside IPv6): the dotted IPv4 form. */
function mappedIpv4(h: string): string | null {
  const m = /^(?:0:0:0:0:0:|::)ffff:(.+)$/i.exec(h)
  if (!m) return null
  const g = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(m[1])
  if (!g) return m[1]
  const [x, y] = [parseInt(g[1], 16), parseInt(g[2], 16)]
  return [x >> 8, x & 255, y >> 8, y & 255].join('.')
}

function ipv4Class(raw: string): HostClass | null {
  const h = looseIpv4(raw) ?? raw
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h)
  if (!m) return null
  const [a, b] = [Number(m[1]), Number(m[2])]
  if (a === 127) return 'local'
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127)) return 'private-network'
  return 'raw-ip'
}

/** Remote servers are never "fixed": this only says what kind of address it is. Never prints the URL. */
export function classifyRemoteUrl(url: string): RemoteTarget {
  const m = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)/i.exec(url.trim())
  if (!m) return { hostClass: 'unreadable', plaintext: false }
  const scheme = m[1].toLowerCase()
  let hostPort = m[2].slice(m[2].lastIndexOf('@') + 1)
  if (/\$|%|\{/.test(hostPort)) return { hostClass: 'set-at-run-time', plaintext: false }
  let host: string
  if (hostPort.startsWith('[')) host = hostPort.slice(1, hostPort.indexOf(']')).toLowerCase()
  else {
    hostPort = hostPort.replace(/:\d*$/, '')
    host = hostPort.toLowerCase().replace(/\.$/, '')
  }
  if (host === '') return { hostClass: 'unreadable', plaintext: false }
  let hostClass: HostClass
  if (host.includes(':')) {
    const mapped = mappedIpv4(host)
    hostClass = mapped !== null ? ipv4Class(mapped) ?? 'raw-ip' : host === '::1' ? 'local' : /^f[cd]/.test(host) || /^fe[89ab]/.test(host) ? 'private-network' : 'raw-ip'
  } else {
    const v4 = ipv4Class(host)
    if (v4) hostClass = v4
    else if (host === 'localhost' || host.endsWith('.localhost')) hostClass = 'local'
    else if (!host.includes('.')) hostClass = 'internal-name'
    else hostClass = 'public-name'
  }
  return { hostClass, plaintext: (scheme === 'http' || scheme === 'ws') && hostClass !== 'local', host }
}
