/** Hand-coded fact producers: hooks and skills (facts the table cannot express: text patterns, joins across files). */
import type { PlainFact } from '../../../fact-rows/index.js'
import { fmKnown, toolName, toolTokens, type FmValue } from '../../depth-common.js'
import type { FactInputs, FactProducer, RawMarkdown } from '../inputs.js'
import { codexHookHash, codexHookLabel } from './codex-hook-hash.js'
import { scanSkillLinks } from './hooks-skills-links.js'
import { bodyPipesToShell, hasShellInjection } from './hooks-skills-text.js'

const fact = (key: string, value: string): PlainFact => ({ kind: 'fact', key, value })
const yesNo = (key: string, hit: boolean, complete: boolean): PlainFact[] => (hit ? [fact(key, 'true')] : complete ? [fact(key, 'false')] : [])

const skills = (i: FactInputs): RawMarkdown[] => i.markdown.items.filter((m) => m.kind === 'skill')

/** Were the hooks declared in project files read in full? (The shared list also needs the home folder; this one does not.) */
function projectHooksComplete(i: FactInputs): boolean {
  if (i.hooks.complete) return true
  const claude = i.claudeLayers.find((l) => l.layer === 'project')
  if (claude === undefined || claude.state === 'unreadable') return false
  if (claude.state === 'ok' && claude.settings['hooks'] !== undefined && !isPlainObject(claude.settings['hooks'])) return false
  if (i.codexLayers === null) return false
  for (const l of i.codexLayers.project) {
    if (l.state === 'unreadable') return false
    if (l.state === 'ok' && l.toml['hooks'] !== undefined && !isPlainObject(l.toml['hooks'])) return false
  }
  const kind = i.reader.pathKind(`${i.projectRoot}/.codex/hooks.json`)
  if (kind === 'missing') return true
  // A file that exists must have given at least one hook; otherwise we cannot tell an empty file from a broken one.
  return kind === 'file' && i.hooks.items.some((h) => h.file === '.codex/hooks.json')
}

const isPlainObject = (v: unknown): boolean => v !== null && typeof v === 'object' && !Array.isArray(v)

/** The number of hooks declared in project files. */
const hookRepoCount: FactProducer = (i) => {
  if (!projectHooksComplete(i)) return []
  return [fact('hook.repo.count', String(i.hooks.items.filter((h) => h.scope === 'project').length))]
}

/** PreToolUse hooks exist and every matcher is exactly Bash. */
const matcherBashOnly: FactProducer = (i) => {
  const pre = i.hooks.items.filter((h) => h.event === 'PreToolUse')
  if (pre.some((h) => h.matcher !== 'Bash')) return [fact('hook.guard.matcher-bash-only', 'false')]
  if (!i.hooks.complete) return []
  return [fact('hook.guard.matcher-bash-only', pre.length > 0 ? 'true' : 'false')]
}

/** An http hook exists and no settings file lists allowed http addresses. */
const httpUnrestricted: FactProducer = (i) => {
  const http = i.hooks.items.some((h) => h.hook['type'] === 'http')
  if (!http) return yesNo('hook.http.unrestricted', false, i.hooks.complete)
  if (i.claudeLayers.some((l) => l.state === 'ok' && l.settings['allowedHttpHookUrls'] !== undefined)) return [fact('hook.http.unrestricted', 'false')]
  if (i.claudeLayers.some((l) => l.state === 'unreadable')) return []
  return [fact('hook.http.unrestricted', 'true')]
}

/**
 * A hook Codex was told to trust whose hook has changed since: the trust record in the user config (`hooks.state`, keyed by
 * the hook's file, event and place) holds a hash that is not the hash of the hook as it is written now. Codex skips such a
 * hook until it is trusted again. A record with no matching hook, or a hook with no record, is not "stale"; a hook the hash
 * cannot be worked out for, while no other hook is stale, leaves the fact out. Only a yes or no is kept, never a hash.
 */
const codexTrustStale: FactProducer = (i) => {
  const user = i.codexLayers?.user
  if (i.codexLayers === null || user === undefined || !i.homeRead || i.platform === 'win32' || user.state !== 'ok') return []
  const hooksTable = user.toml['hooks']
  const records = hooksTable !== null && typeof hooksTable === 'object' && !Array.isArray(hooksTable) ? hooksTable['state'] : undefined
  if (records === undefined) return i.hooks.complete ? [fact('hook.codex.trust-hash-stale', 'false')] : []
  if (!isPlainObject(records)) return []
  const recorded = records as Record<string, unknown>
  let unknown = false
  for (const h of i.hooks.items) {
    if (h.agent !== 'codex' || h.slot === undefined) continue
    const label = codexHookLabel(h.event)
    const record = label === null ? undefined : recorded[`${h.slot.abs}:${label}:${h.slot.group}:${h.slot.handler}`]
    if (!isPlainObject(record)) continue
    const trusted = (record as Record<string, unknown>)['trusted_hash']
    if (typeof trusted !== 'string') continue
    const now = codexHookHash(h.event, h.matcher, h.hook, i.platform)
    if (now === null) unknown = true
    else if (now !== trusted) return [fact('hook.codex.trust-hash-stale', 'true')]
  }
  return unknown || !i.hooks.complete ? [] : [fact('hook.codex.trust-hash-stale', 'false')]
}

const pipeToShell: FactProducer = (i) => yesNo('skill.pipe-to-shell', i.markdown.items.some((m) => bodyPipesToShell(m.body)), i.markdown.complete)

/** A skill body holds shell injection and no settings file turns skill shell execution off. */
const shellInjection: FactProducer = (i) => {
  const found = skills(i).some((m) => hasShellInjection(m.body))
  if (!found) return yesNo('skill.shell-injection-present', false, i.markdown.complete)
  if (i.claudeLayers.some((l) => l.state === 'ok' && l.settings['disableSkillShellExecution'] === true)) return [fact('skill.shell-injection-present', 'false')]
  if (i.claudeLayers.some((l) => l.state === 'unreadable')) return []
  return [fact('skill.shell-injection-present', 'true')]
}

const frontmatterHooks: FactProducer = (i) => {
  const has = (m: RawMarkdown): boolean => 'hooks' in m.fm.fields || 'hooks' in m.fm.raw
  const list = skills(i)
  if (list.some(has)) return [fact('skill.frontmatter-hooks-present', 'true')]
  return yesNo('skill.frontmatter-hooks-present', false, i.markdown.complete && list.every((m) => !m.fm.broken))
}

const WRITE_TOOLS = new Set(['Bash', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit'])
const asText = (v: FmValue | undefined): string => (Array.isArray(v) ? v.join(',') : (v ?? '')).trim().toLowerCase()

/** A skill grants Bash/Write/Edit and the model may start it by itself. */
const implicitWithWrite: FactProducer = (i) => {
  const judged = skills(i).map((m): boolean | null => {
    if (!fmKnown(m.fm, 'allowed-tools') || !fmKnown(m.fm, 'disable-model-invocation')) return null
    if (!toolTokens(m.fm.fields['allowed-tools']).some((t) => WRITE_TOOLS.has(toolName(t)))) return false
    return asText(m.fm.fields['disable-model-invocation']) !== 'true'
  })
  if (judged.includes(true)) return [fact('skill.implicit-with-write-tools', 'true')]
  return yesNo('skill.implicit-with-write-tools', false, i.markdown.complete && !judged.includes(null))
}

/** A Bash entry with no limit: plain `Bash`, `Bash(*)` or `Bash(*:*)`. A tool whose name only starts with Bash is another tool. */
const UNLIMITED_BASH = /^Bash(?:\(\s*\*(?::\*)?\s*\))?$/

/** A skill's allowed-tools hands out Bash with no limit (any shell command runs without asking while the skill is active). */
const skillBroadTools: FactProducer = (i) => {
  const judged = skills(i).map((m): boolean | null => {
    if (!fmKnown(m.fm, 'allowed-tools')) return null
    return toolTokens(m.fm.fields['allowed-tools']).some((t) => UNLIMITED_BASH.test(t.trim()))
  })
  if (judged.includes(true)) return [fact('skill-broad-tools', 'true')]
  return yesNo('skill-broad-tools', false, i.markdown.complete && !judged.includes(null))
}

const dirLinkEscapes: FactProducer = (i) => {
  const s = scanSkillLinks(i)
  return yesNo('skill.dir-link-escapes', s.escapes, s.complete)
}

export const HOOKS_SKILLS_PRODUCERS: readonly FactProducer[] = [hookRepoCount, matcherBashOnly, httpUnrestricted, codexTrustStale, pipeToShell, shellInjection, frontmatterHooks, implicitWithWrite, skillBroadTools, dirLinkEscapes]
