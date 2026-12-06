/** Shared fixtures for the agent-inventory tests: a fake HOME and a fake project, built from a path -> text map. */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

export function tmp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), `sg-inv-${prefix}-`))
}

export function put(root: string, rel: string, text: string): void {
  const abs = join(root, rel)
  mkdirSync(dirname(abs), { recursive: true })
  writeFileSync(abs, text)
}

export function putAll(root: string, files: Record<string, string>): void {
  for (const [rel, text] of Object.entries(files)) put(root, rel, text)
}

/** Fake secrets built at run time so no secret-shaped literal sits in the repo. */
export const FAKE_GH_TOKEN = 'ghp_' + 'A1'.repeat(18)
export const FAKE_NPM_TOKEN = 'npm_' + 'Zq9'.repeat(12)
export const FAKE_PASSWORD = 'hunter2-' + 'x'.repeat(8)
