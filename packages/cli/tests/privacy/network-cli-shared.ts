/**
 * Shared by the five network-cli-*.test.ts files (one file per telemetry mode, so the modes run side by side):
 * the commands, the modes, and the helpers that start the real published CLI against the seeded project.
 */
import { afterAll, beforeAll } from 'vitest'
import { buildVariant, makeRecordedCli, type Attempt, type RecordedCli, type RecordedRun } from '../helpers/recorded-cli.js'
import { cleanupPrivacyTrees, mkSeededRepo } from './project.js'
import { payloadSeeds, secretSeeds } from './seeds.js'

export const ARGS: Array<[string, string[]]> = [
  ['scan', ['scan']],
  ['scan-json', ['scan', '--json']],
  ['scan-quiet', ['scan', '--quiet']],
  ['scan-sarif', ['scan', '--sarif']],
  ['scan-report', ['scan', '--report']],
  ['scan-strict', ['scan', '--strict']],
  ['scan-changed', ['scan', '--changed', '--json']],
  ['scan-general', ['scan', '--general', '--json']],
  ['scan-check-regressions', ['scan', '--check-regressions', '--json']],
  ['scan-category', ['scan', '--category', 'secrets,auth', '--json']],
  ['scan-include-tests', ['scan', '--include-tests', '--json']],
  ['history', ['history']],
  ['telemetry-status', ['telemetry', 'status']],
  ['setup-dry-run', ['setup', '--agent', 'git', '--dry-run']],
  // Offline forms: a signed-out `status` and `upgrade` ask nothing (`upgrade --dry-run` prints the request it would send);
  // `feedback` and `rate` print where to write and send nothing; `uninstall --dry-run` changes nothing.
  ['status', ['status']],
  ['status-json', ['status', '--json']],
  ['upgrade-dry-run', ['upgrade', '--dry-run']],
  ['feedback', ['feedback', 'it', 'leaked']],
  ['uninstall-dry-run', ['uninstall', '--dry-run']],
  ['ignore-file', ['ignore', 'src/config.ts', '--reason', 'privacy gate']],
  ['init', ['init']],
  // Signed out, the setup report reads local files only: zero requests (the first-run ping is held to the end and follows the
  // same opt-out and CI rules as every command).
  ['agents', ['agents']],
  ['agents-json', ['agents', '--json']],
]

export const ON = { SHIPGUARD_TELEMETRY: '1', DO_NOT_TRACK: '0' }

// The three env ways to be off; the fourth way (the saved setting) and the telemetry-on mode have their own files.
export const OFF_ENV: [string, NodeJS.ProcessEnv] = ['SHIPGUARD_TELEMETRY=0', { SHIPGUARD_TELEMETRY: '0', DO_NOT_TRACK: '0' }]
export const OFF_DNT: [string, NodeJS.ProcessEnv] = ['DO_NOT_TRACK=1', { SHIPGUARD_TELEMETRY: '1', DO_NOT_TRACK: '1' }]
export const OFF_SAFE: [string, NodeJS.ProcessEnv] = ['SHIPGUARD_SAFE_MODE=1', { ...ON, SHIPGUARD_SAFE_MODE: '1' }]

let cliPath = ''
/** The seeded project every run scans (set by the beforeAll that `useSeededWire()` registers). */
export let repo = ''
const made: RecordedCli[] = []

/**
 * Call once at the top of a test file: builds the published CLI and seeds the project; cleans up after.
 * `tag` names the build folder; every file passes its own, so files running in parallel never build into the same folder.
 */
export function useSeededWire(tag: string): void {
  beforeAll(() => {
    cliPath = buildVariant('published', tag)
    repo = mkSeededRepo()
  })
  afterAll(() => {
    made.forEach((c) => c.cleanup())
    cleanupPrivacyTrees()
  })
}

export const fresh = (opts: { freshInstall?: boolean } = {}): RecordedCli => {
  const c = makeRecordedCli(cliPath, opts)
  made.push(c)
  return c
}

export async function runAll(cli: RecordedCli, env: NodeJS.ProcessEnv): Promise<Array<[string, RecordedRun]>> {
  const out: Array<[string, RecordedRun]> = []
  for (const [name, args] of ARGS) out.push([name, await cli.run(args, { cwd: repo, env })])
  return out
}

export const callOf = (a: Attempt): { host: string; path: string; proto: string } => {
  const u = new URL(a.url)
  return { host: u.host, path: u.pathname, proto: u.protocol }
}

export function forbiddenInWire(): string[] {
  return [...secretSeeds().map((s) => s.value), ...payloadSeeds().map((p) => p.raw), 'seed-app', 'config.ts', 'handler.ts', '.mcp.json', 'settings.json', 'express', repo, 'sg-privacy']
}
