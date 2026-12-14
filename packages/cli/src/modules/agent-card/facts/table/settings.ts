/** Fact table lines: agent permissions, sandbox and network settings. See ../table.ts for the line shape. */
import { parseRule } from '../../run-anything.js'
import type { ItemTest, TableLine } from '../table.js'

/** A path that names a whole drive or the home folder: `~`, `/`, `C:\`. */
const broadPath: ItemTest = (v) => {
  if (typeof v !== 'string') return null
  const s = v.trim()
  return s === '~' || s === '~/' || /^[/\\]+$/.test(s) || /^[A-Za-z]:[/\\]*$/.test(s)
}

/** A wildcard that names every host, or a whole top-level name (`*`, `*.com`). */
const wildcardHost: ItemTest = (v) => (typeof v === 'string' ? /^\*(\.[A-Za-z0-9-]+)?$/.test(v.trim()) : null)

const denyBash: ItemTest = (v) => {
  if (typeof v !== 'string') return null
  return parseRule(v)?.tool === 'Bash'
}

const webFetchAnywhere: ItemTest = (v) => {
  if (typeof v !== 'string') return null
  const p = parseRule(v)
  if (p === null || p.tool !== 'WebFetch') return false
  const s = (p.spec ?? '').trim()
  return s === '' || s === '*' || s === 'domain:*'
}

export const SETTINGS_LINES: readonly TableLine[] = [
  {
    // The followed value is "true": the setup that is not followed reads "false".
    fact: 'perm.bash-deny-present', source: 'claude', path: ['permissions', 'deny'], op: 'anyItem', test: denyBash, expect: 'false',
  },
  {
    fact: 'net.allowed-domains.wildcard', source: 'claude', path: ['sandbox', 'network', 'allowedDomains'], op: 'anyItem', test: wildcardHost,
  },
  {
    fact: 'net.additional-dirs-broad', source: 'claude', path: ['permissions', 'additionalDirectories'], op: 'anyItem', test: broadPath,
  },
  {
    fact: 'sandbox.write-root-broad', source: 'claude', path: ['sandbox', 'filesystem', 'allowWrite'], op: 'anyItem', test: broadPath,
  },
  {
    fact: 'sandbox.write-root-broad', source: 'codex', path: ['sandbox_workspace_write', 'writable_roots'], op: 'anyItem', test: broadPath,
  },
  {
    fact: 'net.webfetch-unscoped', source: 'claude', path: ['permissions', 'allow'], op: 'anyItem', test: webFetchAnywhere,
  },
  {
    // Off unless set: the vendor default.
    fact: 'net.local-binding-allowed', source: 'claude', path: ['sandbox', 'network', 'allowLocalBinding'], op: 'value', unset: 'false',
  },
]
