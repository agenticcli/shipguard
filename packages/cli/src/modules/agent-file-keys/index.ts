/**
 * agent-file-keys (WP-11, F9): keys in agent files. Core in 0.14.0: built, no token, no switch rule. It runs unless
 * `SHIPGUARD_OFF=agent-file-keys` names it (the seam says so out loud). No `facts`, no `command`, no collector: no new
 * screen line and no help entry.
 */
import type { Finding, Policy } from '@agenticcli/shared'
import type { ScanModule } from '../types.js'
import { findAgentFileKeys } from './find.js'

export const module: ScanModule = {
  id: 'agent-file-keys',
  built: true,
  run: (files, policy: Policy): Finding[] => findAgentFileKeys(files, policy),
}
