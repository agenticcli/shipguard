/**
 * Codex saved command rules (`rules/*.rules` next to each active config layer): is a broad program allowed to run with no
 * question asked? Yes/no only: no rule text leaves this file. The files are the same ones the depth pass reads.
 */
import { posix } from 'node:path'
import type { PlainFact } from '../../../fact-rows/index.js'
import { readInsideProject } from '../../axes.js'
import { walkFiles } from '../../depth-common.js'
import { parseRules, type PrefixRule } from '../../depth-codex.js'
import { trustOf } from '../../resolve-codex.js'
import type { FactInputs, FactProducer } from '../inputs.js'

const KEY = 'perm.codex-rule.broad-allow'

/** Programs that run anything they are given. A rule that allows one of these by name is a wide door. */
const INTERPRETERS = new Set(['bash', 'sh', 'zsh', 'fish', 'dash', 'python', 'python3', 'node', 'perl', 'ruby', 'deno', 'bun', 'pwsh', 'powershell'])
const BROAD = new Set([...INTERPRETERS, 'git', 'curl', 'wget', 'ssh', 'scp', 'rsync', 'sudo', 'docker', 'podman', 'npm', 'npx', 'pnpm', 'yarn', 'pip', 'pip3', 'uv', 'uvx', 'rm', 'env', 'xargs', 'find', 'make', 'gh', 'kubectl'])

const base = (w: string): string => (w.split('/').pop() ?? w).toLowerCase()

/** An allow rule on one broad program by name, or on an interpreter with at most one more word (`bash -c`). */
export function isBroadAllow(r: PrefixRule): boolean {
  if (r.decision !== 'allow') return false
  const first = r.pattern[0] ?? []
  if (r.pattern.length === 1) return first.some((w) => BROAD.has(base(w)))
  if (r.pattern.length === 2) return first.some((w) => INTERPRETERS.has(base(w)))
  return false
}

const cache = new WeakMap<FactInputs, { hit: boolean; complete: boolean } | null>()

function read(i: FactInputs): { hit: boolean; complete: boolean } | null {
  if (cache.has(i)) return cache.get(i) ?? null
  let res: { hit: boolean; complete: boolean } | null = null
  const layers = i.codexLayers
  if (layers !== null && i.reader.listDir !== undefined) {
    const untrusted = trustOf(layers.user, i.projectRoot).state === 'untrusted'
    const dirs = ['/etc/codex', `${i.home}/.codex`]
    if (!untrusted) {
      for (const l of layers.project) {
        const rel = l.file.replace(/\/?\.codex\/config\.toml$/, '')
        dirs.push(`${posix.resolve(i.projectRoot, rel)}/.codex`)
      }
    }
    res = { hit: false, complete: true }
    for (const d of new Set(dirs)) {
      const walk = walkFiles(i.reader, `${d}/rules`, (n) => n.endsWith('.rules'))
      if (walk.blocked.length > 0 || walk.truncated) res.complete = false
      for (const f of walk.files) {
        const t = readInsideProject(i.reader, i.projectRoot, f)
        if (t.state === 'missing') continue
        const rules = t.state === 'ok' ? parseRules(t.text) : null
        if (rules === null) { res.complete = false; continue }
        if (rules.some(isBroadAllow)) res.hit = true
      }
    }
  }
  cache.set(i, res)
  return res
}

const broadAllow: FactProducer = (i) => {
  const r = read(i)
  if (r === null) return []
  const out: PlainFact[] = r.hit ? [{ kind: 'fact', key: KEY, value: 'true' }] : r.complete ? [{ kind: 'fact', key: KEY, value: 'false' }] : []
  return out
}

export const CODEX_RULES_PRODUCERS: readonly FactProducer[] = [broadAllow]
