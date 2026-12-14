import { stubModule } from '../types.js'

/**
 * mcp-descriptions: a static read of tool text that is already on disk (server entries and server source files in the project).
 * The facts come from `toolTextFacts`, which the agent facts run (agent-card/facts); the scan seam has nothing to run here, so the
 * registry entry stays a seam stub, as `agent-card` does. Nothing is started and nothing is requested.
 */
export { analyzeText, decodeEscapes, literalsOf, toolTextFacts } from './tool-text.js'

export const module = stubModule('mcp-descriptions')
