/**
 * change-guard/settings.ts: the settings whose direction is known. Pure table.
 *
 * `rank` says how open the setting leaves the agent (higher = more open); null = not ranked, so a change is rolled into
 * the quiet count instead of being called wider or narrower. A key that is not in this table is never ranked.
 * `cls` is the headline class when the setting moves toward open: new-network for a network setting, wider otherwise.
 */
import type { SettingValue } from './types.js'

export interface SettingRule {
  /** Short name used in the printed line, after the agent name (`Codex sandbox: ...`). */
  label: string
  cls: 'new-network' | 'wider'
  rank: (v: SettingValue) => number | null
  words: (v: SettingValue) => string
  /** Words put before the old value only, so the line reads `sandbox: internet off, now on`. */
  lead?: string
}

const notSet = 'not set'
const plain = (v: SettingValue): string => (v === null ? notSet : String(v))
const onOff = (v: SettingValue): string => (v === null ? notSet : v === true ? 'on' : v === false ? 'off' : String(v))

const enumRank = (order: readonly string[]) => (v: SettingValue): number | null => {
  if (typeof v !== 'string') return null
  const i = order.indexOf(v)
  return i < 0 ? null : i
}

/** A true/false flag that is open when it is `openWhen`; an absent key counts as the agent's default `absentIs` (null = unknown). */
const flag = (openWhen: boolean, absentIs: boolean | null) => (v: SettingValue): number | null => {
  const b = v === null ? absentIs : typeof v === 'boolean' ? v : null
  return b === null ? null : b === openWhen ? 1 : 0
}

const closedWhenDisable = (v: SettingValue): number | null => (v === null ? 1 : v === 'disable' ? 0 : null)

export const SETTING_RULES: Readonly<Record<string, SettingRule>> = {
  sandbox_mode: { label: 'sandbox mode', cls: 'wider', rank: enumRank(['read-only', 'workspace-write', 'danger-full-access']), words: plain },
  // Not ranked: whether `never` is wider or narrower than `on-request` depends on the sandbox (`never` also closes the way out of
  // it), so the cell lines carry the effect and this line is only a quiet edit.
  approval_policy: { label: 'approvals', cls: 'wider', rank: () => null, words: plain },
  approvals_reviewer: { label: 'approvals reviewer', cls: 'wider', rank: enumRank(['user', 'auto_review']), words: plain },
  'sandbox_workspace_write.network_access': {
    label: 'sandbox',
    cls: 'new-network',
    rank: flag(true, false),
    lead: 'internet ',
    words: (v) => (v === true ? 'on' : 'off'),
  },
  'sandbox.enabled': { label: 'sandbox', cls: 'wider', rank: flag(false, true), words: onOff },
  'sandbox.allowUnsandboxedCommands': { label: 'unsandboxed retry', cls: 'wider', rank: flag(true, null), words: onOff },
  'sandbox.failIfUnavailable': { label: 'stop if sandbox unavailable', cls: 'wider', rank: flag(false, null), words: onOff },
  'permissions.blockReadsOutsideWorkingDirectories': { label: 'block reads outside project', cls: 'wider', rank: flag(false, false), words: onOff },
  'permissions.blockWritesOutsideWorkingDirectories': { label: 'block writes outside project', cls: 'wider', rank: flag(false, false), words: onOff },
  enableAllProjectMcpServers: { label: 'approve all project tool servers', cls: 'wider', rank: flag(true, false), words: onOff },
  skipDangerousModePermissionPrompt: { label: 'bypass prompt skipped', cls: 'wider', rank: flag(true, false), words: onOff },
  disableBypassPermissionsMode: { label: 'bypass mode blocked', cls: 'wider', rank: closedWhenDisable, words: (v) => (v === 'disable' ? 'yes' : 'no') },
  disableAutoMode: { label: 'auto mode blocked', cls: 'wider', rank: closedWhenDisable, words: (v) => (v === 'disable' ? 'yes' : 'no') },
}

/** Starting-mode names as Claude Code uses them, from closed to open. `manual` is the vendor's alias of `default`. */
const MODE_ORDER = ['dontAsk', 'plan', 'default', 'acceptEdits', 'auto', 'bypassPermissions']
export function modeRank(v: string | null): number | null {
  if (v === null) return null
  const name = v === 'manual' ? 'default' : v
  const i = MODE_ORDER.indexOf(name)
  return i < 0 ? null : i
}
