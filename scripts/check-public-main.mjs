#!/usr/bin/env node
// check-public-main.mjs - public main is live to plugin users and README readers (plan MF5).
//
//   check-public-main.mjs diff --base <sha> --head <sha> [--head-ref <branch>] [--base-ref <branch>]
//       CI check for a pull request, keyed on the base and head BRANCH (plan 1.1; CI runs the base branch's copy of
//       this script, so a PR cannot edit its own guard; --head-ref is empty for a fork).
//       Base main: a PR that touches plugins/**, .claude-plugin/**, .cursor-plugin/**, the root README.md or a version
//       pin line fails unless it is one of two kinds:
//       - a release PR: head next/<version> AND it bumps "version" in packages/cli/package.json to <version> (a
//         version bump from any other head fails). It may not move a plugin pin (hook PIN, SKILL.md, README, the test
//         constant in agent-plugins.test.ts): every plugin pin after the PR must already be a pin on the base, because
//         the plugin hook runs `npx` on its pin and a pin ahead of npm blocks every plugin user's push.
//       - a pins PR: head pins/<version>; every changed file and line is a pin line, only the version differs, every
//         new pin is <version>, and `npm view` finds it. Offline or any npm error = fail closed.
//       Base next/<version> (the stop branch): the stop rules. Plugin, README and listing files may change, but no
//       version bump and no plugin pin moves. Any other base is not guarded (a NOTE).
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
// Where a plugin pin lives: the plugin folders and the test constant that must equal the hook PIN.
const PIN_PLACES = [...PLUGIN_DIRS, 'packages/cli/tests/plugins/agent-plugins.test.ts']
const SEMVER_STABLE = '[0-9]+\\.[0-9]+\\.[0-9]+'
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
  console.error(`check-public-main: ${msg}\nusage: check-public-main.mjs diff --base <sha> --head <sha> [--head-ref B] [--base-ref B] | pins [--require-npm]`)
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
  args.push('--', ...PIN_PLACES)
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

function diffMode(baseArg, headArg, headRef = '', baseRef = 'main') {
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
  const bumps = versionAt(base) !== versionAt(headArg)
  const movedPins = () => {
    const basePins = new Set(pluginPins(base).map((p) => p.version))
    return pluginPins(headArg).filter((p) => !basePins.has(p.version))
  }
  const movedMsg = (m) => m.map((p) => `${p.file} -> ${p.version}`).join(', ')

  // PRs into a stop branch next/<version> follow the stop rules: the plugin, README and listing files collect there,
  // but no version bump and no plugin pin moves (they move in the release PR / pins PR).
  if (baseRef.startsWith('next/')) {
    if (bumps) fail(`a PR into ${baseRef} changes the version in ${VERSION_FILE}; the version moves only in the release PR from ${baseRef} to main.`)
    const moved = movedPins()
    if (moved.length) fail(`a PR into ${baseRef} moves plugin pins: ${movedMsg(moved)}.\nPins move only in a pins PR (pins/<version>) after npm has the version.`)
    console.log(`check-public-main: OK: PR into ${baseRef} (stop rules): no version bump, no plugin pin moved`)
    return
  }
  if (baseRef !== 'main') {
    console.log(`check-public-main: NOTE: base branch ${baseRef} is not guarded (only main and next/<version> are)`)
    return
  }

  const changed = files.map((file) => {
    const lines = git('diff', '-U0', '--no-color', '--no-renames', base, headArg, '--', file).split('\n')
    const added = lines.filter((l) => l.startsWith('+') && !l.startsWith('+++')).map((l) => l.slice(1))
    const removed = lines.filter((l) => l.startsWith('-') && !l.startsWith('---')).map((l) => l.slice(1))
    return { file, added, removed }
  })
  const pinFiles = changed.filter((c) => !NOT_PIN_FILES(c.file) && [...c.added, ...c.removed].some(pinsOf))
  const touched = new Set([...files.filter(isProtected), ...pinFiles.map((c) => c.file)])
  const stable = new RegExp(`^${SEMVER_STABLE}$`)

  // Release PR: head next/<version> AND it bumps packages/cli/package.json to exactly <version>.
  const rel = /^next\/(.+)$/.exec(headRef)
  if (rel && stable.test(rel[1])) {
    if (!bumps || versionAt(headArg) !== rel[1]) fail(`a release PR from ${headRef} must bump ${VERSION_FILE} to ${rel[1]} (it is ${versionAt(headArg)}).`)
    const moved = movedPins()
    if (moved.length) {
      fail(`release PR moves plugin pins: ${movedMsg(moved)}.\nThe plugin hook, SKILL.md and test-constant pins move only in a separate pins PR after npm has the version and the clean install passed.`)
    }
    console.log(`check-public-main: OK: release PR ${headRef} (version ${rel[1]}), no plugin pin moved`)
    return
  }
  if (bumps) {
    fail(`only a release PR (head branch next/<version>) changes the version in ${VERSION_FILE}; this PR's head is '${headRef || '(unknown or from a fork)'}'.`)
  }

  // Pins PR: head pins/<version>; every changed file is a pin file, every changed line a pin line, only the version differs.
  const pr = /^pins\/(.+)$/.exec(headRef)
  if (pr && stable.test(pr[1])) {
    const bad = changed.filter((c) => {
      const lines = [...c.added, ...c.removed]
      const sameShape = c.added.length === c.removed.length && c.added.every((a, i) => normalise(a) === normalise(c.removed[i]))
      return NOT_PIN_FILES(c.file) || lines.length === 0 || !lines.every(pinsOf) || !sameShape
    })
    if (bad.length) fail(`a pins PR (${headRef}) may change only pin lines, and only the version in them: ${bad.map((c) => c.file).join(', ')}.`)
    const added = changed.flatMap((c) => c.added.flatMap((l) => PIN_SRC.flatMap((p) => [...l.matchAll(new RegExp(p, 'g'))].map((m) => m[1]))))
    const wrong = [...new Set(added)].filter((v) => v !== pr[1])
    if (wrong.length) fail(`a pins PR from ${headRef} moves a pin to ${wrong.sort().join(', ')}; every new pin must be ${pr[1]}.`)
    checkNpm(added, 'pins PR moves a pin to')
    const heads = [...new Set(pluginPins(headArg).map((p) => p.version))]
    if (heads.length > 1) fail(`plugin pins disagree after this PR: ${heads.sort().join(', ')}`)
    console.log(`check-public-main: OK: pins PR ${headRef} (${changed.length} files), every new pin exists on npm`)
    return
  }

  if (touched.size === 0) {
    console.log('check-public-main: OK: no public-main file and no pin line touched')
    return
  }
  fail(
    `a PR to main from '${headRef || '(unknown or from a fork)'}' touches public-main files: ${[...touched].sort().join(', ')}.\n` +
      'plugins/**, .claude-plugin/**, .cursor-plugin/**, the root README.md and version pin lines reach main only in a release PR (head next/<version>) ' +
      'or a pins PR (head pins/<version>). Target the stop branch next/<version> instead.',
  )
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [mode, ...rest] = process.argv.slice(2)
  const opt = (name) => {
    const i = rest.indexOf(name)
    return i >= 0 ? rest[i + 1] : undefined
  }
  if (mode === 'diff') diffMode(opt('--base'), opt('--head'), opt('--head-ref') ?? '', opt('--base-ref') ?? 'main')
  else if (mode === 'pins') pinsMode(rest.includes('--require-npm'))
  else usage(`unknown mode: ${mode ?? '(none)'}`)
}
