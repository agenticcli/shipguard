/**
 * Workflow-file checks that touch secrets: a secret echoed or placed on a command line, a secret written to the job
 * environment file, an outside action not pinned to a full commit hash, and a missing or write-everything token scope.
 * Text patterns only. Yes/no facts only: no line or name leaves this file.
 */
import type { PlainFact } from '../../../fact-rows/index.js'
import type { FactInputs, FactProducer } from '../inputs.js'
import { logicalLines } from './startup-ci.js'
import { readWorkflows } from './startup-workflows.js'

const yesNo = (key: string, hit: boolean, complete: boolean): PlainFact[] =>
  hit ? [{ kind: 'fact', key, value: 'true' }] : complete ? [{ kind: 'fact', key, value: 'false' }] : []

const SECRET_EXPR = /\$\{\{\s*secrets\.[A-Za-z0-9_]+\s*\}\}/

/** A secret expression echoed or printed, used as a program argument in a `run` line, or written to the job's env or output file. */
export function exposesSecretInRun(text: string): boolean {
  for (const l of logicalLines(text)) {
    if (!SECRET_EXPR.test(l)) continue
    if (/^\s*(?:-\s+)?(?:run\s*:\s*)?(?:\|[-+]?\s*)?(?:sudo\s+)?(?:echo|printf|cat)\b/.test(l)) return true
    if (/\b(?:echo|printf)\b[^\n]*\$\{\{\s*secrets\./.test(l)) return true
    if (/>>\s*"?\$\{?GITHUB_(?:ENV|OUTPUT)\}?"?/.test(l)) return true
    // A secret as a flag value on a command line (`--token ${{ secrets.X }}`, `curl -u user:${{ secrets.X }}`).
    if (/^\s*(?:-\s+)?[A-Za-z_-]+\s*:\s*['"]?\$\{\{/.test(l)) continue
    if (/(?:^|\s)-{1,2}[A-Za-z][\w-]*(?:=|\s+)\S*\$\{\{\s*secrets\./.test(l)) return true
  }
  return false
}

const HASH = /^[0-9a-f]{40}$/i

/** `uses: owner/repo@ref` from another owner where the ref is not a 40-hex commit hash (local `./` and `docker://` are skipped). */
export function hasUnpinnedAction(text: string): boolean {
  for (const l of text.split(/\r?\n/)) {
    const m = /^\s*(?:-\s+)?uses:\s*['"]?([^\s'"#]+)/.exec(l)
    if (!m) continue
    const ref = m[1]!
    if (ref.startsWith('./') || ref.startsWith('docker://')) continue
    const at = ref.lastIndexOf('@')
    if (at < 0) return true
    if (!HASH.test(ref.slice(at + 1))) return true
  }
  return false
}

/** No `permissions:` line at all, or `write-all`: the job token gets the repository default. */
export function tokenScopeBroad(text: string): boolean {
  if (/^\s*permissions\s*:\s*write-all\s*(?:#.*)?$/m.test(text)) return true
  return !/^\s*permissions\s*:/m.test(text)
}

const over = (key: string, test: (t: string) => boolean): FactProducer => (i: FactInputs) => {
  const w = readWorkflows(i)
  return yesNo(key, w.texts.some(test), w.complete && w.texts.length > 0)
}

export const ENV_CI_PRODUCERS: readonly FactProducer[] = [
  over('env.workflow-secret-in-command', exposesSecretInRun),
  over('env.workflow-action-not-pinned', hasUnpinnedAction),
  over('env.workflow-token-scope-broad', tokenScopeBroad),
]
