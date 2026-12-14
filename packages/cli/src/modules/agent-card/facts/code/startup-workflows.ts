/**
 * Facts from the project's CI workflow files (`.github/workflows/*.yml`): which inputs a repo passes to the two coding
 * agents' actions. Line patterns only, no YAML engine. Each file is read once per run (the packages list shares the read).
 * Input values are tested and dropped: only input names and short plain words leave.
 */
import type { PlainFact } from '../../../fact-rows/index.js'
import { plainValue } from '../../row-facts.js'
import { readInsideProject } from '../../axes.js'
import type { FactInputs, FactProducer } from '../inputs.js'
import type { PackageFact } from '../packages.js'

export const CC_ACTION = 'anthropics/claude-code-action'
export const CODEX_ACTION = 'openai/codex-action'

export interface WorkflowUse {
  action: string
  /** The text after `@` (a tag, a branch or a commit id); empty when none. */
  ref: string
  inputs: { name: string; value: string }[]
}

/** `texts` holds each workflow file's text (memory only), for the line checks in startup-ci.ts. */
export interface WorkflowRead { uses: WorkflowUse[]; complete: boolean; texts: string[] }

const USES = /^(\s*(?:-\s+)?)uses:\s*['"]?([^\s'"#]+)/
const KV = /^\s*([A-Za-z_][\w-]*)\s*:\s*(.*)$/

const indentOf = (l: string): number => l.length - l.trimStart().length
const skippable = (l: string): boolean => l.trim() === '' || l.trim().startsWith('#')

function unquote(raw: string): string {
  const t = raw.trim()
  const q = t[0]
  if ((q === '"' || q === "'") && t.length >= 2 && t.endsWith(q)) return t.slice(1, -1)
  return t.replace(/(^|\s)#.*$/, '').trim()
}

/** The uses of the two actions in one workflow text, with the inputs set under `with:`. */
export function parseWorkflow(text: string): WorkflowUse[] {
  const lines = text.split(/\r?\n/)
  const out: WorkflowUse[] = []
  for (let n = 0; n < lines.length; n++) {
    const m = USES.exec(lines[n]!)
    if (!m) continue
    const at = m[2]!.indexOf('@')
    const action = (at < 0 ? m[2]! : m[2]!.slice(0, at)).toLowerCase()
    if (action !== CC_ACTION && action !== CODEX_ACTION) continue
    const col = m[1]!.length
    // The step: the lines around the uses line that sit at its column or deeper.
    let lo = n
    // A step that opens with `- uses:` starts on this line; otherwise it began at a `- ` line above, at a smaller column.
    while (!m[1]!.includes('-') && lo > 0 && (skippable(lines[lo - 1]!) || indentOf(lines[lo - 1]!) >= col)) lo--
    let hi = n
    while (hi + 1 < lines.length && (skippable(lines[hi + 1]!) || indentOf(lines[hi + 1]!) >= col)) hi++
    const inputs: { name: string; value: string }[] = []
    let inWith = false
    let blockOver = -1
    for (let j = lo; j <= hi; j++) {
      const l = lines[j]!
      if (j === n || skippable(l)) continue
      const ind = indentOf(l)
      if (blockOver >= 0 && ind > blockOver) continue
      blockOver = -1
      if (ind === col) { inWith = /^with:\s*(#.*)?$/.test(l.trim()); continue }
      if (!inWith || ind < col) continue
      const kv = KV.exec(l)
      if (!kv) continue
      const value = unquote(kv[2]!)
      if (/^[|>][+-]?\d?$/.test(value)) { blockOver = ind; inputs.push({ name: kv[1]!, value: '' }); continue }
      inputs.push({ name: kv[1]!, value })
    }
    out.push({ action, ref: at < 0 ? '' : m[2]!.slice(at + 1), inputs })
  }
  return out
}

const cache = new WeakMap<FactInputs, WorkflowRead>()

/** Every use of the two actions in the project's workflow files; each file is read once per run. */
export function readWorkflows(i: FactInputs): WorkflowRead {
  const hit = cache.get(i)
  if (hit) return hit
  const res: WorkflowRead = { uses: [], complete: true, texts: [] }
  const dir = `${i.projectRoot}/.github/workflows`
  const l = i.reader.listDir === undefined ? ({ state: 'unreadable', why: 'no listing' } as const) : i.reader.listDir(dir)
  if (l.state === 'unreadable') res.complete = false
  else if (l.state === 'ok') {
    if (l.cut) res.complete = false
    for (const e of l.entries) {
      if (!/\.ya?ml$/i.test(e.name)) continue
      if (e.kind !== 'file') { res.complete = false; continue }
      const t = readInsideProject(i.reader, i.projectRoot, `${dir}/${e.name}`)
      if (t.state === 'missing') continue
      if (t.state !== 'ok') { res.complete = false; continue }
      res.uses.push(...parseWorkflow(t.text))
      res.texts.push(t.text)
    }
  }
  cache.set(i, res)
  return res
}

const WILD_TOOL = /^(?:\*|[A-Za-z]+\(\*\)|[A-Za-z]+\(\*:\*\))$/

/** A wildcard that opens an input wide: every bot or user (`*`), or every tool (`*`, `Bash(*)`). */
function wildcard(name: string, value: string): boolean {
  if (name === 'allowed_bots' || name === 'allowed_non_write_users') return value.trim() === '*'
  if (name === 'allowed_tools') return value.split(/[,\s]+/).some((t) => WILD_TOOL.test(t))
  return false
}

const CODEX_PAIRS = new Set(['safety-strategy', 'sandbox', 'allow-bots'])

export const startupWorkflows: FactProducer = (i) => {
  const w = readWorkflows(i)
  const out: PlainFact[] = []
  const add = (key: string, value: string | null): void => { if (value !== null) out.push({ kind: 'fact', key, value }) }
  const cc = w.uses.filter((u) => u.action === CC_ACTION)
  const names = new Set<string>()
  for (const u of cc) for (const x of u.inputs) { const p = plainValue(x.name); if (p !== null) names.add(p) }
  for (const n of [...names].sort()) add('trust.ci.cc-action.input', n)
  if (names.size === 0 && w.complete) add('trust.ci.cc-action.input', ':none')
  const wild = cc.some((u) => u.inputs.some((x) => wildcard(x.name, x.value)))
  if (wild) add('trust.ci.cc-action.wildcard-value', 'true')
  else if (w.complete) add('trust.ci.cc-action.wildcard-value', 'false')

  const pairs = new Set<string>()
  let plain = true
  for (const u of w.uses.filter((x) => x.action === CODEX_ACTION)) {
    for (const x of u.inputs) {
      if (!CODEX_PAIRS.has(x.name)) continue
      const p = plainValue(`${x.name}:${x.value}`)
      if (p === null) plain = false
      else pairs.add(p)
    }
  }
  for (const p of [...pairs].sort()) add('trust.ci.codex-action.input', p)
  if (pairs.size === 0 && w.complete && plain) add('trust.ci.codex-action.input', ':none')
  return out
}

/** The claude-code-action package from `uses:` lines: an exact version tag gives the version, anything else none. */
export function workflowPackages(i: FactInputs): PackageFact[] {
  const out: PackageFact[] = []
  const seen = new Set<string>()
  for (const u of readWorkflows(i).uses) {
    if (u.action !== CC_ACTION) continue
    const m = /^v?(\d+\.\d+\.\d+)$/.exec(u.ref)
    const version = m ? m[1]! : null
    const id = `${version ?? ''}`
    if (seen.has(id)) continue
    seen.add(id)
    out.push({ name: CC_ACTION, version })
  }
  return out
}
