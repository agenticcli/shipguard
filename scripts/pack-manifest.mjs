#!/usr/bin/env node
// Keeps devDependencies out of the packed package.json (called from the CLI's prepack / postpack scripts).
//
// Why: pnpm 9.15 rewrites `workspace:*` devDependencies into real versions at pack time and builds the new
// object from concurrent async lookups (p-map-values), so the key order depends on I/O timing. That made the
// tarball differ between builds. Users never install devDependencies, and the two internal packages are not
// published, so the packed manifest carries none.
//
//   node scripts/pack-manifest.mjs strip   (prepack)  save the original, write it back without devDependencies
//   node scripts/pack-manifest.mjs restore (postpack) put the original back byte for byte
//
// Run with the package directory (where pnpm pack runs) as the current directory.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'

const manifest = 'package.json'
const backup = 'node_modules/.pack-package.json'
const mode = process.argv[2]

function restore() {
  if (!existsSync(backup)) return false
  // rename = atomic; the backup is the original bytes
  renameSync(backup, manifest)
  return true
}

if (mode === 'strip') {
  // A previous pack that died before postpack left the original in the backup: restore it first.
  if (restore()) console.warn('pack-manifest: restored package.json left over from an interrupted pack')
  const raw = readFileSync(manifest, 'utf-8')
  const pkg = JSON.parse(raw)
  mkdirSync('node_modules', { recursive: true })
  writeFileSync(backup, raw)
  delete pkg.devDependencies
  writeFileSync(manifest, JSON.stringify(pkg, null, 2) + '\n')
} else if (mode === 'restore') {
  if (!restore()) {
    console.error('pack-manifest: no saved package.json to restore')
    process.exit(1)
  }
} else {
  console.error('usage: pack-manifest.mjs strip|restore')
  process.exit(2)
}
