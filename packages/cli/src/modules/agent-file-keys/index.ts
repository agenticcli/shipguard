/**
 * agent-file-keys (WP-11, F9): keys in agent files. Switch: token `sgmod-agent-file-keys`, OFF until the rulebook
 * carries `sgmod-agent-file-keys.switch.on` (modules/token.ts). Nothing else: no `facts`, no `command`, so the
 * human screen and the help list are the same with the module on or off.
 */
import type { Finding, Policy } from '@agenticcli/shared'
import type { ScanModule } from '../types.js'
import { findAgentFileKeys } from './find.js'

export const TOKEN = 'sgmod-agent-file-keys'

export const module: ScanModule = {
  id: 'agent-file-keys',
  built: true,
  token: TOKEN,
  run: (files, policy: Policy): Finding[] => findAgentFileKeys(files, policy),
}
