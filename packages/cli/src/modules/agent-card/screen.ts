/**
 * agent-card/screen.ts: what a person (and a coding agent) sees of the agent reach map.
 *
 * Pure render functions. They take plain data (the `agentReach` object of packages/cli/schema/agent-reach.json, a few
 * facts read elsewhere, a change report) and return lines. Nothing here reads a file, starts a program or prints.
 *
 * Rules kept here:
 *  - a cell prints only when every fact behind it was read; a value that was not judged prints as "not judged";
 *  - the cell words are the contract's words (none, asks, a model decides, silent); "sandboxed" comes from the flag;
 *  - no counts of ShipGuard rules; nothing from the paid tier is written in this file: paid rows arrive as data.
 */
import { createHash } from 'node:crypto'
import { visibleEscapes } from '../../core/safe-text.js'
import { APPROVE_HINT, shortDate, type CheckResult } from '../change-guard/check.js'
import type { RowMatch, SkippedRow } from '../fact-rows/engine.js'
import type { DoorsResult, DoorsResultWithNotSeen } from './doors.js'
import type { AgentReachEntry, Cell } from './axes.js'

/** Width of every panel: the narrowest terminal the screens are written for. */
export const SCREEN_WIDTH = 46

// ---------------------------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------------------------

/** The `agentReach` block (the whole schema). */
export interface AgentReach {
  schemaVersion: 1
  scope: 'project' | 'machine'
  agents: AgentReachEntry[]
}

/** Plain facts the screen prints next to the table. Each was read by someone else; the screen only places them. */
export interface ReachFacts {
  /** Files that usually hold keys, as found (names only, in the order to print). */
  keyFiles?: { names: string[]; notChecked?: number; /** Folders that are links and were not followed, as a person writes them. Their files are in `notChecked`. */ notFollowed?: string[]; /** What was looked at when none were found. */ looked?: 'project' | 'project and home' }
  /** One line each, in print order: doors between agents, a token typed into a tool server, and so on. */
  lines?: string[]
}

/** The project part of the first minute, and the JSON `agentSetup` object. */
export interface ProjectSetup {
  scope: 'project'
  /** not-read:no-consent = the home folder was not read because nobody said yes. */
  machine: 'not-read:no-consent' | 'read'
  allowRules: { total: number; runAnything: number }
  projectAdds: { servers: number; hooks: number }
  /**
   * Project files that could not be read, or whose form is not understood. The counts above leave them out, so the screen says
   * "not judged" for them and never "adds no tool servers or hooks". Fixed relative file names only.
   */
  notJudged: string[]
  /**
   * Plugins the project settings switch on (enabledPlugins entries set to true). What a plugin brings is never read here.
   * `not-read` = a settings file could not be read or has a shape that is not understood: never shown as "none".
   */
  plugins: { state: 'none' | 'enabled' | 'not-read'; count: number; names: string[] }
  /** The command a person runs once in their own terminal. */
  personStep: string
  /** Only for the screen; never in the JSON. */
  detail?: {
    allowFile?: string
    runAnythingExample?: string
    ignoredInAuto?: boolean
    serverFile?: string
    unfixed?: { count: number; example?: string }
    /** Servers whose launch fetches and runs code, or cannot be read: neither fixed nor unfixed. */
    launchNotRead?: { count: number; example?: string }
    /** The Claude Code sandbox is on: what this project adds runs outside it, as the person. */
    runsOutsideSandbox?: boolean
  }
}

/** What the screen needs of a change report (change-guard `ChangeReport` fits). */
export interface ChangeView {
  approvedAt: string
  headlines: ReadonlyArray<{ text: string }>
  /** `widened: false` marks a narrowed cell: listed, but not counted as a change that matters. */
  cellChanges: ReadonlyArray<{ text: string; widened?: boolean }>
  quiet: { count: number }
  unchanged: number
}

// ---------------------------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------------------------

const AGENT_NAMES: Readonly<Record<string, string>> = { 'claude-code': 'Claude Code', codex: 'Codex' }
export const agentLabel = (id: string): string => AGENT_NAMES[id] ?? id

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

/**
 * One printable form for any text taken from a person's files: control, direction (bidi) and zero-width characters show as
 * visible escapes (so an escape sequence cannot repaint the screen and a direction mark cannot reorder a line), a long
 * token-like run is hidden, and any run longer than MAX_VALUE characters is cut with a visible marker.
 */
export function printable(text: string, keepLayout = true): string {
  const shown = visibleEscapes(text, { keepLayout })
  return shown
    .replace(/[A-Za-z0-9_\-+/=]{24,}/g, (w) => (/[0-9]/.test(w) && /[A-Za-z]/.test(w) ? '<hidden>' : w))
    .replace(/\S{121,}/gu, (w) => `${Array.from(w).slice(0, MAX_VALUE).join('')}${CUT_MARK}`)
}

/** The longest value taken from a person's file that the screen prints; a longer one ends with a visible cut marker. */
export const MAX_VALUE = 120
const CUT_MARK = '...(cut)'

export function clip(text: string, max: number = MAX_VALUE): string {
  const chars = Array.from(text)
  return chars.length <= max ? text : `${chars.slice(0, max).join('')}${CUT_MARK}`
}

/** The words that open ShipGuard's own prefixed lines (the gate line, the CI prefix). Text from a file never starts a wrapped line with one. */
const OWN_LINE_START = /^shipguard(-gate)?:/i

/**
 * Wrap words to the width; continuation lines get `rest` spaces of indent. A word longer than the width stays whole, and a word
 * that opens one of ShipGuard's own prefixed lines stays on the line before it (a name from a person's file must not turn into one).
 */
export function wrap(raw: string, width: number = SCREEN_WIDTH, first = 0, rest = 2): string[] {
  // Layout is not kept here: the text is split on whitespace below, so a raw newline from a person's file would become a space
  // and the word after it could be wrapped to the start of a line, where it reads as a line of ShipGuard's own. It shows as `\n`.
  const text = printable(raw, false)
  const out: string[] = []
  let cur = ' '.repeat(first)
  let empty = true
  for (const word of text.split(/\s+/).filter((w) => w !== '')) {
    if (empty) {
      cur += word
      empty = false
    } else if (cur.length + 1 + word.length <= width || OWN_LINE_START.test(word)) cur += ` ${word}`
    else {
      out.push(cur)
      cur = ' '.repeat(rest) + word
    }
  }
  if (!empty) out.push(cur)
  return out
}

/**
 * The named changes since the approved setup, each with its old and new value (the text says both), then the quiet roll-up.
 * Harmless edits are one count, never listed.
 */
export function renderChanges(view: ChangeView, now: Date = new Date(), width: number = SCREEN_WIDTH): string[] {
  const date = shortDate(view.approvedAt, now)
  const named = [...view.headlines.map((h) => h.text), ...view.cellChanges.map((c) => c.text)]
  if (named.length === 0 && view.quiet.count === 0) return [`all quiet, ${plural(view.unchanged, 'item', 'items')}, approved ${date}`]
  const out: string[] = []
  // Headlines and widened cells are the changes that matter; a narrowed cell is listed below but not counted.
  const count = view.headlines.length + view.cellChanges.filter((c) => c.widened !== false).length
  out.push(count > 0 ? `${plural(count, 'change', 'changes')} since you approved on ${date}` : `no new way to run code since you approved on ${date}`)
  for (const t of named) out.push(...wrap(t, width, 0, 2))
  out.push(...renderQuietRollup(view.quiet.count, width))
  out.push(`${view.unchanged} other items unchanged`)
  out.push(APPROVE_HINT)
  return out
}

/** The lines for any answer of the setup check: a plain reason when it cannot compare, "all quiet", or the change report. */
export function renderCheckLines(result: CheckResult, now: Date = new Date(), width: number = SCREEN_WIDTH): string[] {
  const hint = [APPROVE_HINT]
  const say = (text: string): string[] => [...wrap(text, width, 0, 2), ...hint]
  switch (result.state) {
    case 'lock-missing':
      return say('no approved setup yet: nothing to compare with')
    case 'lock-unreadable':
      return say(`the approved setup cannot be read (${printable(result.why)}): changes cannot be checked`)
    case 'lock-tampered':
      return say(`the approved setup was changed outside ShipGuard (${printable(result.why)}): changes cannot be trusted`)
    case 'lock-older':
      return say('the approved setup was made by an older version of ShipGuard: changes cannot be checked, approve again')
    case 'lock-unknown':
      return say('the approved setup has a layout this version of ShipGuard does not know (a newer version, or edited by hand): changes cannot be trusted, approve again')
    case 'key-changed':
      return say('the key file beside the approved setup changed: changes cannot be checked, approve the setup again')
    case 'project-not-approved':
      return say('no approved setup for this project yet: nothing to compare with')
    case 'quiet':
      return wrap(`all quiet, ${result.surfaces} surfaces, approved ${shortDate(result.approvedAt, now)}`, width, 0, 2)
    case 'changes':
      return renderChanges(result.report, now, width)
  }
}

/** The roll-up of harmless changes: one line with the count, nothing when there are none. */
export function renderQuietRollup(count: number, width: number = SCREEN_WIDTH): string[] {
  if (count <= 0) return []
  return wrap(`${plural(count, 'quiet change', 'quiet changes')} (text edits, version bumps, narrower rules)`, width, 0, 2)
}

// ---------------------------------------------------------------------------------------------
// The project part and the handoff line
// ---------------------------------------------------------------------------------------------

/** The handoff line: what an agent that ran the scan tells the person to do. Only when the home folder was not read. */
function handoffLines(setup: ProjectSetup, width: number = SCREEN_WIDTH): string[] {
  if (setup.machine === 'read') return []
  return wrap(
    `For the person: run \`${setup.personStep}\` once in your own terminal to see what each coding agent on this machine can do without asking you.`,
    width, 2, 2,
  )
}

/** Printed under every tool server listing: ShipGuard lists the servers but does not read the text of their tool descriptions. */
const TOOL_DESCRIPTIONS_LINE = 'tool descriptions: not read'

export function renderAgentSetupBlock(setup: ProjectSetup, width: number = SCREEN_WIDTH): string[] {
  const title = 'AGENT SETUP IN THIS PROJECT'
  const tag = '[Free]'
  const out = [`${title}${' '.repeat(Math.max(1, width - title.length - tag.length))}${tag}`]
  const d = setup.detail ?? {}
  const rules = setup.allowRules
  // A rule such as `Bash(python3 *)` is masked on the screen exactly as in the JSON: the tool name and a short hash only.
  let r = `Always-allow rules: ${rules.total}${d.allowFile ? ` in ${clip(d.allowFile)}` : ''}`
  r += rules.runAnything > 0 ? `; ${rules.runAnything} runs any program${d.runAnythingExample ? `: ${clip(redactSetting(d.runAnythingExample))}` : ''}` : '; none run any program'
  out.push(...wrap(r, width, 2, 5))
  if (rules.runAnything > 0 && d.ignoredInAuto) out.push(...wrap('(ignored while Claude Code is in auto mode, vendor doc)', width, 5, 5))
  const add = setup.projectAdds
  const plugins = setup.plugins
  if (add.servers === 0 && add.hooks === 0 && plugins.state === 'none' && setup.notJudged.length === 0) out.push(...wrap('This project adds no tool servers or hooks', width, 2, 5))
  else if (add.servers > 0 || add.hooks > 0) {
    const inner = [d.serverFile ? clip(d.serverFile) : undefined, d.unfixed && d.unfixed.count > 0 ? `${d.unfixed.count} with no fixed version${d.unfixed.example ? `: ${clip(d.unfixed.example)}` : ''}` : null]
      .filter((x): x is string => Boolean(x)).join('; ')
    const servers = `${plural(add.servers, 'tool server', 'tool servers')}${inner ? ` (${inner})` : ''}`
    out.push(...wrap(`This project adds ${servers} and ${plural(add.hooks, 'hook', 'hooks')}`, width, 2, 5))
    if (add.servers > 0) out.push(...wrap(TOOL_DESCRIPTIONS_LINE, width, 5, 5))
    if (d.launchNotRead && d.launchNotRead.count > 0) {
      const n = d.launchNotRead.count
      out.push(...wrap(`${n} ${n === 1 ? 'starts' : 'start'} by fetching and running code, or cannot be read${d.launchNotRead.example ? `: ${clip(d.launchNotRead.example)}` : ''}`, width, 5, 5))
    }
    if (d.runsOutsideSandbox) out.push(...wrap('These run outside the Claude Code sandbox, as you', width, 5, 5))
  }
  if (setup.notJudged.length > 0) out.push(...wrap(`Not judged, because a file could not be read or is not understood: ${setup.notJudged.join(', ')}`, width, 2, 5))
  if (plugins.state === 'not-read') out.push(...wrap('A project settings file could not be read, so the plugins it switches on are not known', width, 2, 5))
  if (plugins.state === 'enabled') {
    const shown = plugins.names.slice(0, 3).join(', ')
    const more = plugins.count - Math.min(plugins.names.slice(0, 3).length, plugins.count)
    out.push(...wrap(`This project switches on ${plural(plugins.count, 'plugin', 'plugins')}${shown ? `: ${shown}${more > 0 ? ` and ${more} more` : ''}` : ''}. The tool servers and hooks they bring were not read`, width, 2, 5))
  }
  if (setup.machine !== 'read') {
    out.push(...wrap("Not checked here: home folder settings, key files, doors between agents (needs a person's yes)", width, 2, 5))
  }
  out.push(...handoffLines(setup, width))
  return out
}

// ---------------------------------------------------------------------------------------------
// JSON
// ---------------------------------------------------------------------------------------------

/** A setting name: plain letters, digits and a few joiners. Anything else (rule text, a flag with a value) is not a name. */
const KEY_NAME = /^[A-Za-z][A-Za-z0-9_.:/-]{0,79}$/
const TOOL_NAME = /^[A-Za-z][A-Za-z0-9_.:-]{0,39}$/

/**
 * A permission rule such as `Bash(python3 *)` never leaves in JSON: only the tool name, a short hash of the rule and nothing
 * else. The same holds for every setting text that is not a plain key name.
 */
const redactSetting = (setting: string): string => {
  if (KEY_NAME.test(setting)) return setting
  const open = setting.indexOf('(')
  const head = open > 0 && TOOL_NAME.test(setting.slice(0, open)) ? setting.slice(0, open) : 'setting'
  return `${head}(rule ${createHash('sha256').update(setting).digest('hex').slice(0, 8)})`
}

const pickSource = (s: AgentReachEntry['mode']['sources'][number]): AgentReachEntry['mode']['sources'][number] => ({
  layer: s.layer, file: s.file, setting: redactSetting(s.setting),
  ...(s.value !== undefined ? { value: s.value } : {}),
  ...(s.ignored !== undefined ? { ignored: s.ignored } : {}),
})

function pickCell(c: Cell): Cell {
  return {
    value: c.value, judged: c.judged, sandboxed: c.sandboxed, sources: c.sources.map(pickSource),
    ...(c.counts ? { counts: { ...c.counts } } : {}),
  }
}

/**
 * The `agentReach` block, copied field by field so nothing outside the published shape can reach the output, and every string
 * through the safe-text step (file names, settings and values come from the project's own files).
 */
export function agentReachJson(reach: AgentReach): AgentReach {
  return cleanStrings(agentReachCopy(reach))
}

function agentReachCopy(reach: AgentReach): AgentReach {
  return {
    schemaVersion: 1,
    scope: reach.scope,
    agents: reach.agents.map((a) => ({
      id: a.id,
      version: { value: a.version.value, source: a.version.source },
      mode: {
        value: a.mode.value, kind: 'starting', sources: a.mode.sources.map(pickSource),
        ...(a.mode.alternatives ? { alternatives: a.mode.alternatives.map((x) => ({ ...x })) } : {}),
      },
      axes: {
        runPrograms: pickCell(a.axes.runPrograms),
        writeOutsideProject: pickCell(a.axes.writeOutsideProject),
        network: pickCell(a.axes.network),
        readKeyFiles: pickCell(a.axes.readKeyFiles),
      },
      managedLayer: a.managedLayer,
    })),
  }
}

/** The `agentSetup` object of the scan JSON (screen-only detail is left out). */
export function agentSetupJson(setup: ProjectSetup): Omit<ProjectSetup, 'detail'> & { toolDescriptions: 'not-read' } {
  return {
    scope: setup.scope, machine: setup.machine,
    allowRules: { total: setup.allowRules.total, runAnything: setup.allowRules.runAnything },
    projectAdds: { servers: setup.projectAdds.servers, hooks: setup.projectAdds.hooks },
    notJudged: [...setup.notJudged],
    plugins: { state: setup.plugins.state, count: setup.plugins.count, names: [...setup.plugins.names] },
    toolDescriptions: 'not-read',
    personStep: setup.personStep,
  }
}

/** Every string inside a JSON value through the safe-text step (names, file names and rule words are data, never trusted). */
export function cleanStrings<T>(v: T): T {
  if (typeof v === 'string') return printable(v) as T
  if (Array.isArray(v)) return v.map((x: unknown) => cleanStrings(x)) as T
  if (v !== null && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, cleanStrings(x)])) as T
  return v
}

/**
 * The `doors` object of the JSON, in the published shape (doors, projectAdds, unsettled). Empty when the home folder was not
 * read: `homeFolder.notRead` says so, so an empty list is never meant as "no doors".
 */
export function doorsJson(doors: (DoorsResult & { notSeen?: DoorsResultWithNotSeen['notSeen'] }) | null): DoorsResultWithNotSeen {
  return cleanStrings({ doors: [], projectAdds: [], unsettled: [], ...doors, notSeen: doors?.notSeen ?? [] })
}

// ---------------------------------------------------------------------------------------------
// Setup check, as JSON
// ---------------------------------------------------------------------------------------------

/** The `changes` object of the JSON: the setup check's own answer in the published shape, every string through the safe-text step. */
export function changesJson(check: CheckResult): CheckResult {
  return cleanStrings(check)
}

// ---------------------------------------------------------------------------------------------
// Rows served to a signed-in Pro account (data only)
// ---------------------------------------------------------------------------------------------

/** What the command knows about served rows. `off` = Free or signed out: nothing was asked and nothing prints. */
export type PaidRowsView =
  | { state: 'off' }
  | { state: 'not-loaded'; reason: string }
  | { state: 'loaded'; open: readonly RowMatch[]; clear: readonly RowMatch[]; ignored: number; skipped?: readonly SkippedRow[]; overCap?: number }

/** A web address with control characters shown as visible escapes. It is not cut and not hidden. */
function printableUrl(url: string): string {
  return visibleEscapes(url, { keepLayout: false })
}

function rowJson(r: RowMatch): Record<string, unknown> {
  return {
    id: printable(r.id), agent: r.agent, status: r.status, evidence: printable(r.evidence),
    ...(r.axis ? { axis: r.axis } : {}),
    ...(r.severity ? { severity: r.severity } : {}),
    ...(r.fix ? { fix: printable(r.fix) } : {}),
    ...(r.vendorDoc ? { vendorDoc: { url: printableUrl(r.vendorDoc.url), readOn: r.vendorDoc.readOn, ...(r.vendorDoc.quote ? { quote: printable(r.vendorDoc.quote) } : {}) } } : {}),
    ...(r.advisory ? { advisory: { id: printable(r.advisory.id), text: printable(r.advisory.text) } } : {}),
  }
}

/** The `paidRows` object of the JSON. `off` carries nothing but the state. */
export function paidRowsJson(view: PaidRowsView): Record<string, unknown> {
  if (view.state === 'off') return { state: 'off' }
  if (view.state === 'not-loaded') return { state: 'not-loaded', reason: printable(view.reason) }
  return { state: 'loaded', open: view.open.map(rowJson), clear: view.clear.map(rowJson), ignored: view.ignored }
}

/**
 * The `paidRows` object as it is stored in the findings file. Paid rules are never kept on disk, so no served text is
 * written (no fix, document quote or advisory text), for any status. An open row keeps its id, status, severity and the
 * evidence from the person's own setup; a clear row is its id and status only; skipped and ignored rows are not written
 * (ignored stays a count). The full text is printed by `--json` on standard output only.
 */
export function paidRowsDiskJson(view: PaidRowsView): Record<string, unknown> {
  if (view.state !== 'loaded') return paidRowsJson(view)
  const open = view.open.map((r) => ({
    id: printable(r.id), agent: r.agent, status: r.status, evidence: printable(r.evidence),
    ...(r.axis ? { axis: r.axis } : {}),
    ...(r.severity ? { severity: r.severity } : {}),
  }))
  return { state: 'loaded', open, clear: view.clear.map((r) => ({ id: printable(r.id), status: 'clear' })), ignored: view.ignored }
}

/** The ids of every served row of this run (open, clear and skipped): the report uses them to tell served checks from code checks. */
export function servedRowIds(view: PaidRowsView): Set<string> {
  if (view.state !== 'loaded') return new Set()
  return new Set([...view.open, ...view.clear, ...(view.skipped ?? [])].map((r) => r.id))
}

// ---------------------------------------------------------------------------------------------
// Order
// ---------------------------------------------------------------------------------------------

/** Scan output in the stated order: the header, then the agent block, then the result (verdict) last. */
export function orderScanOutput(parts: { header: readonly string[]; block: readonly string[]; result: readonly string[] }): string[] {
  const out: string[] = [...parts.header]
  if (parts.block.length > 0) out.push('', ...parts.block)
  out.push('', ...parts.result)
  return out
}
