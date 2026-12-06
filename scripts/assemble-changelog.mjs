#!/usr/bin/env node
// assemble-changelog.mjs - build one CHANGELOG entry from the fragments in packages/cli/changes/ (plan WP-06).
//
//   assemble-changelog.mjs --version X.Y.Z --date YYYY-MM-DD [--write] [--consume] [--root DIR]
//       Prints the entry ("## X.Y.Z - YYYY-MM-DD" + every fragment's bullets, fragments in file name order).
//       --write    puts the entry above the top "## " heading of packages/cli/CHANGELOG.md (atomic).
//       --consume  (needs --write) deletes the fragments after the write succeeded.
//   assemble-changelog.mjs --check-consumed [--root DIR]
//       Exit 1 when a fragment is still waiting in packages/cli/changes/ (used by scripts/release-gate.sh, G13).
//
// A fragment is packages/cli/changes/<module>.md: bullet lines ("- ..."), indented continuation lines and blank
// lines only. README.md in that folder is the how-to and is never a fragment. Fails closed: no fragment, a line that
// is not a bullet, a bad version or date, a version already in the CHANGELOG, a symlink = exit 1, nothing written.
// Needs node only. Module PRs add a fragment and never touch version, CHANGELOG or pins; the release PR runs this.
import { existsSync, lstatSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const die = (msg, code = 1) => {
  console.error(`assemble-changelog: FAIL: ${msg}`)
  process.exit(code)
}

const argv = process.argv.slice(2)
const flag = (n) => argv.includes(n)
const opt = (n) => {
  const i = argv.indexOf(n)
  return i >= 0 ? argv[i + 1] : undefined
}
const known = new Set(['--version', '--date', '--write', '--consume', '--root', '--check-consumed'])
for (const a of argv.filter((x) => x.startsWith('--'))) if (!known.has(a)) die(`unknown argument: ${a}`, 2)

const root = resolve(opt('--root') ?? join(dirname(fileURLToPath(import.meta.url)), '..'))
const dir = join(root, 'packages', 'cli', 'changes')
const changelog = join(root, 'packages', 'cli', 'CHANGELOG.md')

function fragments() {
  if (!existsSync(dir)) return []
  const out = []
  for (const name of readdirSync(dir).sort()) {
    if (name === 'README.md') continue
    const p = join(dir, name)
    const st = lstatSync(p)
    if (st.isSymbolicLink() || !st.isFile()) die(`${name} in packages/cli/changes is not a plain file`)
    if (!/^[a-z0-9][a-z0-9._-]*\.md$/.test(name)) die(`fragment name '${name}' must be <module>.md (lowercase letters, digits, . _ -)`)
    out.push({ name, path: p })
  }
  return out
}

if (flag('--check-consumed')) {
  const left = fragments()
  if (left.length) die(`${left.length} change fragment(s) not assembled into CHANGELOG.md: ${left.map((f) => f.name).join(', ')}`)
  console.log('assemble-changelog: OK: no change fragment waiting')
  process.exit(0)
}

const version = opt('--version') ?? ''
const date = opt('--date') ?? ''
if (!/^[0-9]+\.[0-9]+\.[0-9]+$/.test(version)) die('--version X.Y.Z is required (stable version, no v)', 2)
if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) die('--date YYYY-MM-DD is required', 2)
const t = new Date(`${date}T00:00:00Z`)
if (Number.isNaN(t.getTime()) || t.toISOString().slice(0, 10) !== date) die(`date '${date}' is not a real calendar date`)
if (t.getTime() > Date.now() + 36 * 3600 * 1000) die(`date '${date}' is in the future`)
if (flag('--consume') && !flag('--write')) die('--consume needs --write', 2)

const frags = fragments()
if (frags.length === 0) die('no change fragment in packages/cli/changes/ (a release with nothing to say is not assembled)')
const bullets = []
for (const f of frags) {
  const lines = readFileSync(f.path, 'utf-8').split('\n')
  let n = 0
  lines.forEach((line, i) => {
    if (line.trim() === '') return
    if (line.startsWith('- ')) n++
    else if (!(n > 0 && /^\s+\S/.test(line))) die(`${f.name}:${i + 1} is not a bullet ("- ...") or an indented continuation line`)
    bullets.push(line.trimEnd())
  })
  if (n === 0) die(`${f.name} has no bullet line`)
}
const entry = `## ${version} - ${date}\n\n${bullets.join('\n')}\n`

if (!flag('--write')) {
  process.stdout.write(entry)
  process.exit(0)
}

if (!existsSync(changelog)) die(`missing ${changelog}`)
const text = readFileSync(changelog, 'utf-8')
if (new RegExp(`^## ${version.replace(/\./g, '\\.')}( |$)`, 'm').test(text)) die(`CHANGELOG.md already has an entry for ${version}`)
const at = text.search(/^## /m)
if (at < 0) die('CHANGELOG.md has no "## " entry to put the new one above')
const tmp = `${changelog}.tmp-${process.pid}`
writeFileSync(tmp, `${text.slice(0, at)}${entry}\n${text.slice(at)}`)
renameSync(tmp, changelog)
if (flag('--consume')) for (const f of frags) unlinkSync(f.path)
console.error(`assemble-changelog: wrote ${version} (${bullets.filter((b) => b.startsWith('- ')).length} bullets from ${frags.length} fragment(s))${flag('--consume') ? ', fragments removed' : ''}`)
