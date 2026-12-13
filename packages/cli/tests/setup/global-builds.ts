/**
 * Vitest global setup: build each CLI variant ONCE per suite run (both side by side), hand the paths to every test
 * file through `inject('sgBuilds')`, and remove the builds when the run ends. tests/helpers/recorded-cli.ts reads them.
 *
 * A build takes well under a second, so both variants are built on every run (none in watch mode, where sources change
 * under the run). A file run without this setup builds the variant it needs on demand (tests/helpers/sg-builds.ts).
 */
import { randomBytes } from 'node:crypto'
import { rmSync } from 'node:fs'
import type { TestProject } from 'vitest/node'
import { BUILD_KINDS, buildInto, runDir, type BuildKind } from '../helpers/sg-builds.js'

declare module 'vitest' {
  export interface ProvidedContext {
    sgBuilds?: Record<BuildKind, string>
  }
}

export default async function setup(project: TestProject): Promise<() => void> {
  if (project.vitest.config.watch) return () => {}

  const runId = randomBytes(4).toString('hex')
  const dirs = BUILD_KINDS.map((k) => runDir(runId, k))
  const teardown = (): void => dirs.forEach((d) => rmSync(d, { recursive: true, force: true }))
  try {
    const [dev, published] = await Promise.all(BUILD_KINDS.map((k, i) => buildInto(k, dirs[i])))
    project.provide('sgBuilds', { dev, published })
  } catch (err) {
    teardown()
    throw err
  }
  return teardown
}
