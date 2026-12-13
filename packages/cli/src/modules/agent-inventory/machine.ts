/**
 * agent-inventory/machine.ts: the machine check. After ONE recorded consent (modules/consent.ts, scope `machine-settings-read`),
 * Free reads a short, FIXED list of agent settings files on this machine and reports the exact-setting facts of facts.ts about
 * them. Nothing is uploaded. The result goes to the screen and the scan JSON (`machine`); a saved report keeps counts only (`machineCounts`).
 *
 * The list (no folder is walked, nothing else in the home folder is opened):
 *  - Claude Code user settings `~/.claude/settings.json` and the managed settings file of the platform
 *    (https://code.claude.com/docs/en/managed-settings: Linux /etc/claude-code/managed-settings.json, macOS
 *    /Library/Application Support/ClaudeCode/managed-settings.json, Windows C:\Program Files\ClaudeCode\managed-settings.json),
 *  - Codex `~/.codex/config.toml`,
 *  - the `mcpServers` object of `~/.claude.json` (nothing else of that file is used) and `~/.cursor/mcp.json`.
 *
 * Zero trust: a symlink is refused (the file or its settings folder), a file over the size cap is skipped, every skip is counted.
 * The output carries file paths and setting NAMES only, never a value; a name is cleaned and masked first. Facts are warnings:
 * they never change the verdict or the exit code. No detection logic lives here: the facts come from facts.ts as they are.
 * The MCP inline-credential fact stays off here as it does in a repo scan: the same bar, so a key typed into an MCP server entry is not listed.
 */
import { dirname, join } from 'node:path'
import { logger } from '../../utils/logger.js'
import { scrubSecretShapes } from '../../core/redact.js'
import { hasConsent, hasDeclined, recordConsent, revokeConsent, type ConsentDeps } from '../consent.js'
import type { ItemKind } from './classify.js'
import { extractFacts, FACT_WORDS, type FactKind } from './facts.js'
import { MAX_CLAUDE_JSON_BYTES, MAX_ITEM_BYTES, readRegularFile, realDirState } from './read.js'

const SCOPE = 'machine-settings-read'
/** The one-line next step shown while there is no consent. */
export const NOT_FOR_AGENT = 'A person must run `shipguard scan --machine` themselves in their own terminal to allow the machine check. It is not asked while a coding agent runs the scan, so nothing on this machine was read.'
export const NOT_IN_SAFE_MODE = 'The machine check is not asked in safe mode, so nothing on this machine was read. A person can run `shipguard scan --machine` themselves in their own terminal, without safe mode, to allow it.'
export const MACHINE_NEXT = 'Not checked: no consent for the machine check. To allow it once, run `shipguard scan --machine` in a terminal.'

/** Only these facts are reported for the machine (facts.ts has more; they stay with the project scan). */
const MACHINE_FACTS: ReadonlySet<FactKind> = new Set<FactKind>([
  'claude.permissions.bypass', 'claude.permissions.allow-all', 'claude.sandbox.off', 'claude.mcp.approve-all',
  'codex.approval.never', 'codex.sandbox.full-access', 'mcp.unpinned-package', 'mcp.binds-all-interfaces',
])

const MAX_SHOWN = 5
const MAX_TEXT = 100

export interface MachineFact {
  kind: string
  /** The file as a person knows it: `~/.claude/settings.json`, or the managed path. */
  file: string
  /** The setting NAME as a path (`permissions.defaultMode`, `mcpServers.db.env.API_KEY`); never its value. */
  setting: string
  text: string
  severity: 'warning'
}

export interface MachineRead {
  /** Display paths of the files that were read. */
  files: string[]
  facts: MachineFact[]
  /** Files that exist but were not read: a symlink, too large, unreadable. */
  skipped: number
}

export interface MachineDeps {
  home: string
  platform?: NodeJS.Platform
  /** Tests only: the managed settings file to use instead of the platform's. */
  managedPath?: string
}

interface Target {
  abs: string
  display: string
  kind: ItemKind
  /** The path facts.ts anchors its parsing on. */
  rel: string
  /** The folder that must be a real folder (not a symlink) before the file is opened; null = the home folder itself. */
  parent: string | null
  /** Only the `mcpServers` object of the file is used. */
  mcpOnly?: boolean
  maxBytes: number
}

/** Where each platform keeps the managed Claude Code settings file. */
export const MANAGED: Readonly<Partial<Record<NodeJS.Platform, string>>> = {
  linux: '/etc/claude-code/managed-settings.json',
  darwin: '/Library/Application Support/ClaudeCode/managed-settings.json',
  win32: 'C:\\Program Files\\ClaudeCode\\managed-settings.json',
}

function targets(deps: MachineDeps): Target[] {
  const { home } = deps
  const list: Target[] = [
    { abs: join(home, '.claude', 'settings.json'), display: '~/.claude/settings.json', kind: 'settings-json', rel: '.claude/settings.json', parent: join(home, '.claude'), maxBytes: MAX_ITEM_BYTES },
  ]
  const managed = deps.managedPath ?? MANAGED[deps.platform ?? process.platform]
  if (managed) list.push({ abs: managed, display: managed, kind: 'settings-json', rel: '.claude/settings.json', parent: dirname(managed), maxBytes: MAX_ITEM_BYTES })
  list.push(
    { abs: join(home, '.codex', 'config.toml'), display: '~/.codex/config.toml', kind: 'settings-toml', rel: '.codex/config.toml', parent: join(home, '.codex'), maxBytes: MAX_ITEM_BYTES },
    { abs: join(home, '.claude.json'), display: '~/.claude.json', kind: 'mcp-json', rel: '.mcp.json', parent: null, mcpOnly: true, maxBytes: MAX_CLAUDE_JSON_BYTES },
    { abs: join(home, '.cursor', 'mcp.json'), display: '~/.cursor/mcp.json', kind: 'mcp-json', rel: '.cursor/mcp.json', parent: join(home, '.cursor'), maxBytes: MAX_ITEM_BYTES },
  )
  return list
}

/** Anything outside a small safe alphabet becomes `?`; a secret shape is masked; then the cap. */
const clean = (s: string): string => scrubSecretShapes(s.replace(/[^A-Za-z0-9 ._@/:+-]/g, '?')).slice(0, MAX_TEXT)

/** Only the `mcpServers` object of a big state file; null when it does not parse (the file is then not used at all). */
function mcpServersOnly(text: string, label: string): string | null {
  try {
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
    return JSON.stringify({ mcpServers: (parsed as Record<string, unknown>).mcpServers ?? {} })
  } catch {
    // The parser's message can quote the file text, so only the file label is logged.
    logger.debug(`machine check: ${label} did not parse`)
    return null
  }
}

/**
 * Read the fixed list. Consent is NOT checked here: callers go through `runMachine`. Same input, same output, order fixed.
 * Reads only the files above; a symlink (file or settings folder) is refused, never followed.
 */
export function readMachineSettings(deps: MachineDeps): MachineRead {
  const out: MachineRead = { files: [], facts: [], skipped: 0 }
  for (const t of targets(deps)) {
    if (t.parent !== null) {
      const state = realDirState(t.parent)
      if (state === 'missing') continue
      if (state !== 'dir') {
        out.skipped++
        continue
      }
    }
    const read = readRegularFile(t.abs, t.maxBytes)
    if (read.state === 'missing') continue
    if (read.state !== 'ok') {
      out.skipped++
      continue
    }
    const text = t.mcpOnly ? mcpServersOnly(read.text, t.display) : read.text
    if (text === null) {
      out.skipped++
      continue
    }
    out.files.push(t.display)
    for (const f of extractFacts(t.kind, t.rel, text, { inlineCredential: false })) {
      if (!MACHINE_FACTS.has(f.kind)) continue
      const setting = clean(f.key)
      out.facts.push({ kind: f.kind, file: t.display, setting, text: `${FACT_WORDS[f.kind]} (${t.display}: ${setting})`, severity: 'warning' })
    }
  }
  return out
}

/** The `machine` key of the scan JSON. */
export interface MachineReport {
  consent: boolean
  checked: boolean
  files: string[]
  facts: MachineFact[]
  skipped: number
  /** One line: what to do to turn the check on. null once it is on. */
  next: string | null
}

/** What a saved report keeps of the machine check: counts only, never a file path, setting name or server name. */
export interface MachineCounts {
  consent: boolean
  checked: boolean
  files: number
  facts: number
}

export const machineCounts = (r: MachineReport): MachineCounts => ({ consent: r.consent, checked: r.checked, files: r.files.length, facts: r.facts.length })

export interface MachineRun {
  report: MachineReport
  /** Screen lines (empty with no consent: the JSON carries the next step). */
  lines: string[]
  /** Stderr notes about the consent. */
  notes: string[]
}

export interface MachineRunDeps extends MachineDeps {
  /** `--machine` = true (ask now, from a terminal), `--no-machine` = false (remove the consent, read nothing), absent = ask once if a terminal run. */
  flag?: boolean
  /** The caller allows a question (a person at a terminal reading a human screen: not --json, --sarif or --quiet). */
  interactive: boolean
  /** A coding agent runs the scan. It is never asked and never records a consent, even with `--machine`. */
  agent?: boolean
  /** Safe mode is on. It is never asked and records nothing, even with `--machine`. */
  safeMode?: boolean
  consent?: Pick<ConsentDeps, 'dir' | 'isTerminal' | 'ask' | 'now'>
}

const none = (next: string): MachineReport => ({ consent: false, checked: false, files: [], facts: [], skipped: 0, next })
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

/** Screen lines of a finished read: labelled "on this machine", never mixed with the repo findings. */
function linesFor(r: MachineRead): string[] {
  const skipped = r.skipped > 0 ? ` ${plural(r.skipped, 'file was', 'files were')} not read (symlink, too large or unreadable).` : ''
  if (r.files.length === 0) return [`On this machine (not this repo): no agent settings files found.${skipped}`]
  if (r.facts.length === 0) return [`On this machine (not this repo): checked ${plural(r.files.length, 'agent settings file', 'agent settings files')}, nothing to warn about.${skipped}`]
  const lines = [`On this machine (not this repo): ${plural(r.facts.length, 'warning', 'warnings')} in ${plural(r.files.length, 'agent settings file', 'agent settings files')}.${skipped}`]
  for (const f of r.facts.slice(0, MAX_SHOWN)) lines.push(`  Warning: ${f.text}`)
  if (r.facts.length > MAX_SHOWN) lines.push(`  +${r.facts.length - MAX_SHOWN} more: see the JSON (machine.facts)`)
  return lines
}

export async function runMachine(deps: MachineRunDeps): Promise<MachineRun> {
  const notes: string[] = []
  if (deps.flag === false) {
    if (!revokeConsent(SCOPE, { ...deps.consent, declined: true })) notes.push('The machine check could not be switched off in the config folder. Nothing on this machine was read.')
    else notes.push('Machine check is off. Nothing on this machine was read.')
    return { report: none(MACHINE_NEXT), lines: [], notes }
  }
  let consented = hasConsent(SCOPE, deps.consent)
  if (!consented && (deps.agent || deps.safeMode)) {
    // Only a person answers the question, in their own terminal. An agent or safe mode never asks and never writes a consent.
    if (deps.flag === true) notes.push(deps.agent ? NOT_FOR_AGENT : NOT_IN_SAFE_MODE)
    return { report: none(MACHINE_NEXT), lines: [], notes }
  }
  const ask = deps.flag === true || (deps.interactive && !hasDeclined(SCOPE, deps.consent))
  if (!consented && ask) {
    const r = await recordConsent(SCOPE, { ...deps.consent, rememberDecline: true })
    consented = r.ok
    if (!r.ok && deps.flag === true) {
      if (r.reason === 'NOT_A_TERMINAL') notes.push('Consent can only be given from a terminal, by answering the question. Nothing on this machine was read.')
      else if (r.reason === 'DECLINED') notes.push('No consent recorded. Nothing on this machine was read.')
      else if (r.reason === 'TIMED_OUT') notes.push('No answer in time, so no consent was recorded. Nothing on this machine was read.')
      else notes.push('The consent could not be saved. Nothing on this machine was read.')
    }
  }
  if (!consented) return { report: none(MACHINE_NEXT), lines: [], notes }
  const read = readMachineSettings(deps)
  return { report: { consent: true, checked: true, files: read.files, facts: read.facts, skipped: read.skipped, next: null }, lines: linesFor(read), notes }
}
