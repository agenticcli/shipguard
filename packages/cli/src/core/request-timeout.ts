/**
 * request-timeout.ts: the one time limit for every request the sign-in, plan and rulebook paths make to the service.
 *
 * A stalled network must never leave a command waiting for minutes: after 20 seconds the request is cut off and the caller
 * says so in plain words. The limit covers the whole answer (headers and body).
 */

export const REQUEST_TIMEOUT_SECONDS = 20
export const REQUEST_TIMEOUT_MS = REQUEST_TIMEOUT_SECONDS * 1000

/** A fresh signal that aborts after the request limit. One per request: never share one between two requests. */
export function requestSignal(): AbortSignal {
  return AbortSignal.timeout(REQUEST_TIMEOUT_MS)
}

/** True when `err` is the request limit firing (the platform names it TimeoutError; a manual abort is AbortError). */
export function isTimeoutError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false
  const name = (err as { name?: unknown }).name
  if (name === 'TimeoutError' || name === 'AbortError') return true
  const cause = (err as { cause?: unknown }).cause
  return cause !== undefined && cause !== err && isTimeoutError(cause)
}

/** A request that was cut off at the limit. The message is the plain line shown to the person. */
export class RequestTimedOutError extends Error {
  readonly timedOut = true
  constructor(what: string) {
    super(timeoutLine(what))
    this.name = 'RequestTimedOutError'
  }
}

/** The plain line for a request that did not answer in time. `what` is the service part, for example "The rulebook service". */
export function timeoutLine(what: string): string {
  return `${what} did not answer within ${REQUEST_TIMEOUT_SECONDS} seconds.`
}
