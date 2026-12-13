import { stubModule } from '../types.js'

// Stub: replaced when the module is built; the registry in ../index.ts is frozen.
export const module = stubModule('change-guard')

// The lock, the change report and the approval check live beside the stub; the commands import them from here.
export { checkSetup, lockRewriteLine, renderLines, shortDate, type CheckResult } from './check.js'
export { detectChanges, agentName } from './diff.js'
export { toEntries } from './entries.js'
export { approveSetup, buildLock, loadSalt, lockPath, projectIdOf, readLock, saltPath, writeLock, stableStringify, LOCK_FILE, type ReadLockResult } from './lock.js'
export { printable } from './printable.js'
export * from './types.js'
