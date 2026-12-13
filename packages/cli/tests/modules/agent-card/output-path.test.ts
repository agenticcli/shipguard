import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

// The remote-URL and marketplace helpers are not part of the 0.16.0 output. No other source file may use them.
const SRC = join(__dirname, '..', '..', '..', 'src')
const OWNERS = new Set(['modules/agent-card/launch-forms.ts', 'modules/plugin-cache/launch-pins.ts'])

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...sourceFiles(p))
    else if (p.endsWith('.ts')) out.push(p)
  }
  return out
}

describe('the 0.16.0 output path', () => {
  it('does not reference the remote-URL or marketplace classifiers outside their own files', () => {
    const users = sourceFiles(SRC)
      .filter((f) => !OWNERS.has(relative(SRC, f).split('\\').join('/')))
      .filter((f) => /classifyRemoteUrl|classifyMarketplace/.test(readFileSync(f, 'utf8')))
      .map((f) => relative(SRC, f))
    expect(users).toEqual([])
  })
})
