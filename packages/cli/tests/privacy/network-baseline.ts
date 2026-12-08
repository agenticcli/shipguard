/**
 * The network surface of the 0.14.0 CLI, written down once. The privacy gate compares the source tree and every recorded run
 * with it: a call, host, path, field or dependency that is not listed here is new, and a new one needs a decision.
 */

/** The only places that call `fetch(`: file under src/ -> number of calls. */
export const FETCH_CALL_SITES: Readonly<Record<string, number>> = {
  'commands/login.ts': 2,
  'core/auth.ts': 2,
  'core/jwks.ts': 1,
  'core/plan-client.ts': 1,
  'core/pro-scanner.ts': 1,
  'core/telemetry.ts': 1,
}

/** Every `http(s)://host` literal in the code lines of src/ (comments left out). */
export const URL_HOSTS: readonly string[] = ['https://agenticcli.dev', 'https://github.com', 'https://json-schema.org', 'https://schemastore.azurewebsites.net']

/** Every `/api/...` or `/.well-known/...` path literal in the code lines of src/ (the /api/webhooks and /api/x ones are example text in check messages, not calls). */
export const API_PATHS: readonly string[] = [
  '/.well-known/jwks.json', '/api/agent/exchange', '/api/auth/device', '/api/auth/device/refresh', '/api/auth/device/token', '/api/cli-telemetry',
  '/api/cli/v1/offer', '/api/rules/fetch', '/api/user/me', '/api/webhooks/', '/api/webhooks/stripe/route.ts', '/api/x/route.ts',
]

/** The calls the CLI can make on the wire. A recorded request must match one of these, and only the telemetry one with telemetry on. */
export const WIRE_CALLS: ReadonlyArray<{ name: string; host: string; path: string; needs: 'telemetry' | 'sign-in' | 'login' | 'signed-out terminal' }> = [
  { name: 'usage ping', host: 'agenticcli.dev', path: '/api/cli-telemetry', needs: 'telemetry' },
  { name: 'rulebook', host: 'agenticcli.dev', path: '/api/rules/fetch', needs: 'sign-in' },
  { name: 'key exchange', host: 'agenticcli.dev', path: '/api/agent/exchange', needs: 'sign-in' },
  { name: 'token refresh', host: 'agenticcli.dev', path: '/api/auth/device/refresh', needs: 'sign-in' },
  { name: 'account', host: 'agenticcli.dev', path: '/api/user/me', needs: 'sign-in' },
  { name: 'signing keys', host: 'agenticcli.dev', path: '/.well-known/jwks.json', needs: 'sign-in' },
  { name: 'weekly public offer (stack names only)', host: 'agenticcli.dev', path: '/api/cli/v1/offer', needs: 'signed-out terminal' },
  { name: 'device login', host: 'agenticcli.dev', path: '/api/auth/device', needs: 'login' },
  { name: 'device token', host: 'agenticcli.dev', path: '/api/auth/device/token', needs: 'login' },
]

export const PROD_TELEMETRY_URL = 'https://agenticcli.dev/api/cli-telemetry'

/** The keys of a usage ping body (scan, schema 5) and of a lifecycle ping (schema 3); `traffic` is optional on both. */
export const SCAN_PING_KEYS = ['schema', 'eventId', 'installId', 'cliVersion', 'provenance', 'verdict', 'durationBucket', 'ci', 'agent', 'interactive', 'output', 'gateKind', 'traffic']
export const LIFECYCLE_PING_KEYS = ['schema', 'event', 'eventId', 'installId', 'cliVersion', 'provenance', 'ci', 'traffic']

/** Runtime dependencies of the 0.14.0 package. A new one could bring a new network path. */
export const DEPENDENCIES: readonly string[] = ['@noble/hashes', 'chalk', 'commander', 'fast-glob', 'minimatch', 're2js', 'yaml']

/**
 * Request body keys of the rulebook request: the stack names (a switched-on module adds its own token name), the optional
 * category filter, the scan id, and `wantsGuidance` (a true flag; new since 0.14.0, carries no content).
 */
export const RULEBOOK_BODY_KEYS: readonly string[] = ['categories', 'frameworks', 'scanId', 'wantsGuidance']
