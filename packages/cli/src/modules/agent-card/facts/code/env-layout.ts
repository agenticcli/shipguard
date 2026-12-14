/**
 * Layout checks around env files and agent keys, from names and settings only. An env file is never opened: the root
 * listing gives names, the Claude Code settings give `env` names and values (values are compared in memory, never kept).
 * Yes/no facts only.
 */
import type { PlainFact } from '../../../fact-rows/index.js'
import { scrubSecretShapes } from '../../../../core/redact.js'
import { asObject } from '../../mode.js'
import type { FactInputs, FactProducer } from '../inputs.js'
import { inRoot, scan } from './env-files.js'
import { settingAt } from './settings-read.js'

const fact = (key: string, value: string): PlainFact[] => [{ kind: 'fact', key, value }]
const yesNo = (b: boolean): string => (b ? 'true' : 'false')

const EXAMPLE_WORDS = new Set(['example', 'sample', 'template', 'dist', 'defaults'])
const isExampleName = (lower: string): boolean => (lower === '.env' || lower.startsWith('.env.') || lower.endsWith('.env')) && lower.split('.').some((p) => EXAMPLE_WORDS.has(p))
const MANAGER_NAMES = new Set(['.sops.yaml', '.sops.yml', 'doppler.yaml', '.doppler.yaml', '.infisical.json', 'vault-agent.hcl'])
const NOTE_NAMES = new Set(['secrets.md', 'secrets.txt', 'secrets', 'secrets-inventory.md', 'secrets-rotation.md'])

const presence = (key: string, pick: (lower: string) => boolean): FactProducer => (i) => {
  const found = inRoot(scan(i), (n) => pick(n.toLowerCase()))
  return found === null ? [] : fact(key, yesNo(found))
}

/** The same name set in the `env` block of two settings files, with different values. Values stay in memory. */
const sameNameTwoLayers: FactProducer = (i) => {
  const seen = new Map<string, Set<string>>()
  let readable = false
  let ok = true
  for (const l of i.claudeLayers) {
    if (l.state === 'unreadable') { ok = false; continue }
    if (l.state !== 'ok') continue
    readable = true
    for (const [name, value] of Object.entries(asObject(asObject(l.settings)['env']))) {
      const v = typeof value === 'string' ? value : JSON.stringify(value)
      const set = seen.get(name) ?? new Set<string>()
      set.add(`${l.layer}\u0000${v}`)
      seen.set(name, set)
    }
  }
  if (!readable) return []
  for (const set of seen.values()) {
    const layers = new Set([...set].map((x) => x.split('\u0000')[0]))
    const values = new Set([...set].map((x) => x.split('\u0000')[1]))
    if (layers.size > 1 && values.size > 1) return fact('env.same-name-different-value-in-layers', 'true')
  }
  return ok ? fact('env.same-name-different-value-in-layers', 'false') : []
}

/** `apiKeyHelper` should be a command; a value shaped like a key (or a long bare token) is the key itself. */
export function looksLikeKey(value: string): boolean {
  const v = value.trim()
  if (scrubSecretShapes(v) !== v) return true
  return /^[A-Za-z0-9_\-.=+]{24,}$/.test(v) && /\d/.test(v) && /[A-Za-z]/.test(v) && !/\.(?:sh|py|js|rb|exe)$/i.test(v)
}

const apiKeyHelperLiteral: FactProducer = (i: FactInputs) => {
  const s = settingAt(i, ['apiKeyHelper'], (v) => (typeof v === 'string' ? v : null))
  if (s.state === 'unknown') return []
  if (s.state === 'unset') return fact('key.api-key-helper-literal', 'false')
  return fact('key.api-key-helper-literal', yesNo(looksLikeKey(s.value)))
}

export const ENV_LAYOUT_PRODUCERS: readonly FactProducer[] = [
  presence('env.example-file-present', isExampleName),
  presence('env.secret-manager-config-present', (n) => MANAGER_NAMES.has(n)),
  presence('env.inventory-note-present', (n) => NOTE_NAMES.has(n)),
  sameNameTwoLayers,
  apiKeyHelperLiteral,
]
