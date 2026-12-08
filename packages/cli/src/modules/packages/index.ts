/**
 * modules/packages: resolved versions from the lockfile for a short curated list of packages.
 *
 * `collect` reads package-lock.json, pnpm-lock.yaml or yarn.lock at the scan root (modules/packages/lockfile.ts) and hands
 * the scan ONE small virtual file `@pkg/resolved` with a `name@version` line per resolved version of a listed package.
 * The existing regex engine matches Pro rules on it (no new matcher type); lockfiles stay out of the general scan.
 * Core module: no token, no switch rule, no output key; a repo with no lockfile or no listed package adds nothing.
 */
import type { ScanModule } from '../types.js'
import { makeVirtualFile } from '../virtual-path.js'
import { resolvedFromRoot } from './lockfile.js'

export const module: ScanModule = {
  id: 'packages',
  built: true,
  collect(ctx) {
    const lines = resolvedFromRoot(ctx.root)
    return lines.length > 0 ? [makeVirtualFile('@pkg/resolved', lines.join('\n') + '\n')] : []
  },
}
