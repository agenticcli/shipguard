/** Hand-coded fact producers: tool servers (facts the table cannot express: text patterns, joins across files). */
import type { FactProducer } from '../inputs.js'
import { mcpLaunchFacts } from './mcp-launch.js'

export const MCP_PRODUCERS: readonly FactProducer[] = [mcpLaunchFacts]
