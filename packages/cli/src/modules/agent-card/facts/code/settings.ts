/** Hand-coded fact producers: agent permissions, sandbox and network (facts the table cannot express). */
import type { FactProducer } from '../inputs.js'
import { ALLOW_PRODUCERS } from './settings-allow.js'
import { SANDBOX_PRODUCERS } from './settings-sandbox.js'

export const SETTINGS_PRODUCERS: readonly FactProducer[] = [...ALLOW_PRODUCERS, ...SANDBOX_PRODUCERS]
