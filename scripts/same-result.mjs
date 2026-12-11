#!/usr/bin/env node
// Same-result check: scan one pinned public repo N times with the Free rules and require every run to print the
// same findings and verdict once the per-run fields (time, run id, elapsed time, run bookkeeping) are left out.
//
//   node scripts/same-result.mjs count  --repos <file>
//   node scripts/same-result.mjs run    --repos <file> --index <n> --cli <dist/cli.js> [--runs 10]
//   node scripts/same-result.mjs run    --dir <folder> --cli <dist/cli.js> [--runs 10]      (local check of one folder)
//
// <file>: one `<https git url> <40-hex commit>` per line; blank lines and `#` comments are ignored.
// Free rules only: the scan runs with --general, no account, no key. Exit 0 = identical, 1 = differs, 2 = could not run.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const VOLATILE = ['timestamp', 'runId', 'elapsedMs', 'sinceLastRun', 'verified', 'scanIdReused', 'scanIdReusedReason', 'report', 'agentAction', 'nextSteps']

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`)
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}

function readRepos(file) {
  return readFileSync(file, 'utf8')
    .split('\n')
    .map((l) => l.replace(/#.*/, '').trim())
    .filter(Boolean)
    .map((l) => {
      const [url, sha, ...rest] = l.split(/\s+/)
      if (!/^https:\/\/[A-Za-z0-9._/-]+$/.test(url ?? '') || !/^[0-9a-f]{40}$/.test(sha ?? '') || rest.length > 0) throw new Error(`bad line in ${file}: "${l}"`)
      return { url, sha }
    })
}

function normalise(raw) {
  const j = JSON.parse(raw)
  for (const k of VOLATILE) delete j[k]
  // The upgrade line is shown once per machine, so the first scan and the later ones differ by design: not a finding, not a verdict.
  if (j.plan && typeof j.plan === 'object') delete j.plan.recommendation
  return JSON.stringify(j)
}

function scanOnce(cli, dir, home) {
  rmSync(join(dir, '.shipguard'), { recursive: true, force: true })
  let out
  try {
    out = execFileSync('node', [cli, 'scan', dir, '--json', '--general'], {
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
      env: { ...process.env, HOME: home, SHIPGUARD_TELEMETRY: '0', DO_NOT_TRACK: '1' },
      stdio: ['ignore', 'pipe', 'inherit'],
    })
  } catch (err) {
    // A scan exits 0 even when it blocks; anything else is a failed run, never skipped.
    throw new Error(`scan failed (exit ${err.status}): ${String(err.message).split('\n')[0]}`)
  }
  return createHash('sha256').update(normalise(out)).digest('hex')
}

function check(cli, dir, runs) {
  const home = mkdtempSync(join(tmpdir(), 'same-result-home-'))
  try {
    const hashes = []
    for (let i = 0; i < runs; i++) hashes.push(scanOnce(cli, dir, home))
    const distinct = new Set(hashes)
    return { identical: distinct.size === 1, runs, distinct: distinct.size, hash: hashes[0] }
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}

function main() {
  const mode = process.argv[2]
  try {
    if (mode === 'count') {
      console.log(readRepos(arg('repos')).length)
      return 0
    }
    if (mode !== 'run') throw new Error('usage: same-result.mjs count|run ...')
    const cli = resolve(arg('cli', 'packages/cli/dist/cli.js'))
    const runs = Number.parseInt(arg('runs', '10'), 10)
    if (!Number.isInteger(runs) || runs < 2) throw new Error('--runs must be an integer of at least 2')
    let dir = arg('dir')
    let label = dir
    let tmp
    if (!dir) {
      const repo = readRepos(arg('repos'))[Number.parseInt(arg('index'), 10)]
      if (!repo) throw new Error('--index is outside the repo list')
      tmp = mkdtempSync(join(tmpdir(), 'same-result-repo-'))
      dir = join(tmp, 'repo')
      label = `${repo.url}@${repo.sha.slice(0, 8)}`
      execFileSync('git', ['init', '-q', dir], { stdio: 'inherit' })
      execFileSync('git', ['-C', dir, 'fetch', '-q', '--depth', '1', repo.url, repo.sha], { stdio: 'inherit' })
      execFileSync('git', ['-C', dir, 'checkout', '-q', 'FETCH_HEAD'], { stdio: 'inherit' })
    }
    try {
      const r = check(cli, dir, runs)
      console.log(`SAME-RESULT|${r.identical ? 'PASS' : 'FAIL'}|${label}|runs=${r.runs}|distinct=${r.distinct}|${r.hash.slice(0, 12)}`)
      return r.identical ? 0 : 1
    } finally {
      if (tmp) rmSync(tmp, { recursive: true, force: true })
    }
  } catch (err) {
    console.error(`SAME-RESULT|ERROR|${err instanceof Error ? err.message : err}`)
    return 2
  }
}

process.exit(main())
