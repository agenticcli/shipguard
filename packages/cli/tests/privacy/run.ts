/**
 * Runs the built CLI for the privacy gate and gathers every channel it can write to: stdout, stderr, the files under
 * `.shipguard/` of the project and the files under the home folder it was given.
 */
import { execFile } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { cliPath } from '../helpers/cli-fixture.js'
import { spawnNode } from '../helpers/spawn-cli.js'
import { findLeaks, type Leak, type SecretSeed } from './seeds.js'

const homes: string[] = []
export function cleanupPrivacyHomes(): void {
  for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true })
}

export function mkHome(): string {
  const h = mkdtempSync(join(tmpdir(), 'sg-privacy-home-'))
  homes.push(h)
  // The first-run marker is present so the first command is not the one that writes the usage notice.
  mkdirSync(join(h, '.config', 'shipguard'), { recursive: true })
  return h
}

export interface Channel {
  name: string
  text: string
  /** The file holds NUL bytes (a database): only the seeded payloads as written are looked for. */
  binary: boolean
}

/** Every regular file below `root` (not following links), as `<label>:<relative path>` channels. */
export function filesBelow(root: string, label: string, skip: (rel: string) => boolean = () => false): Channel[] {
  const out: Channel[] = []
  const walk = (dir: string): void => {
    let names: string[]
    try { names = readdirSync(dir) } catch { return }
    for (const n of names) {
      const p = join(dir, n)
      const rel = relative(root, p)
      if (skip(rel)) continue
      const st = lstatSync(p)
      if (st.isDirectory()) walk(p)
      else if (st.isFile() && st.size < 8_000_000) {
        const buf = readFileSync(p)
        out.push({ name: `${label}:${rel}`, text: buf.toString('utf8'), binary: buf.includes(0) })
      }
    }
  }
  if (existsSync(root)) walk(root)
  return out
}

/** Env of a CLI run: nothing from the test process but PATH; no colour; telemetry as asked. */
export function cliEnv(home: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return { PATH: process.env.PATH, HOME: home, NO_COLOR: '1', FORCE_COLOR: '0', TERM: 'dumb', SHIPGUARD_TELEMETRY: '0', DO_NOT_TRACK: '1', ...extra }
}

export interface Ran {
  code: number
  stdout: string
  stderr: string
}

export async function runCli(args: string[], opts: { cwd: string; home: string; env?: NodeJS.ProcessEnv; timeoutMs?: number }): Promise<Ran> {
  const r = await spawnNode(cliPath(), args, { cwd: opts.cwd, env: cliEnv(opts.home, opts.env), timeoutMs: opts.timeoutMs ?? 60_000 })
  return { code: r.code, stdout: r.stdout, stderr: r.stderr }
}

/** A `shipguard` program on PATH that runs the built CLI (what an installed hook finds). */
export function mkShimBin(): string {
  const dir = mkdtempSync(join(tmpdir(), 'sg-privacy-bin-'))
  homes.push(dir)
  const file = join(dir, 'shipguard')
  writeFileSync(file, `#!/bin/sh\nexec "${process.execPath}" "${cliPath()}" "$@"\n`)
  chmodSync(file, 0o755)
  return dir
}

/** The leaks of a run's stdout and stderr, named `<label>:stdout` and `<label>:stderr`. */
export function leaksOfRun(label: string, ran: Ran, opts: { secrets?: SecretSeed[]; extraForbidden?: Array<{ name: string; value: string }> } = {}): Leak[] {
  return [...findLeaks(`${label}:stdout`, ran.stdout, opts), ...findLeaks(`${label}:stderr`, ran.stderr, opts)]
}

/** The leaks of a set of file channels. */
export function leaksOfFiles(files: Channel[], opts: { secrets?: SecretSeed[]; extraForbidden?: Array<{ name: string; value: string }> } = {}): Leak[] {
  return files.flatMap((f) => findLeaks(f.name, f.text, { ...opts, binary: f.binary }))
}

export interface Spawned {
  code: number
  stdout: string
  stderr: string
}

/** Run any program (git, a hook script) and collect its output; never blocks the test worker. */
export function runProgram(file: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv; input?: string; timeoutMs?: number }): Promise<Spawned> {
  return new Promise((resolve) => {
    execFile(file, args, { cwd: opts.cwd, env: opts.env, encoding: 'utf8', timeout: opts.timeoutMs ?? 90_000, maxBuffer: 20_000_000 }, (err, stdout, stderr) => {
      const code = err === null ? 0 : typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : -1
      resolve({ code, stdout, stderr })
    }).stdin?.end(opts.input ?? '')
  })
}
