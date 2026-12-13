import { stubModule } from '../types.js'

// Stub: replaced when the module is built; the registry in ../index.ts is frozen.
export const module = stubModule('change-guard')

// The lock, the change report and the approval check live beside the stub; the commands import them from here.
export { checkSetup, lockRewriteLine, renderLines, shortDate, REWRITE_LINE, type CheckResult } from './check.js'
export { detectChanges, agentName } from './diff.js'
export { toEntries } from './entries.js'
export { buildLock, lockPath, readLock, writeLock, stableStringify, LOCK_FILE, type ReadLockResult } from './lock.js'
export * from './types.js'
