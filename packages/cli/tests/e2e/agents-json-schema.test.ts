/**
 * The `agentsReport` block of `scan --json` (and `scan agents --json`) is described in `schema --json`: every key the
 * command prints is listed with its type, and every required key is present in a real run.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildScanJsonSchema } from '../../src/commands/schema.js'
import { ensureBuilt, jsonOf, makeSandbox, removeSandboxes, runAgents } from './helpers/agents-harness.js'

vi.setConfig({ testTimeout: 60_000 })
beforeAll(() => ensureBuilt(), 120_000)
afterAll(() => removeSandboxes())

type Prop = { type?: string | string[]; enum?: string[] }
const kind = (v: unknown): string => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v)

describe('agentsReport in the scan JSON schema', () => {
  const props = buildScanJsonSchema()['properties'] as Record<string, { type: string; required?: string[]; properties?: Record<string, Prop> }>
  const schema = props['agentsReport']!

  it('lists the required keys and a type for each', () => {
    expect(schema.type).toBe('object')
    expect(schema.required).toEqual(expect.arrayContaining(['mode', 'agentReach', 'report', 'account']))
    expect(Object.keys(schema.properties ?? {}).length).toBeGreaterThanOrEqual(10)
  })

  it.each(['demo', 'bare'] as const)('matches a real `agents --json` run (%s)', async (home) => {
    const body = jsonOf(await runAgents(makeSandbox(home), ['--json'])) as Record<string, unknown>
    for (const key of schema.required ?? []) expect(body, `required key ${key}`).toHaveProperty(key)
    for (const [key, value] of Object.entries(body)) {
      const p = schema.properties?.[key]
      expect(p, `key ${key} is described`).toBeDefined()
      const types = Array.isArray(p!.type) ? p!.type : p!.type ? [p!.type] : []
      if (types.length > 0) expect(types, `type of ${key}`).toContain(kind(value))
      if (p!.enum) expect(p!.enum).toContain(value)
    }
  })
})
