/**
 * session-history/codex.ts: a typed stub. The Codex session reader is not built; this tells a report so, in one fixed form.
 * Codex keeps rollout files as `<codex home>/sessions/<year>/<month>/<day>/rollout-<time>-<id>.jsonl`, one JSON object per line
 * with `timestamp`, `type` and `payload`; a reader would need to map its tool-call items (`response_item` with a function or
 * custom tool call payload) to the same counts, and settle how its approvals are recorded.
 */
import type { CodexRead } from './types.js'

export const CODEX_NOT_CHECKED = 'Codex session history: not checked (the Codex session reader is not built yet, so Codex use is not counted).'

export function readCodexSessions(): CodexRead {
  return { status: 'not-read-yet', reason: CODEX_NOT_CHECKED }
}
