/**
 * agent-card/facts/code/mcp-url.ts: small yes/no helpers over tool server entries (a URL's scheme and host, header key names).
 * Pure; a URL or a header value is looked at and dropped, never returned.
 */
import { asObject } from '../../mode.js'

/** Hosts that stay on this machine. */
function isLoopback(host: string): boolean {
  const h = host.toLowerCase()
  return h === 'localhost' || h.endsWith('.localhost') || h === '[::1]' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)
}

/**
 * Is this text an http:// address (not https) to a host outside this machine?
 * null = it starts with http:// but the host is a placeholder we cannot read (so it cannot be judged).
 */
export function plainHttpUrl(text: string): boolean | null {
  const m = /^\s*http:\/\/(?:[^@/?#\s]*@)?(\[[^\]]*\]|[^:/?#\s]*)/i.exec(text)
  if (m === null) return false
  const host = m[1] ?? ''
  if (host === '' || /[$%{}]/.test(host)) return null
  return !isLoopback(host)
}

/** A value that should be a URL string: plain http to a non-loopback host? Absent = false; another type = cannot judge. */
export function plainHttpValue(v: unknown): boolean | null {
  if (v === undefined) return false
  return typeof v === 'string' ? plainHttpUrl(v) : null
}

/** The lower-case key names of an object (never the values). */
export function keyNames(v: unknown): string[] {
  return Object.keys(asObject(v)).map((k) => k.toLowerCase())
}

/** Does an object have a key with this name, in any letter case? */
export const hasKeyNamed = (v: unknown, name: string): boolean => keyNames(v).includes(name.toLowerCase())

/** A remote tool server writes an address (`url`); a launched one writes a command. */
export const isRemote = (entry: Record<string, unknown>): boolean => typeof entry['url'] === 'string' && entry['url'] !== ''
