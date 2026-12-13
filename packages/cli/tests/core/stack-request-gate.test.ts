/**
 * Stack request gate: a stack is detected locally, but its name goes to the rulebook service only when rules for it are proven.
 * Until then the detection code stays and no unproven stack is requested or claimed.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanupTrees, mkTree, runCli } from '../helpers/cli-fixture.js'
import { detectFrameworks } from '../../src/core/framework.js'
import { REQUESTED_STACKS, requestedStacks } from '../../src/core/stack-request.js'

afterEach(cleanupTrees)

describe('requestedStacks', () => {
  it('keeps the proven stacks and drops the stacks that are only detected', () => {
    expect(requestedStacks(['nextjs', 'typescript-generic', 'postgresql', 'react'])).toEqual(['nextjs', 'react'])
    expect(requestedStacks(['python-generic', 'fastapi', 'postgresql'])).toEqual(['generic'])
  })
  it('a repo with no requestable stack asks for "generic", as a repo with no stack does', () => {
    expect(requestedStacks(['typescript-generic'])).toEqual(['generic'])
    expect(requestedStacks(['generic'])).toEqual(['generic'])
    expect(requestedStacks([])).toEqual(['generic'])
  })
  it('the six stacks requested by 0.14.0 still pass, in their order', () => {
    const six = ['nextjs', 'express', 'prisma', 'supabase', 'react', 'firebase']
    expect(requestedStacks(six)).toEqual(six)
    expect([...REQUESTED_STACKS].sort()).toEqual([...six].sort())
  })
  it('the three held-back stacks are not in the gate', () => {
    for (const n of ['typescript-generic', 'postgresql', 'python-generic', 'fastapi']) expect(REQUESTED_STACKS.has(n)).toBe(false)
  })
})

describe('detection is kept', () => {
  it('TypeScript and PostgreSQL are still detected from package.json', () => {
    const dir = mkTree({ 'package.json': JSON.stringify({ dependencies: { pg: '8.0.0', typescript: '5.4.0' } }) })
    expect(detectFrameworks(dir).frameworks.map((f) => f.name)).toEqual(['typescript-generic', 'postgresql'])
  })
})

describe('what leaves the machine', () => {
  const env = { SHIPGUARD_CONFIG_DIR: '', XDG_CONFIG_HOME: '', SHIPGUARD_NO_TELEMETRY: '1' }
  it('upgrade --dry-run asks for the proven stack only', async () => {
    const dir = mkTree({ 'package.json': JSON.stringify({ dependencies: { next: '15.0.0', pg: '8.0.0', typescript: '5.4.0' } }) })
    const r = await runCli(['upgrade', '--dry-run'], { cwd: dir, env })
    expect(r.stdout).toContain('Asked for: nextjs ')
    expect(r.stdout).not.toMatch(/postgresql|typescript-generic/)
  })
  it('a TypeScript-only repo asks for nothing stack-specific', async () => {
    const dir = mkTree({ 'package.json': JSON.stringify({ devDependencies: { typescript: '5.4.0' } }) })
    const r = await runCli(['upgrade', '--dry-run'], { cwd: dir, env })
    expect(r.stdout).toContain('Asked for: nothing stack-specific')
    expect(r.stdout).not.toMatch(/typescript-generic|postgresql/)
  })
})
