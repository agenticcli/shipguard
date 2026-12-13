/**
 * Test builds of the CLI: how a variant is compiled and where it lives.
 *
 * Two variants exist: `dev` (what `pnpm build` makes) and `published` (SHIPGUARD_PUBLISHED_BUILD=1, exactly
 * like `pnpm build:publish`). Both are compiled with tsup into node_modules/.cache/sg-test-builds (inside the
 * package so `re2js` etc. resolve). The folder name carries the commit, a hash of every file the build reads
 * (committed, changed or new) and the variant, so a build of other sources is never picked up again.
 *
 * tests/setup/global-builds.ts builds each variant once per suite run; tests/helpers/recorded-cli.ts falls
 * back to `buildOnDemand` when a file runs without that setup.
 */
import { execFile, execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const repoRoot = resolve(pkgRoot, '../..')

export type BuildKind = 'dev' | 'published'
export const BUILD_KINDS: readonly BuildKind[] = ['dev', 'published']

export const buildsRoot = join(pkgRoot, 'node_modules', '.cache', 'sg-test-builds')

// Everything tsup reads for src/cli.ts: the three packages' sources, the build config, the lockfile.
const BUILD_INPUTS = [
  ':(glob)packages/*/src/**',
  'packages/cli/tsup.config.ts',
  'packages/cli/package.json',
  'packages/cli/tsconfig.json',
  'tsconfig.base.json',
  'pnpm-lock.yaml',
]

let sourceKeyMemo: string | undefined

/** `<commit>-<hash of the build inputs>`; unique per call when git cannot answer, so nothing is ever reused then. */
export function sourceKey(): string {
  if (sourceKeyMemo) return sourceKeyMemo
  try {
    const git = (...args: string[]): Buffer => execFileSync('git', ['-C', repoRoot, ...args], { stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 })
    const head = git('rev-parse', 'HEAD').toString().trim()
    const files = git('ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...BUILD_INPUTS)
      .toString()
      .split('\0')
      .filter(Boolean)
      .sort()
    const h = createHash('sha256')
    for (const f of files) {
      const abs = join(repoRoot, f)
      h.update(f).update('\0').update(existsSync(abs) ? readFileSync(abs) : 'deleted').update('\0')
    }
    sourceKeyMemo = `${head.slice(0, 12)}-${h.digest('hex').slice(0, 12)}`
  } catch (err) {
    console.warn(`sg-builds: cannot key the build by commit (${(err as Error).message}); this run builds fresh and reuses nothing`)
    sourceKeyMemo = `nogit-${randomBytes(6).toString('hex')}`
  }
  return sourceKeyMemo
}

function buildCall(kind: BuildKind, outDir: string): { args: string[]; opts: { cwd: string; env: NodeJS.ProcessEnv } } {
  return {
    args: ['tsup', '--out-dir', outDir, '--onSuccess', ''],
    opts: { cwd: pkgRoot, env: { ...process.env, SHIPGUARD_PUBLISHED_BUILD: kind === 'published' ? '1' : '' } },
  }
}

/** Compile one variant into `outDir` (async, so the two variants can build side by side). Returns the path of cli.js. */
export async function buildInto(kind: BuildKind, outDir: string): Promise<string> {
  const { args, opts } = buildCall(kind, outDir)
  await promisify(execFile)('npx', args, opts)
  return join(outDir, 'cli.js')
}

/** Folder of the shared builds of ONE suite run (removed by the global teardown). */
export function runDir(runId: string, kind: BuildKind): string {
  return join(buildsRoot, `${sourceKey()}-${kind}-run-${runId}`)
}

const onDemand = new Map<BuildKind, string>()

/**
 * Fallback for a file that runs without the global setup: build the variant in this process, once, into a folder
 * named by commit, input hash and variant. An existing folder of that name is a build of exactly these inputs.
 */
export function buildOnDemand(kind: BuildKind): string {
  const known = onDemand.get(kind)
  if (known) return known
  const out = join(buildsRoot, `${sourceKey()}-${kind}`)
  if (!existsSync(join(out, 'cli.js'))) {
    console.warn(`sg-builds: no suite build of the ${kind} variant was provided; building it in this process`)
    mkdirSync(buildsRoot, { recursive: true })
    const tmp = `${out}.tmp-${process.pid}-${randomBytes(3).toString('hex')}`
    const { args, opts } = buildCall(kind, tmp)
    execFileSync('npx', args, { ...opts, stdio: 'pipe' })
    try {
      renameSync(tmp, out)
    } catch (err) {
      // A parallel file finished the same build first: use theirs and drop ours. Anything else is real.
      if (!existsSync(join(out, 'cli.js'))) throw err
      rmSync(tmp, { recursive: true, force: true })
    }
  }
  const cli = join(out, 'cli.js')
  onDemand.set(kind, cli)
  return cli
}
