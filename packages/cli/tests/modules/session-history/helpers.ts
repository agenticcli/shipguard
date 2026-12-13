/** Small synthetic session folders for the session-history tests. Everything is made up; nothing real is read. */
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

export const SINCE = Date.parse('2026-12-07T00:00:00.000Z')
export const UNTIL = Date.parse('2026-12-14T00:00:00.000Z')
/** A time inside the window, as the 24-character UTC form the files use. */
export const at = (day: number, hhmmss = '10:00:00'): string => `2026-12-${String(day).padStart(2, '0')}T${hhmmss}.000Z`

export function tempRoot(): string {
  return mkdtempSync(join(tmpdir(), 'sg-session-history-'))
}

export function removeTemp(dir: string): void {
  rmSync(dir, { recursive: true, force: true })
}

/** Writes lines (objects are turned into JSON, strings go in as they are) and sets the modified time inside the window. */
export function writeSession(file: string, lines: Array<object | string>, mtime = Date.parse('2026-12-12T00:00:00.000Z')): string {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n')
  utimesSync(file, mtime / 1000, mtime / 1000)
  return file
}

export const call = (ts: string, id: string, name: string, input: Record<string, unknown> = {}, messageId = 'msg_a'): object => ({
  type: 'assistant',
  timestamp: ts,
  message: { id: messageId, role: 'assistant', content: [{ type: 'tool_use', id, name, input }] },
})

export const result = (ts: string, toolUseId: string, text: string, isError: boolean): object => ({
  type: 'user',
  timestamp: ts,
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content: text, is_error: isError }] },
})

export const mode = (permissionMode: string): object => ({ type: 'permission-mode', permissionMode, sessionId: 'x' })

export const SESSION_ID = '11111111-2222-3333-4444-555555555555'
export const projectFile = (root: string, id = SESSION_ID): string => join(root, '-folder-slug', `${id}.jsonl`)
export const subagentFile = (root: string, agent = 'agent-aaa111', id = SESSION_ID): string =>
  join(root, '-folder-slug', id, 'subagents', `${agent}.jsonl`)
