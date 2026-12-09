/**
 * modules/packages: resolved versions from the lockfile for a short curated list of packages.
 *
 * `lockfileCollector` reads package-lock.json, pnpm-lock.yaml or yarn.lock at the scan root (modules/packages/lockfile.ts) and
 * hands the scan ONE small virtual file `@pkg/resolved` with a `name@version` line per resolved version of a listed package.
 * The existing regex engine matches Pro rules on it (no new matcher type); lockfiles stay out of the general scan.
 *
 * OFF in 0.15.0: no served rule reads `@pkg/resolved` yet, so the registry entry (`module`) stays a stub and a scan reads no
 * lockfile and emits nothing from it. The collector is kept, tested, and is switched on in 0.15.1 by exporting it as `module`.
 */
import { stubModule, type ScanModule } from '../types.js'
import { makeVirtualFile } from '../virtual-path.js'
import { resolvedFromRoot } from './lockfile.js'

export const lockfileCollector: ScanModule = {
  id: 'packages',
  built: true,
  collect(ctx) {
    const lines = resolvedFromRoot(ctx.root)
    return lines.length > 0 ? [makeVirtualFile('@pkg/resolved', lines.join('\n') + '\n')] : []
  },
}

export const module = stubModule('packages')
