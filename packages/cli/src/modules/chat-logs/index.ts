import { stubModule } from '../types.js'

// The work lives in history.ts (counts and names from session history) and facts.ts (used vs granted), called from the
// `agents` command after its own consent. It has no scan step, so it stays a stub in the registry: a built module becomes a
// seam candidate (a `modules.off` line), which this module must not be.
export const module = stubModule('chat-logs')
