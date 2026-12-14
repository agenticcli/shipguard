/**
 * A fake signed release for tests: a real manifest, attestation, freshness token and bundle envelope signed with
 * throwaway keys injected into the keyring, so the REAL verifyBundleResponse accepts it. Manifest entries carry
 * `guidanceDigest` when a rule has guidance; the texts travel in a separate top-level `guidance` map, like the server's.
 * Fake data only.
 */
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { canonicalJson, RE2JS_V1_RUNTIME_ID } from '@agenticcli/matcher-contract'
import { sha256 } from '@noble/hashes/sha2.js'
import { _testInjectKeyringEntry, computeSpkiFingerprint } from '../../src/core/crypto.js'
import { guidanceDigest } from '../../src/core/guidance.js'

const hex = (s: string) => Buffer.from(sha256(new TextEncoder().encode(s))).toString('hex')

async function keypair(kid: string, role: 'release-attestation' | 'ci-freshness' | 'bundle') {
  const { privateKey, publicKey } = await globalThis.crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify'])
  const der = Buffer.from(await globalThis.crypto.subtle.exportKey('spki', publicKey)).toString('base64').match(/.{1,64}/g)!.join('\n')
  const pem = `-----BEGIN PUBLIC KEY-----\n${der}\n-----END PUBLIC KEY-----`
  const cleanup = _testInjectKeyringEntry({ kid, role, epoch: 2, expiry: Math.floor(Date.now() / 1000) + 3600, fingerprint: computeSpkiFingerprint(pem), publicKey: pem })
  const sign = async (preimage: string) => Buffer.from(await globalThis.crypto.subtle.sign('Ed25519', privateKey, new TextEncoder().encode(preimage))).toString('base64url')
  return { kid, sign, cleanup }
}

export interface FakeRule {
  id: string
  title: string
  pattern: string
  /** Default: the matcher's own default glob, which does not reach dot folders such as .claude. */
  fileGlob?: string
  action?: 'block' | 'warn'
  /** Default 'pro'. A release needs at least one 'free' rule. */
  tier?: 'free' | 'pro'
  /** The manifest framework of the rule. Default 'generic'. A module token (for example the rows token) names its own. */
  framework?: string
  guidance?: { fix: string; why: string }
}

export interface SignedFixture {
  /** The server reply body (JSON-able). */
  response: Record<string, unknown>
  scanId: string
  floorPath: string
  cleanup: () => void
}

export async function signedGuidanceRelease(opts: {
  rules: FakeRule[]
  scanId?: string
  /** The texts the server SENDS (default: each rule's own guidance). A test changes them after signing to tamper. */
  sentGuidance?: Record<string, unknown> | null
  /** Manifest entries without any guidanceDigest (a release signed before guidance existed). */
  noDigests?: boolean
  /** The stack names the request carried (default `['generic']`): the signed envelope is bound to them. */
  frameworks?: string[]
  /**
   * Which rules the server DELIVERS (default: all). The manifest always lists every rule; the delivered list and the signed
   * expected list hold only these. Used to fake a rows-only answer (token rules only) next to an older server's bigger one.
   */
  deliver?: (rule: FakeRule) => boolean
}): Promise<SignedFixture> {
  const seq = Math.floor(Math.random() * 1e6) + 100
  const scanId = opts.scanId ?? `scan-${seq}`
  const ra = await keypair(`g-ra-${seq}`, 'release-attestation')
  const cf = await keypair(`g-cf-${seq}`, 'ci-freshness')
  const bk = await keypair(`g-bk-${seq}`, 'bundle')
  const rules = opts.rules.map((r) => {
    const obj = {
      action: r.action ?? 'block', blocking: (r.action ?? 'block') === 'block', confidence: 'HIGH', enabled: true, flags: '', framework: r.framework ?? 'generic',
      id: r.id, matcherType: 'pattern', pattern: r.pattern, severity: 'high', tier: r.tier ?? 'pro', title: r.title,
      ...(r.fileGlob ? { fileGlob: r.fileGlob } : {}),
    }
    return { r, obj, hash: hex('shipguard-rule-v1\x00' + canonicalJson(obj)) }
  })
  const delivered = rules.filter(({ r }) => (opts.deliver ?? (() => true))(r))
  const manifest = {
    protocolVersion: '1', releaseId: `rel-${seq}`, releaseSequence: seq, corpusRuleCount: rules.length,
    rules: rules.map(({ r, obj, hash }) => ({
      id: obj.id, executableHash: hash, enabled: true, framework: obj.framework, tier: obj.tier, severity: 'high', matcherType: 'pattern', title: obj.title,
      flags: '', sourceYamlDigest: hex('y' + obj.id),
      ...(r.guidance && !opts.noDigests ? { guidanceDigest: guidanceDigest(r.guidance.fix, r.guidance.why) } : {}),
    })),
    capProfile: { maxFileBytes: 1048576, maxFiles: 1000, maxFindings: 500, maxPatternBytes: 4096, maxPatternsPerRule: 50, maxRules: 500 },
    matcherEngineVersion: 'native-v1', matcherEngineOptions: { LOOKBEHINDS: false }, matcherRuntimeId: RE2JS_V1_RUNTIME_ID,
    contractVersion: '1.0.0', gateBVersion: '1.0.0', gateCVersion: '1.0.0',
  }
  const manifestDigest = hex('shipguard-manifest-v1\x00' + canonicalJson(manifest))
  const now = Math.floor(Date.now() / 1000)
  const attBase = { issuedAt: now, kid: ra.kid, manifestDigest, protocolVersion: '1', releaseId: manifest.releaseId, releaseSequence: seq }
  const corpusAttestation = { ...attBase, signature: await ra.sign('shipguard-attestation-v1\x00' + canonicalJson(attBase)) }
  const freshBase = { expiresAt: now + 86400, issuedAt: now, kid: cf.kid, manifestDigest, protocolVersion: '1', releaseId: manifest.releaseId, sequence: seq }
  const freshnessTok = { ...freshBase, signature: await cf.sign('shipguard-freshness-v1\x00' + canonicalJson(freshBase)) }
  const frameworks = opts.frameworks ?? ['generic']
  const options = {}
  const requestDigest = hex(canonicalJson({ frameworks, options, scanId }))
  const selection = { tiers: ['free', 'pro'], categories: null }
  const envBase: Record<string, unknown> = {
    exp: now + 600, expectedRuleSet: delivered.map(({ obj, hash }) => ({ id: obj.id, executableHash: hash })), frameworks, iat: now, kid: bk.kid,
    manifestDigest, options, protocolVersion: '2', releaseId: manifest.releaseId, requestDigest, scanId, sequence: seq, selection,
  }
  const bundleEnvelope = { ...envBase, signature: await bk.sign('shipguard-bundle-v1\x00' + canonicalJson(envBase)) }
  const ownTexts = Object.fromEntries(rules.filter(({ r }) => r.guidance).map(({ r }) => [r.id, r.guidance]))
  const sent = opts.sentGuidance === undefined ? ownTexts : opts.sentGuidance
  const response: Record<string, unknown> = {
    fullManifest: manifest, corpusAttestation, freshnessTok, selectedRules: delivered.map(({ obj }) => obj), bundleEnvelope,
    ...(sent !== null ? { guidance: sent } : {}),
  }
  const floorPath = path.join(os.tmpdir(), `sg-guidance-floor-${seq}.json`)
  return { response, scanId, floorPath, cleanup: () => { ra.cleanup(); cf.cleanup(); bk.cleanup(); fs.rmSync(floorPath, { force: true }) } }
}
