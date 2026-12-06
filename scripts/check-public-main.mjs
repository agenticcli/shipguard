#!/usr/bin/env node
// check-public-main.mjs - public main is live to plugin users and README readers (plan MF5).
//
//   check-public-main.mjs diff --base <sha> --head <sha>
//       CI check for a pull request. Fails a PR that is not a release PR and touches plugins/**, .claude-plugin/**,
//       .cursor-plugin/**, the root README.md or a version pin line. Two kinds of PR may touch them:
//       - a release PR (it changes "version" in packages/cli/package.json). It may not move a plugin pin: every
//         plugin pin after the PR must already be a pin on the base (the plugin pin moves in a separate pins PR,
//         after npm has the version, so the plugin hook never runs `npx` on a version that is not published).
//       - a pins PR: every changed line of every changed file is a pin line and only the version differs, and every
//         pin it adds must exist on npm (`npm view`). Offline or any npm error = fail closed.
//   check-public-main.mjs pins [--require-npm]
//       The plugin pins in the working tree must be one single version. With --require-npm that version must exist
//       on npm. Used by scripts/release-gate.sh (G14).
//
// Exit 0 pass, 1 fail, 2 bad usage, 3 npm could not be reached (pins mode only; diff mode turns it into a fail).
// Needs git and node. `npm view` is the only network call. Never writes anything.
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const PKG = '@agenticcli/shipguard'
const SEMVER = '[0-9]+\\.[0-9]+\\.[0-9]+(?:-[0-9A-Za-z]+(?:\\.[0-9A-Za-z]+)*)?'
// The pin shapes scripts/release-facts.sh knows, plus the plugin hook's PIN='@agenticcli/shipguard@X'.
const PIN_SRC = [
  `${PKG}@(${SEMVER})`,
  `--branch v(${SEMVER})`,
  `rebuild-verify\\.sh (${SEMVER})`,
  `agenticcli-shipguard-(${SEMVER})\\.tgz`,
]
const PLUGIN_DIRS = ['plugins', '.claude-plugin', '.cursor-plugin']
const VERSION_FILE = 'packages/cli/package.json'
// Release notes talk about versions; they are not pin lines.
const NOT_PIN_FILES = (f) => f === 'packages/cli/CHANGELOG.md' || f.startsWith('packages/cli/changes/')
const isProtected = (f) =>
  f === 'README.md' || PLUGIN_DIRS.some((d) => f === d || f.startsWith(`${d}/`))

const fail = (msg) => {
  console.error(`check-public-main: FAIL: ${msg}`)
  if (process.env.GITHUB_ACTIONS) console.log(`::error::check-public-main: ${msg.split('\n')[0]}`)
  process.exit(1)
}
const usage = (msg) => {
  console.error(`check-public-main: ${msg}\nusage: check-public-main.mjs diff --base <sha> --head <sha> | pins [--require-npm]`)
  process.exit(2)
}
const git = (...args) => execFileSync('git', args, { encoding: 'utf-8', maxBuffer: 64 * 1024 * 1024 })

const pinsOf = (line) => PIN_SRC.some((p) => new RegExp(p).test(line))
// Same line with every version replaced: two pin lines that differ only in the version are equal.
const normalise = (line) => line.replace(new RegExp(SEMVER, 'g'), 'V')

/** npm answer for one version: 'found' | 'missing' | 'unreachable' (never a guess). */
function npmHas(version) {
  const r = spawnSync('npm', ['view', `${PKG}@${version}`, 'version', '--fetch-retries=1', '--fetch-timeout=15000'], {
    encoding: 'utf-8',
    timeout: 60000,
  })
  if (r.error || r.status === null) return 'unreachable'
  if ((r.stdout ?? '').trim() === version) return 'found'
  if (r.status === 0 || /E404|No match found|not in this registry/i.test(r.stderr ?? '')) return 'missing'
  return 'unreachable'
}

/** [{file, version}] for every plugin pin at <ref> (a commit) or in the working tree (ref = ''). */
function pluginPins(ref) {
  // -o -z prints "<file>\0<match>\n" ("<ref>:<file>" when a commit is searched).
  const args = ['grep', '-I', '-z', '-o', '--no-color', '-E', '-e', `${PKG}@[0-9]+\\.[0-9]+\\.[0-9]+(-[0-9A-Za-z.]+)?`]
  if (ref) args.push(ref)
  args.push('--', ...PLUGIN_DIRS)
  const r = spawnSync('git', args, { encoding: 'utf-8', maxBuffer: 64 * 1024 * 1024 })
  if (r.status === 1) return [] // git grep: no match
  if (r.status !== 0) fail(`git grep failed: ${r.stderr}`)
  const out = []
  for (const rec of r.stdout.split('\n')) {
    if (!rec) continue
    const [file, match] = rec.split('\0')
    const m = new RegExp(`${PKG}@(${SEMVER})`).exec(match ?? '')
    if (m) out.push({ file: ref ? file.slice(ref.length + 1) : file, version: m[1] })
  }
  return out
}

function checkNpm(versions, label) {
  for (const v of [...new Set(versions)].sort()) {
    const a = npmHas(v)
    if (a === 'missing') fail(`${label} ${PKG}@${v}, but npm has no such version. A pin moves only in a separate pins PR after npm shows the version.`)
    if (a === 'unreachable') fail(`${label} ${PKG}@${v}, and npm could not be reached to prove the version exists (offline fails closed). Run the check again with network.`)
  }
}

function pinsMode(requireNpm) {
  const pins = pluginPins('')
  const versions = [...new Set(pins.map((p) => p.version))]
  if (versions.length > 1) {
    fail(`plugin pins disagree: ${versions.sort().join(', ')} (${pins.map((p) => `${p.file}=${p.version}`).join('; ')}). Hook, SKILL.md and README pins move together.`)
  }
  if (requireNpm && versions.length) {
    const a = npmHas(versions[0])
    if (a === 'missing') fail(`plugin pin ${PKG}@${versions[0]} is not on npm. A pin moves only in a separate pins PR after npm shows the version.`)
    if (a === 'unreachable') {
      console.error(`check-public-main: npm could not be reached to check the plugin pin ${versions[0]}`)
      process.exit(3)
    }
  }
  console.log(`check-public-main: OK: ${versions.length ? `plugin pins agree on ${versions[0]} (${pins.length} places)` : 'no plugin pins'}${requireNpm && versions.length ? ', npm has it' : ''}`)
}

function diffMode(baseArg, headArg) {
  const sha = /^[0-9a-f]{40}$/
  if (!sha.test(baseArg ?? '') || !sha.test(headArg ?? '')) usage('--base and --head must be 40 lowercase hex characters')
  let base
  try {
    base = git('merge-base', baseArg, headArg).trim()
  } catch (e) {
    fail(`no merge base for ${baseArg} and ${headArg}: ${e.message}`)
  }
  const files = git('diff', '--name-only', '-z', '--no-renames', base, headArg).split('\0').filter(Boolean)
  const versionAt = (ref) => {
    try {
      return JSON.parse(git('show', `${ref}:${VERSION_FILE}`)).version
    } catch (e) {
      return fail(`cannot read ${VERSION_FILE} at ${ref}: ${e.message}`)
    }
  }
  const release = versionAt(base) !== versionAt(headArg)

  const changed = files.map((file) => {
    const lines = git('diff', '-U0', '--no-color', '--no-renames', base, headArg, '--', file).split('\n')
    const added = lines.filter((l) => l.startsWith('+') && !l.startsWith('+++')).map((l) => l.slice(1))
    const removed = lines.filter((l) => l.startsWith('-') && !l.startsWith('---')).map((l) => l.slice(1))
    return { file, added, removed }
  })
  const pinFiles = changed.filter((c) => !NOT_PIN_FILES(c.file) && [...c.added, ...c.removed].some(pinsOf))
  const touched = new Set([...files.filter(isProtected), ...pinFiles.map((c) => c.file)])

  if (release) {
    const basePins = new Set(pluginPins(base).map((p) => p.version))
    const moved = pluginPins(headArg).filter((p) => !basePins.has(p.version))
    if (moved.length) {
      fail(`release PR moves plugin pins: ${moved.map((p) => `${p.file} -> ${p.version}`).join(', ')}.\nThe plugin hook and SKILL.md pins move only in a separate pins PR after npm has the version and the clean install passed.`)
    }
    console.log(`check-public-main: OK: release PR (version ${versionAt(headArg)}), no plugin pin moved`)
    return
  }
  if (touched.size === 0) {
    console.log('check-public-main: OK: no public-main file and no pin line touched')
    return
  }
  // Not a release PR: only a pins PR may touch them.
  const notPin = changed.filter((c) => touched.has(c.file)).filter((c) => {
    const lines = [...c.added, ...c.removed]
    const sameShape = c.added.length === c.removed.length && c.added.every((a, i) => normalise(a) === normalise(c.removed[i]))
    return lines.length === 0 || !lines.every(pinsOf) || !sameShape
  })
  const touchedNames = [...touched].sort()
  if (notPin.length) {
    fail(
      `a PR that is not a release PR touches public-main files: ${notPin.map((c) => c.file).join(', ')}.\n` +
        'plugins/**, .claude-plugin/**, .cursor-plugin/**, the root README.md and version pin lines change only in a stop\'s release PR (collect the work on branch `next`), ' +
        'or in a pins PR where every changed line is a pin line and only the version differs.',
    )
  }
  const added = changed.filter((c) => touched.has(c.file)).flatMap((c) => c.added.flatMap((l) => PIN_SRC.flatMap((p) => [...l.matchAll(new RegExp(p, 'g'))].map((m) => m[1]))))
  checkNpm(added, 'pins PR moves a pin to')
  const heads = [...new Set(pluginPins(headArg).map((p) => p.version))]
  if (heads.length > 1) fail(`plugin pins disagree after this PR: ${heads.sort().join(', ')}`)
  console.log(`check-public-main: OK: pins PR (${touchedNames.length} files), every new pin exists on npm`)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [mode, ...rest] = process.argv.slice(2)
  const opt = (name) => {
    const i = rest.indexOf(name)
    return i >= 0 ? rest[i + 1] : undefined
  }
  if (mode === 'diff') diffMode(opt('--base'), opt('--head'))
  else if (mode === 'pins') pinsMode(rest.includes('--require-npm'))
  else usage(`unknown mode: ${mode ?? '(none)'}`)
}
