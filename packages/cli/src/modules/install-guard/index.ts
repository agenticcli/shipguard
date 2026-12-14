import { stubModule } from '../types.js'

/**
 * install-guard: how tool servers, hooks and project packages are installed and started (static reads only).
 * The facts come from `installFacts`, which the agent facts run (agent-card/facts); the scan seam has nothing to run here, so
 * the registry entry stays a seam stub, as `agent-card` does. Nothing is installed, started or looked up.
 */
export { installFacts } from './install-facts.js'

export const module = stubModule('install-guard')
