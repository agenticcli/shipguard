/**
 * agent-inventory/setup.ts: the agent-setup facts of a scan, in two forms from one source (so the screen, the JSON and the
 * change line never disagree). Pure: the inventory counts, the project's MCP servers and the scan's findings in, a fact set
 * and the screen lines out.
 *
 * Facts, project level only (nothing from the user-level folders is ever stored in a repo):
 *  - the findings of the served agent-setup rules. Their ids are NOT in this file: the signed rulebook names them in the
 *    served list rule `sgmod-agent-inventory.setup.rules` (its patterns, split on `|`, are the ids). No such rule (Free, offline, an older
 *    rulebook) = an empty list = no agent-setup check facts,
 *  - every MCP server by name, with its scope (project) and the file that declares it,
 *  - the counts of settings files, skills, plugins and MCP files.
 * Names and paths are text a repo chose, and the lines reach an agent: every one is cleaned and capped first.
 *
 * The mask: a key in a real provider format inside a text is replaced by the CLI's masked form, and the text gets a tag
 * `+h<8 hex>`. The tag is the first 32 bits of an HMAC-SHA256 of the original text under a random per-install key kept in
 * `agent-setup-mask.key` in the CLI's config folder (mode 0600; core/agent-setup-key.ts). It is not a plain hash, so a guessed value cannot be checked against
 * the tag without that key; the key is never printed or stored in a result. With no readable or creatable key the text is masked with no tag at all. The same secret has the same tag in every scan on
 * this machine (the change line compares); two secrets have two tags. Short values that are not in a key format (a password
 * typed as an argument, a short token) are NOT masked: no pattern marks them as secrets.
 */
import { createHmac } from 'node:crypto'
import type { AgentSetupReport } from '@agenticcli/shared'
import { scrubSecretShapes } from '../../core/redact.js'
import { safeServerText } from '../../core/safe-text.js'
import type { FactSet, SetupCounts, SetupFact } from './changes.js'
import { FACT_WORDS, type Fact, type FactTier } from './facts.js'
import { inventoryLines, type Inventory } from './inventory.js'
import { maskKey } from '../../core/agent-setup-key.js'

/** The served list rule that names the agent-setup rules: an ordinary rule of the module token; its patterns, split on `|`, are rule ids. */
export const SETUP_LIST_RULE = 'sgmod-agent-inventory.setup.rules'

/** The first words of the list line (inventory.ts): the screen, the JSON and the hook text print this one line, so they cannot disagree. */
const LIST_LINE_START = 'Agent setup in this project'

const RULE_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*(?:\.[a-z0-9]+(?:-[a-z0-9]+)*){2}$/

/** The agent-setup rule ids of this scan's verified rulebook; empty when the list rule is not served. */
export function setupRuleIds(rules: ReadonlyArray<{ id: string; matcher?: { patterns?: readonly string[] } }> | undefined): string[] {
  const list = rules?.find((r) => r.id === SETUP_LIST_RULE)
  return (list?.matcher?.patterns ?? []).flatMap((p) => p.split('|')).filter((id) => RULE_ID_RE.test(id))
}

export interface ProjectServer {
  name: string
  file: string
}

export interface SetupFinding {
  id: string
  title: string
  file: string
}

/** One exact agent-config fact (facts.ts) as it reaches the JSON: every text cleaned and capped. */
export interface FactRow {
  /** Stable id: kind|file|key (the same fact in two scans has the same id; a label per file attaches to it). */
  id: string
  kind: string
  file: string
  key: string
  value: string
  tier: FactTier
}

export interface AgentSetup {
  /** The exact facts (facts.ts) in the set, for `agentSetup.factRows`. Empty when none. */
  rows: FactRow[]
  /** What is compared with the last scan and stored. */
  set: FactSet
  /** The facts lines of the human screen and of the gate text (the change line is added on top by the caller). */
  lines: string[]
  /** true = a changed-files-only scan: the facts are a part of the setup, so they are never compared or stored. */
  partial: boolean
}

const NAME_MAX = 40
const FILE_MAX = 100
const TITLE_MAX = 100
const LINE_NAMES = 5
const SERVER_NAMES = 8

/**
 * Anything outside a small safe alphabet becomes `?`: no escape, newline or lookalike character reaches a screen or an agent.
 * A key in a real provider format inside the text (a server named after a key, a token as package version, a key in an env
 * name) is masked with the CLI's own secret masking BEFORE the cap, so a cut can never leave a readable part of it. A masked
 * text gets a short hash of the original: two different keys stay two different facts, and the same key is the same fact in
 * every scan, so the change line still compares. Ordinary names and specs pass through byte for byte.
 */
const cleanText = (s: string, max: number, getKey: () => Buffer | null): string => {
  const plain = s.replace(/[^A-Za-z0-9 ._@/:+-]/g, '?')
  const masked = scrubSecretShapes(plain)
  if (masked === plain) return plain.slice(0, max)
  const key = getKey()
  if (key === null) return masked.slice(0, max)
  const tag = `+h${createHmac('sha256', key).update(plain).digest('hex').slice(0, 8)}`
  return masked.slice(0, Math.max(0, max - tag.length)) + tag
}

const byKey = (a: SetupFact, b: SetupFact): number => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)

export function buildSetup(inv: Inventory, servers: readonly ProjectServer[], findings: readonly SetupFinding[], ruleIds: readonly string[], agentFacts: readonly Fact[] = []): AgentSetup {
  // The key is read (or created) only when a text really needs a tag, so a scan with nothing to mask touches no file.
  let key0: Buffer | null | undefined
  const getKey = (): Buffer | null => (key0 === undefined ? (key0 = maskKey()) : key0)
  const clean = (s: string, max: number): string => cleanText(s, max, getKey)
  const wanted = new Set<string>(ruleIds)
  const byFact = new Map<string, SetupFact>()
  const checks: SetupFact[] = []
  for (const f of findings) {
    if (!wanted.has(f.id) || f.file.startsWith('@')) continue
    const file = clean(f.file, FILE_MAX)
    const key = `finding|${f.id}|${file}`
    if (byFact.has(key)) continue
    const fact = { key, text: `${safeServerText(f.title, TITLE_MAX, { keepFileNames: true }) ?? f.id} (${file})` }
    byFact.set(key, fact)
    checks.push(fact)
  }
  const rows: FactRow[] = []
  const factLines: SetupFact[] = []
  for (const f of agentFacts) {
    const row: FactRow = { id: '', kind: f.kind, file: clean(f.file, FILE_MAX), key: clean(f.key, FILE_MAX), value: clean(f.value, FILE_MAX), tier: f.tier }
    row.id = `${row.kind}|${row.file}|${row.key}`
    const key = `fact|${row.id}|${row.value}`
    if (byFact.has(key)) continue
    const fact = { key, text: `${FACT_WORDS[f.kind]} (${row.file}: ${row.key} = ${row.value})` }
    byFact.set(key, fact)
    factLines.push(fact)
    rows.push(row)
  }
  const serverFacts: Array<SetupFact & { line: string }> = []
  for (const s of servers) {
    const name = clean(s.name, NAME_MAX)
    const file = clean(s.file, FILE_MAX)
    const key = `mcp|${file}|${name}`
    if (byFact.has(key)) continue
    const where = `"${name}" (project, ${file})`
    const fact = { key, text: `MCP server ${where}`, line: where }
    byFact.set(key, fact)
    serverFacts.push(fact)
  }
  const facts = [...byFact.values()].map(({ key, text }) => ({ key, text })).sort(byKey)
  const c = inv.project
  const counts: SetupCounts = { settings: c.settings, skills: c.skills, plugins: c.plugins, mcpFiles: c.mcpFiles, instructions: c.instructions }

  const lines = [...inventoryLines(inv)]
  if (serverFacts.length > 0) {
    const sorted = [...serverFacts].sort(byKey)
    const shown = sorted.slice(0, SERVER_NAMES).map((s) => s.line)
    const rest = sorted.length - shown.length
    lines.push(`MCP servers: ${shown.join('; ')}${rest > 0 ? `; +${rest} more` : ''}`)
  }
  const sortedChecks = [...checks].sort(byKey)
  for (const f of sortedChecks.slice(0, LINE_NAMES)) lines.push(`Agent setup check: ${f.text}`)
  if (sortedChecks.length > LINE_NAMES) lines.push(`+${sortedChecks.length - LINE_NAMES} more agent setup checks: see the JSON (agentSetup.facts)`)
  const sortedFacts = [...factLines].sort(byKey)
  for (const f of sortedFacts.slice(0, LINE_NAMES)) lines.push(`Agent setup fact: ${f.text}`)
  if (sortedFacts.length > LINE_NAMES) lines.push(`+${sortedFacts.length - LINE_NAMES} more agent setup facts: see the JSON (agentSetup.factRows)`)
  return { rows: rows.sort((a, b) => (a.id < b.id ? -1 : 1)), set: { counts, facts }, lines, partial: c.partial }
}

/** How the change line was reached: compared with the last local scan, or no earlier scan was found (a fresh checkout, a first run). */
export type ChangeBasis = AgentSetupReport['changeBasis']

/** The `agentSetup` key of the scan JSON. */
export function setupJson(setup: AgentSetup, change: string | null, basis: ChangeBasis): AgentSetupReport {
  const list = setup.lines.find((l) => l.startsWith(LIST_LINE_START))
  return { counts: setup.set.counts, ...(list ? { list } : {}), facts: setup.set.facts.map((f) => f.text), factRows: setup.rows, change, changeBasis: basis }
}
