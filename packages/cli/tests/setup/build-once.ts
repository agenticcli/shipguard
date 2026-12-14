/**
 * Vitest global setup: the built CLI (dist/cli.js) is made once, before any test file starts. Many test files used to build it
 * themselves when it was missing, all at the same time, each writing the one shared output folder: a file that started the
 * binary while another was still writing it saw a half-written build and failed at random.
 */
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

/** Builds into `root/dist` only when `dist/cli.js` is missing. Returns true when it built. */
export function ensureDist(root: string, build: (root: string) => void = (r) => { execFileSync('npx', ['tsup'], { cwd: r, stdio: 'inherit' }) }): boolean {
  if (existsSync(join(root, 'dist', 'cli.js'))) return false
  build(root)
  return true
}

export default function setup(): void {
  ensureDist(pkgRoot)
}
