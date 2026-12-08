/**
 * guidance.ts: the fix and why text of a served rule, protected by the signed release.
 *
 * The signed rule itself carries no fix or why (its hash covers a fixed field list). Instead each signed manifest entry
 * has one extra key, `guidanceDigest`, and the texts arrive in a separate top-level `guidance` map (rule id to
 * {fix, why}) that the server adds only when the request asks for it. A text is used only when the digest of
 * what arrived equals the signed digest; anything else is dropped, never trusted, and never fails the scan.
 *
 * Digest (the server computes the same bytes): lowercase hex sha256 of
 *   utf8("shipguard-guidance-v1") 0x00, then for fix and then why: uint32 big-endian byte length + the NFC-normalised
 *   UTF-8 bytes of the text. No trimming, no whitespace changes.
 */
import { createHash } from 'node:crypto'
import { safeServerText } from './safe-text.js'

export const GUIDANCE_DOMAIN = 'shipguard-guidance-v1'
/** Longest fix or why text accepted, in characters. A longer text is dropped, not cut. */
export const GUIDANCE_TEXT_MAX = 4000

const DIGEST_RE = /^[0-9a-f]{64}$/

export interface Guidance {
  fix?: string
  why?: string
}

export function guidanceDigest(fix: string, why: string): string {
  const h = createHash('sha256')
  h.update(Buffer.from(GUIDANCE_DOMAIN, 'utf8'))
  h.update(Buffer.from([0]))
  for (const text of [fix, why]) {
    const bytes = Buffer.from(text.normalize('NFC'), 'utf8')
    const len = Buffer.alloc(4)
    len.writeUInt32BE(bytes.length, 0)
    h.update(len)
    h.update(bytes)
  }
  return h.digest('hex')
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** rule id to signed `guidanceDigest`, read from the manifest entries. An entry with no valid digest is absent. */
export function manifestGuidanceDigests(fullManifest: unknown): Map<string, string> {
  const out = new Map<string, string>()
  const rules = isRecord(fullManifest) ? fullManifest['rules'] : undefined
  if (!Array.isArray(rules)) return out
  for (const entry of rules) {
    if (!isRecord(entry)) continue
    const id = entry['id']
    const digest = entry['guidanceDigest']
    if (typeof id === 'string' && typeof digest === 'string' && DIGEST_RE.test(digest)) out.set(id, digest)
  }
  return out
}

/**
 * Check the `guidance` map of a response against the signed digests. Returns the entries that match (text already
 * through safe-text) and how many were dropped. Never throws.
 */
export function acceptGuidance(raw: unknown, digests: ReadonlyMap<string, string>): { accepted: Map<string, Guidance>; dropped: number } {
  const accepted = new Map<string, Guidance>()
  if (!isRecord(raw)) return { accepted, dropped: 1 }
  let dropped = 0
  for (const [id, entry] of Object.entries(raw)) {
    const signed = digests.get(id)
    if (signed === undefined || !isRecord(entry)) { dropped++; continue }
    const fix = entry['fix']
    const why = entry['why']
    if (typeof fix !== 'string' || typeof why !== 'string' || fix.length > GUIDANCE_TEXT_MAX || why.length > GUIDANCE_TEXT_MAX) { dropped++; continue }
    if (guidanceDigest(fix, why) !== signed) { dropped++; continue }
    // The digest matched, so this is the release's own wording: keep file names like setup.sh; still no links or control characters.
    const cleanFix = safeServerText(fix, GUIDANCE_TEXT_MAX, { keepFileNames: true })
    const cleanWhy = safeServerText(why, GUIDANCE_TEXT_MAX, { keepFileNames: true })
    if (cleanFix === null && cleanWhy === null) continue
    accepted.set(id, { ...(cleanFix !== null ? { fix: cleanFix } : {}), ...(cleanWhy !== null ? { why: cleanWhy } : {}) })
  }
  return { accepted, dropped }
}
