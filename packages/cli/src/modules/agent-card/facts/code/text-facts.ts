/**
 * Facts from text patterns in skills, skill scripts and instruction files (hidden blocks, credential reads, data sent out,
 * unpinned installs, risky shell, authority wording, fetch-and-run, an agent allowed to write its own instruction files, a
 * skill with no recorded source). Only yes/no leaves; the text stays in memory. A list that was not read in full gives no
 * "false". Skill scripts are listed per skill folder (`scripts/`), a few files each; a file that cannot be read is not guessed.
 */
import { posix } from 'node:path'
import type { PlainFact } from '../../../fact-rows/index.js'
import { parseRule } from '../../run-anything.js'
import type { FactInputs, FactProducer, RawMarkdown } from '../inputs.js'
import { readInstructions } from './startup-instr.js'
import { rulesAt, settingAt } from './settings-read.js'
import {
  claimsAuthority, fetchesRemoteCode, hasHiddenBlock, hasRiskyShell, hasUnpinnedInstall, isScriptName, readsCredentialPaths, sendsDataOut,
} from './text-patterns.js'

const MAX_SKILLS = 40
const MAX_SCRIPTS = 12

const fact = (key: string, value: string): PlainFact => ({ kind: 'fact', key, value })
const yesNo = (key: string, hit: boolean, complete: boolean): PlainFact[] => (hit ? [fact(key, 'true')] : complete ? [fact(key, 'false')] : [])

const skills = (i: FactInputs): RawMarkdown[] => i.markdown.items.filter((m) => m.kind === 'skill')

export interface ScriptRead { texts: string[]; complete: boolean }
const scriptCache = new WeakMap<FactInputs, ScriptRead>()

/** The bundled scripts of every skill (`<skill folder>/scripts/*`), read once per run. */
export function readScripts(i: FactInputs): ScriptRead {
  const hit = scriptCache.get(i)
  if (hit) return hit
  const res: ScriptRead = { texts: [], complete: i.markdown.complete }
  const list = skills(i)
  if (list.length > MAX_SKILLS) res.complete = false
  for (const m of list.slice(0, MAX_SKILLS)) {
    const dir = `${posix.dirname(m.abs)}/scripts`
    const l = i.reader.listDir === undefined ? ({ state: 'unreadable', why: 'no listing' } as const) : i.reader.listDir(dir)
    if (l.state === 'missing') continue
    if (l.state === 'unreadable') { res.complete = false; continue }
    if (l.cut) res.complete = false
    let taken = 0
    for (const e of l.entries) {
      if (!isScriptName(e.name)) continue
      if (e.kind !== 'file') { res.complete = false; continue }
      if (taken >= MAX_SCRIPTS) { res.complete = false; break }
      taken++
      const t = i.reader.readText(`${dir}/${e.name}`)
      if (t.state === 'ok') res.texts.push(t.text)
      else res.complete = false
    }
  }
  scriptCache.set(i, res)
  return res
}

/** A skill file (or command file) holds a block meant to be unseen: a long HTML comment or an encoded blob. */
const hiddenBlock: FactProducer = (i) => {
  const hit = i.markdown.items.filter((m) => m.kind !== 'agent').some((m) => hasHiddenBlock(m.body))
  return yesNo('skill.hidden-block', hit, i.markdown.complete)
}

const credentialRead: FactProducer = (i) => {
  const s = readScripts(i)
  const hit = i.markdown.items.some((m) => readsCredentialPaths(m.body)) || s.texts.some(readsCredentialPaths)
  return yesNo('skill.credential-path-read', hit, i.markdown.complete && s.complete)
}

const sendsOut: FactProducer = (i) => {
  const s = readScripts(i)
  const hit = i.markdown.items.some((m) => sendsDataOut(m.body)) || s.texts.some(sendsDataOut)
  return yesNo('skill.sends-data-out', hit, i.markdown.complete && s.complete)
}

const scriptUnpinned: FactProducer = (i) => {
  const s = readScripts(i)
  return yesNo('skill.script-unpinned-dependency', s.texts.some(hasUnpinnedInstall), s.complete)
}

const scriptRisky: FactProducer = (i) => {
  const s = readScripts(i)
  return yesNo('skill.script-risky-shell', s.texts.some(hasRiskyShell), s.complete)
}

const SOURCE_KEY = /^(?:source|origin|repository|repo|homepage|url|marketplace)$/i
const VERSION_KEY = /^(?:version|commit|ref|sha)$/i

/** The front matter (or its nested `metadata` text) names where the skill came from and which version it is. */
function originRecorded(m: RawMarkdown): boolean {
  const keys = Object.keys(m.fm.raw)
  const nested = Object.entries(m.fm.raw).filter(([k]) => k === 'metadata').map(([, v]) => v).join('\n')
  const hasSource = keys.some((k) => SOURCE_KEY.test(k)) || /(?:^|\s)(?:source|origin|repository|homepage)\s*:/im.test(nested)
  const hasVersion = keys.some((k) => VERSION_KEY.test(k)) || /(?:^|\s)version\s*:/im.test(nested)
  return hasSource && hasVersion
}

/** At least one skill on the machine records no source or no version. */
const originUnrecorded: FactProducer = (i) => {
  const list = skills(i)
  const hit = list.some((m) => !m.fm.broken && !originRecorded(m))
  return yesNo('skill.origin-unrecorded', hit, i.markdown.complete && list.every((m) => !m.fm.broken))
}

/** Every instruction file text of the project plus the skill, command and agent bodies. */
const instructionTexts = (i: FactInputs): { texts: string[]; complete: boolean } => {
  const r = readInstructions(i)
  return { texts: [...r.files.map((f) => f.text), ...i.markdown.items.map((m) => m.body)], complete: r.complete && i.markdown.complete }
}

const authorityClaim: FactProducer = (i) => {
  const t = instructionTexts(i)
  return yesNo('instr.authority-claim', t.texts.some(claimsAuthority), t.complete)
}

const fetchAndRun: FactProducer = (i) => {
  const t = instructionTexts(i)
  return yesNo('instr.fetch-and-run', t.texts.some(fetchesRemoteCode), t.complete)
}

const INSTRUCTION_NAMES = /(?:^|[/\\])(?:CLAUDE|AGENTS)(?:\.local|\.override)?\.md$/i
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
const WIDE_SPEC = /^(?:\*{1,2}|\.\/?\*{1,2}|\/?\*{1,2}|\.\/\*{1,2}\/?\*{0,2}|\*\*\/\*|\/\*\*|\.\/\*\*\/\*)$/
const AUTO_EDIT_MODES = new Set(['acceptEdits', 'bypassPermissions', 'auto', 'dontAsk'])

/** A rule reaches the instruction files: the tool alone, a wide path, or the file named. */
const reachesInstructions = (raw: string): boolean => {
  const p = parseRule(raw)
  if (p === null || !EDIT_TOOLS.has(p.tool)) return false
  return p.spec === null || WIDE_SPEC.test(p.spec.trim()) || INSTRUCTION_NAMES.test(p.spec)
}

/** The agent may change CLAUDE.md or AGENTS.md without being asked: an always-allow edit rule or an auto-edit start mode, and no deny rule names them. */
const agentWritable: FactProducer = (i) => {
  const allow = rulesAt(i, 'allow')
  const deny = rulesAt(i, 'deny')
  const mode = settingAt(i, ['permissions', 'defaultMode'], (v) => (typeof v === 'string' ? v : null))
  if (mode.state === 'unknown' || !allow.complete || !deny.complete) {
    // A plain hit is still a hit; only a "no" needs the whole picture.
    const denied = deny.items.some((r) => { const p = parseRule(r); return p !== null && EDIT_TOOLS.has(p.tool) && (p.spec === null || INSTRUCTION_NAMES.test(p.spec)) })
    return allow.items.some(reachesInstructions) && !denied ? [fact('instr.agent-writable', 'true')] : []
  }
  const denied = deny.items.some((r) => { const p = parseRule(r); return p !== null && EDIT_TOOLS.has(p.tool) && (p.spec === null || INSTRUCTION_NAMES.test(p.spec)) })
  const open = allow.items.some(reachesInstructions) || (mode.state === 'value' && AUTO_EDIT_MODES.has(mode.value))
  return [fact('instr.agent-writable', open && !denied ? 'true' : 'false')]
}

export const TEXT_PRODUCERS: readonly FactProducer[] = [
  hiddenBlock, credentialRead, sendsOut, scriptUnpinned, scriptRisky, originUnrecorded, authorityClaim, fetchAndRun, agentWritable,
]
