/**
 * Shared reads over the Claude Code settings files already held in FactInputs (no file is opened here).
 * A list is `complete` only when every file was read in full and every value had the expected shape.
 */
import { RANK, asObject } from '../../mode.js'
import type { FactInputs } from '../inputs.js'

export interface Listed<T> { items: T[]; complete: boolean }

const at = (obj: unknown, path: readonly string[]): unknown => {
  let cur: unknown = obj
  for (const k of path) cur = asObject(cur)[k]
  return cur
}

/** The entries of one list setting, joined over every layer. A layer that could not be read, or a non-list value, makes it incomplete. */
export function listAt(i: FactInputs, path: readonly string[]): Listed<unknown> {
  const items: unknown[] = []
  // No Claude Code settings file at all: the agent may not be there, so an empty list is not claimed.
  let complete = i.claudeLayers.some((l) => l.state === 'ok')
  for (const l of i.claudeLayers) {
    if (l.state === 'unreadable') { complete = false; continue }
    if (l.state !== 'ok') continue
    const v = at(l.settings, path)
    if (v === undefined) continue
    if (Array.isArray(v)) items.push(...v)
    else complete = false
  }
  return { items, complete }
}

/** Only the text entries of a list; any other entry makes the list incomplete. */
export function stringsAt(i: FactInputs, path: readonly string[]): Listed<string> {
  const l = listAt(i, path)
  const items = l.items.filter((x): x is string => typeof x === 'string')
  return { items, complete: l.complete && items.length === l.items.length }
}

export type Setting<T> = { state: 'value'; value: T } | { state: 'unset' } | { state: 'unknown' }

/** One setting by precedence: the first file that sets it decides; an unreadable file ahead of that makes it unknown. */
export function settingAt<T>(i: FactInputs, path: readonly string[], accept: (v: unknown) => T | null): Setting<T> {
  const ranked = [...i.claudeLayers].sort((a, b) => RANK[a.layer] - RANK[b.layer])
  if (ranked.length === 0) return { state: 'unknown' }
  for (const l of ranked) {
    if (l.state === 'unreadable') return { state: 'unknown' }
    if (l.state !== 'ok') continue
    const v = at(l.settings, path)
    if (v === undefined) continue
    const a = accept(v)
    return a === null ? { state: 'unknown' } : { state: 'value', value: a }
  }
  // No Claude Code settings file at all: the agent may not be there, so "unset" is not claimed.
  return ranked.some((l) => l.state === 'ok') ? { state: 'unset' } : { state: 'unknown' }
}

/** The permission rules of one list (`allow`, `deny`) as text. */
export const rulesAt = (i: FactInputs, list: 'allow' | 'deny'): Listed<string> => stringsAt(i, ['permissions', list])
