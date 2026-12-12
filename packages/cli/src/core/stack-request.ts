/**
 * The stack request gate. Detection (core/framework.ts) names every stack it can read; only a stack in this list is sent to
 * the rulebook service and to the public offer. A stack joins the list in the release whose rules for it are proven, never
 * before, so no stack is requested (or claimed) without checks behind it.
 *
 * Held back until then: typescript-generic, postgresql, python-generic, fastapi (PYTHON_STACKS_ON in framework.ts stays
 * false for the same reason). The server still decides which rules of a requested stack are served.
 */
export const REQUESTED_STACKS: ReadonlySet<string> = new Set(['nextjs', 'express', 'prisma', 'supabase', 'react', 'firebase'])

/** The detected names that may be requested, in their order; 'generic' when none may (what a repo with no stack sends). */
export function requestedStacks(names: readonly string[]): string[] {
  const out = names.filter((n) => REQUESTED_STACKS.has(n))
  return out.length > 0 ? out : ['generic']
}
