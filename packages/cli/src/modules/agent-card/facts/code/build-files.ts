/**
 * Build files (`Dockerfile`, Compose files): is a secret typed into an `ARG`, `ENV` or an `environment:` entry?
 * Names and values are tested in memory; nothing from a line leaves this file. Yes/no only.
 */
import type { PlainFact } from '../../../fact-rows/index.js'
import { readInsideProject } from '../../axes.js'
import { classifyEnvValue } from '../../launch-forms.js'
import type { FactInputs, FactProducer } from '../inputs.js'
import { logicalLines } from './startup-ci.js'

const KEY = 'env.build-file-secret-literal'
const COMPOSE_FILES = ['docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml'] as const

const unquote = (v: string): string => {
  const t = v.trim()
  const q = t[0]
  return (q === '"' || q === "'") && t.length >= 2 && t.endsWith(q) ? t.slice(1, -1) : t
}

/** `ARG` or `ENV` lines with `NAME=value` (or the old `ENV NAME value`) where the value is a secret typed in. */
export function dockerfileTypesSecret(text: string): boolean {
  for (const line of logicalLines(text)) {
    const m = /^\s*(ARG|ENV)\s+(.+)$/i.exec(line)
    if (!m) continue
    const rest = m[2]!.trim()
    const pairs = [...rest.matchAll(/([A-Za-z_][A-Za-z0-9_]*)=("[^"]*"|'[^']*'|\S*)/g)].map((x) => [x[1]!, unquote(x[2]!)] as const)
    if (pairs.length === 0 && m[1]!.toUpperCase() === 'ENV') {
      const old = /^([A-Za-z_][A-Za-z0-9_]*)\s+(.+)$/.exec(rest)
      if (old) pairs.push([old[1]!, unquote(old[2]!)])
    }
    if (pairs.some(([n, v]) => v !== '' && classifyEnvValue(n, v) === 'typed-in')) return true
  }
  return false
}

/** `environment:` and `args:` entries of a Compose file: `- NAME=value` or `NAME: value` with a typed-in secret. */
export function composeTypesSecret(text: string): boolean {
  const lines = text.split(/\r?\n/)
  let blockIndent = -1
  for (const l of lines) {
    if (l.trim() === '' || l.trim().startsWith('#')) continue
    const ind = l.length - l.trimStart().length
    if (blockIndent >= 0 && ind <= blockIndent) blockIndent = -1
    if (blockIndent < 0) {
      if (/^\s*(?:environment|args)\s*:\s*(?:#.*)?$/.test(l)) blockIndent = ind
      continue
    }
    const item = /^\s*-\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(l) ?? /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*:\s+(.*)$/.exec(l)
    if (!item) continue
    const v = unquote(item[2]!.replace(/\s+#.*$/, ''))
    if (v !== '' && classifyEnvValue(item[1]!, v) === 'typed-in') return true
  }
  return false
}

const cache = new WeakMap<FactInputs, { docker: string | null; compose: string[]; complete: boolean }>()

function readBuildFiles(i: FactInputs): { docker: string | null; compose: string[]; complete: boolean } {
  const hit = cache.get(i)
  if (hit) return hit
  const res = { docker: null as string | null, compose: [] as string[], complete: true }
  const d = readInsideProject(i.reader, i.projectRoot, `${i.projectRoot}/Dockerfile`)
  if (d.state === 'ok') res.docker = d.text
  else if (d.state !== 'missing') res.complete = false
  for (const f of COMPOSE_FILES) {
    const t = readInsideProject(i.reader, i.projectRoot, `${i.projectRoot}/${f}`)
    if (t.state === 'ok') res.compose.push(t.text)
    else if (t.state !== 'missing') res.complete = false
  }
  cache.set(i, res)
  return res
}

const buildSecret: FactProducer = (i) => {
  const b = readBuildFiles(i)
  const hit = (b.docker !== null && dockerfileTypesSecret(b.docker)) || b.compose.some(composeTypesSecret)
  const out: PlainFact[] = hit ? [{ kind: 'fact', key: KEY, value: 'true' }] : b.complete ? [{ kind: 'fact', key: KEY, value: 'false' }] : []
  return out
}

export const BUILD_FILE_PRODUCERS: readonly FactProducer[] = [buildSecret]
