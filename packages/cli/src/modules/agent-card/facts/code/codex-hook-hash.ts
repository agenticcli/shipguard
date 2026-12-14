/**
 * The hash Codex stores when a person trusts a hook (`trusted_hash` in the user config), worked out the way Codex works it out.
 *
 * Codex 0.177.x hashes a normalized identity of the hook, not its text: the event's stored name, the matcher (only for events
 * that use one) and the handler with its defaults filled in. The identity is written as JSON with every object's keys sorted,
 * and the hash is `sha256:` plus the SHA-256 of that text. Checked against hashes Codex printed for the same hooks (see the
 * test). A hook this cannot work out exactly gives null: a changed hash scheme must read "not checked", never "stale".
 */
import { createHash } from 'node:crypto'

/** The name Codex uses for each event inside a stored hook key, and whether the event reads a matcher. */
const EVENTS: Record<string, { label: string; matcher: boolean; context: boolean }> = {
  PreModelRequest: { label: 'pre_model_request', matcher: false, context: false },
  PostModelRequest: { label: 'post_model_request', matcher: false, context: false },
  PreToolUse: { label: 'pre_tool_use', matcher: true, context: true },
  PermissionRequest: { label: 'permission_request', matcher: true, context: false },
  PostToolUse: { label: 'post_tool_use', matcher: true, context: true },
  PreCompact: { label: 'pre_compact', matcher: true, context: false },
  PostCompact: { label: 'post_compact', matcher: true, context: false },
  SessionStart: { label: 'session_start', matcher: true, context: true },
  SessionEnd: { label: 'session_end', matcher: true, context: false },
  UserPromptSubmit: { label: 'user_prompt_submit', matcher: false, context: true },
  SubagentStart: { label: 'subagent_start', matcher: true, context: true },
  SubagentStop: { label: 'subagent_stop', matcher: true, context: false },
  Stop: { label: 'stop', matcher: false, context: false },
  Interrupt: { label: 'interrupt', matcher: false, context: false },
}

const DEFAULT_TIMEOUT = 600
const SHORT_EVENT_DEFAULT_TIMEOUT = 1
const SHORT_EVENT_MAX_TIMEOUT = 3
/** A context limit equal to the default is not part of the identity. */
const DEFAULT_CONTEXT_LIMIT = 2500

/** The hook fields the hash was checked against. */
const KNOWN_FIELDS = new Set(['type', 'command', 'commandWindows', 'command_windows', 'timeout', 'async', 'statusMessage', 'onFailure', 'additionalContextLimit', 'includeWorkspaceRoots'])

/** The stored name of an event ("PreToolUse" gives "pre_tool_use"), or null for an event Codex does not have. */
export function codexHookLabel(event: string): string | null {
  return EVENTS[event]?.label ?? null
}

const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0

function sorted(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sorted)
  if (v !== null && typeof v === 'object') {
    const o = v as Record<string, unknown>
    return Object.fromEntries(Object.keys(o).sort().map((k) => [k, sorted(o[k])]))
  }
  return v
}

/**
 * The hash of one command hook, or null when it cannot be worked out with certainty: not a command hook, a field of a kind
 * Codex would refuse, an event it does not have, or Windows (where the stored path and command text differ).
 */
export function codexHookHash(event: string, matcher: string | null, hook: Record<string, unknown>, platform: NodeJS.Platform): string | null {
  const ev = EVENTS[event]
  if (ev === undefined || platform === 'win32') return null
  if (hook['type'] !== 'command') return null
  const command = hook['command']
  if (typeof command !== 'string' || command.trim() === '') return null

  const short = event === 'SessionEnd' || event === 'Interrupt'
  const t = hook['timeout']
  if (t !== undefined && !isCount(t)) return null
  const timeout = short ? Math.min(Math.max(t ?? SHORT_EVENT_DEFAULT_TIMEOUT, 1), SHORT_EVENT_MAX_TIMEOUT) : Math.max(t ?? DEFAULT_TIMEOUT, 1)

  const handler: Record<string, unknown> = { type: 'command', command, timeout }
  const run = hook['async']
  if (run !== undefined && typeof run !== 'boolean') return null
  handler['async'] = run === true

  const status = hook['statusMessage']
  if (status !== undefined) {
    if (typeof status !== 'string') return null
    handler['statusMessage'] = status
  }
  const failure = hook['onFailure']
  if (failure !== undefined) {
    if (failure !== 'block' && failure !== 'continue') return null
    handler['onFailure'] = failure
  }
  // Newer Codex versions add fields to the identity (the workspace roots flag is one). A field this was not checked against
  // gives no hash, so a scheme change reads "not checked" and never "stale".
  const roots = hook['includeWorkspaceRoots']
  if (roots !== undefined && roots !== false) return null
  for (const key of Object.keys(hook)) if (!KNOWN_FIELDS.has(key)) return null
  const limit = hook['additionalContextLimit']
  if (limit !== undefined && !isCount(limit)) return null
  if (limit !== undefined && ev.context && limit !== DEFAULT_CONTEXT_LIMIT) handler['additionalContextLimit'] = limit

  const identity: Record<string, unknown> = { event_name: ev.label, hooks: [handler] }
  if (ev.matcher && matcher !== null) identity['matcher'] = matcher
  return `sha256:${createHash('sha256').update(JSON.stringify(sorted(identity))).digest('hex')}`
}
