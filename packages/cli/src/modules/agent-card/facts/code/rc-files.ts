/**
 * Shell start-up files in the home folder (after the person's yes): is a secret typed straight into an `export` line?
 * Names are tested in memory; no name, value or line leaves this file. Yes/no only.
 */
import type { PlainFact } from '../../../fact-rows/index.js'
import { classifyEnvValue } from '../../launch-forms.js'
import type { FactInputs, FactProducer } from '../inputs.js'

const KEY = 'env.rc-secret-export'
export const RC_FILES = ['.bashrc', '.bash_profile', '.profile', '.zshrc', '.zprofile', '.zshenv'] as const

const EXPORT = /^\s*(?:export|declare\s+-x|typeset\s+-x)\s+([A-Za-z_][A-Za-z0-9_]*)=(.*)$/

/** One `export NAME=value` line where the value is a secret typed in (not a variable, a command or empty). */
export function exportsTypedSecret(text: string): boolean {
  for (const raw of text.split(/\r?\n/)) {
    const m = EXPORT.exec(raw)
    if (!m) continue
    let v = m[2]!.replace(/\s+#.*$/, '').trim()
    const q = v[0]
    if ((q === '"' || q === "'") && v.endsWith(q) && v.length >= 2) v = v.slice(1, -1)
    if (v === '' || v.includes('$(') || v.includes('`')) continue
    if (classifyEnvValue(m[1]!, v) === 'typed-in') return true
  }
  return false
}

const cache = new WeakMap<FactInputs, { texts: string[]; complete: boolean }>()

/** The text of each shell start-up file; incomplete when one could not be read (also when the home folder is not allowed) or when none was found. */
export function readRcFiles(i: FactInputs): { texts: string[]; complete: boolean } {
  const hit = cache.get(i)
  if (hit) return hit
  const res = { texts: [] as string[], complete: true }
  if (!i.homeRead) res.complete = false
  else {
    for (const f of RC_FILES) {
      const t = i.reader.readText(`${i.home}/${f}`)
      if (t.state === 'ok') res.texts.push(t.text)
      else if (t.state !== 'missing') res.complete = false
    }
    // No start-up file found (another shell, or none): nothing was read, so no producer may say "false".
    if (res.texts.length === 0) res.complete = false
  }
  cache.set(i, res)
  return res
}

const rcExport: FactProducer = (i) => {
  const r = readRcFiles(i)
  const hit = r.texts.some(exportsTypedSecret)
  const out: PlainFact[] = hit ? [{ kind: 'fact', key: KEY, value: 'true' }] : r.complete ? [{ kind: 'fact', key: KEY, value: 'false' }] : []
  return out
}

export const RC_PRODUCERS: readonly FactProducer[] = [rcExport]
