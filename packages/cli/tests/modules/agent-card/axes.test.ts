import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { LAYERS } from '../../../src/modules/agent-card/axes.js'

describe('the Layer type follows the published schema', () => {
  it('lists every layer word of the schema, in the same order', () => {
    const schema = JSON.parse(readFileSync(fileURLToPath(new URL('../../../schema/agent-reach.json', import.meta.url)), 'utf8')) as {
      definitions: { layer: { enum: string[] } }
    }
    expect([...LAYERS]).toEqual(schema.definitions.layer.enum)
  })
})
