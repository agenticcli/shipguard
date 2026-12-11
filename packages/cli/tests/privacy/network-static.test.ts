/**
 * Privacy gate, the source tree: the network surface of this CLI equals the 0.14.0 one (network-baseline.ts). Same
 * `fetch(` call sites, same host and path literals, no network module imported, no network program started, same runtime
 * dependencies. A change here is a new network call and needs a decision, not a test edit.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { API_PATHS, DEPENDENCIES, FETCH_CALL_SITES, PROD_TELEMETRY_URL, URL_HOSTS } from './network-baseline.js'
import { PROD_TELEMETRY_ENDPOINT } from '../../src/core/telemetry.js'

const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const SRC = join(pkgRoot, 'src')

function walk(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n)
    if (statSync(p).isDirectory()) walk(p, out)
    else if (p.endsWith('.ts')) out.push(p)
  }
  return out
}

/** The code lines of a file: whole-line comments dropped. */
function codeLines(file: string): string[] {
  let inBlock = false
  const out: string[] = []
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const t = line.trim()
    if (inBlock) { if (t.includes('*/')) inBlock = false; continue }
    if (t.startsWith('/*')) { if (!t.includes('*/')) inBlock = true; continue }
    if (t.startsWith('//') || t.startsWith('*')) continue
    out.push(line)
  }
  return out
}

const files = walk(SRC)
const all = (): Array<{ rel: string; lines: string[] }> => files.map((f) => ({ rel: relative(SRC, f), lines: codeLines(f) }))

describe('the network surface of the source equals 0.14.0', () => {
  it('the telemetry endpoint is the 0.14.0 one', () => {
    expect(PROD_TELEMETRY_ENDPOINT).toBe(PROD_TELEMETRY_URL)
  })

  it('fetch( is called in the same files, the same number of times', () => {
    const found: Record<string, number> = {}
    for (const { rel, lines } of all()) {
      const n = lines.filter((l) => /(^|[^.\w])fetch\(/.test(l)).length
      if (n > 0) found[rel] = n
    }
    expect(found).toEqual(FETCH_CALL_SITES)
  })

  it('the host literals are the 0.14.0 ones', () => {
    const hosts = new Set<string>()
    for (const { lines } of all()) for (const l of lines) for (const m of l.matchAll(/https?:\/\/[A-Za-z0-9._-]+/g)) hosts.add(m[0])
    expect([...hosts].sort()).toEqual([...URL_HOSTS].sort())
  })

  it('the API path literals are the 0.14.0 ones', () => {
    const paths = new Set<string>()
    for (const { lines } of all()) for (const l of lines) for (const m of l.matchAll(/['"`/]((?:api|\.well-known)\/[A-Za-z0-9_./-]+)/g)) paths.add('/' + m[1])
    expect([...paths].sort()).toEqual([...API_PATHS].sort())
  })

  it('no network module is imported and no other HTTP client is used', () => {
    const bad: string[] = []
    for (const { rel, lines } of all()) {
      lines.forEach((l, i) => {
        if (/from\s+['"](?:node:)?(?:https?|http2|net|dgram|dns|tls|dns\/promises)['"]/.test(l) || /require\(['"](?:node:)?(?:https?|http2|net|dgram|dns|tls)['"]\)/.test(l)) bad.push(`${rel}:${i + 1} ${l.trim()}`)
        if (/from\s+['"](?:undici|axios|got|node-fetch|ws|superagent|request|needle|ky)['"]/.test(l)) bad.push(`${rel}:${i + 1} ${l.trim()}`)
        if (/\b(?:XMLHttpRequest|WebSocket|EventSource)\b/.test(l)) bad.push(`${rel}:${i + 1} ${l.trim()}`)
      })
    }
    expect(bad).toEqual([])
  })

  it('no network program is started', () => {
    const bad: string[] = []
    for (const { rel, lines } of all()) {
      lines.forEach((l, i) => {
        if (/(?:spawn|spawnSync|execFile|execFileSync|exec|execSync)\(\s*['"`](?:curl|wget|ssh|scp|sftp|nc|ncat|telnet|ftp|npm|npx|pnpm|yarn)\b/.test(l)) bad.push(`${rel}:${i + 1} ${l.trim()}`)
      })
    }
    expect(bad).toEqual([])
  })

  it('the runtime dependencies are the 0.14.0 ones', () => {
    const pkg = JSON.parse(readFileSync(join(pkgRoot, 'package.json'), 'utf8')) as { dependencies?: Record<string, string> }
    expect(Object.keys(pkg.dependencies ?? {}).sort()).toEqual([...DEPENDENCIES].sort())
  })

  it('the checks are not vacuous: the walk found the source and the known call sites', () => {
    expect(files.length).toBeGreaterThan(100)
    expect(all().some(({ rel, lines }) => rel === 'core/pro-scanner.ts' && lines.some((l) => l.includes('/api/rules/fetch')))).toBe(true)
  })
})
