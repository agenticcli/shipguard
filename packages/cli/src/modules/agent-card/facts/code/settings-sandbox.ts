/** Facts from the Claude Code sandbox and network settings that the table cannot express. */
import type { PlainFact } from '../../../fact-rows/index.js'
import { configFilesOf } from '../../control-files.js'
import { plainValue } from '../../row-facts.js'
import { classifyRule } from '../../run-anything.js'
import type { FactInputs, FactProducer } from '../inputs.js'
import { asObject } from '../../mode.js'
import { globMatch } from './glob.js'
import { listAt, settingAt, stringsAt } from './settings-read.js'

const bool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null)

/** The kind of program each command excluded from the sandbox starts (a prefix match, so it is read as followed by a wildcard). */
function excludedClass(i: FactInputs): PlainFact[] {
  const r = stringsAt(i, ['sandbox', 'excludedCommands'])
  const classes = new Set<string>()
  for (const cmd of r.items) {
    const t = cmd.trim()
    if (t === '') continue
    const c = classifyRule(`Bash(${t.includes('*') ? t : `${t} *`})`)
    if (c.class === 'any-program') classes.add(t.split(/\s+/)[0]!.includes('*') ? 'wildcarded-interpreter' : 'runs-any-program')
    else if (c.class === 'project-scripts') classes.add('project-scripts')
    else classes.add('other')
  }
  if (classes.size > 0) return [...classes].sort().map((value) => ({ kind: 'fact', key: 'sandbox.excluded-command-class', value }))
  return r.complete ? [{ kind: 'fact', key: 'sandbox.excluded-command-class', value: ':none' }] : []
}

/** The allowed outside hosts, lower case, a leading `*.` removed. A name that is not plain is left out. */
function allowedDomain(i: FactInputs): PlainFact[] {
  const r = stringsAt(i, ['sandbox', 'network', 'allowedDomains'])
  const hosts = new Set<string>()
  for (const d of r.items) {
    const h = plainValue(d.trim().toLowerCase().replace(/^\*\./, ''))
    if (h !== null) hosts.add(h)
  }
  if (hosts.size > 0) return [...hosts].sort().map((value) => ({ kind: 'fact', key: 'net.allowed-domain', value }))
  return r.complete ? [{ kind: 'fact', key: 'net.allowed-domain', value: ':none' }] : []
}

/** Local sockets are allowed: a list of sockets, or all of them. */
function unixSockets(i: FactInputs): PlainFact[] {
  const list = listAt(i, ['sandbox', 'network', 'allowUnixSockets'])
  let all = false
  let complete = list.complete
  for (const l of i.claudeLayers) {
    if (l.state !== 'ok') continue
    const v = asObject(asObject(asObject(l.settings).sandbox).network).allowAllUnixSockets
    if (v === undefined) continue
    if (v === true) all = true
    else if (v !== false) complete = false
  }
  if (all || list.items.length > 0) return [{ kind: 'fact', key: 'net.unix-sockets-allowed', value: 'true' }]
  return complete ? [{ kind: 'fact', key: 'net.unix-sockets-allowed', value: 'false' }] : []
}

/** Does one write-deny entry name this project file (a plain path, a folder, or a path with wildcards)? */
function covers(entry: string, path: string, projectRoot: string): boolean {
  let e = entry.trim().replace(/^\.\//, '')
  if (e.startsWith(`${projectRoot}/`)) e = e.slice(projectRoot.length + 1)
  if (e === path) return true
  const folder = /^(.*?)\/(?:\*\*?)?$/.exec(e)
  if (folder !== null) return path.startsWith(`${folder[1]}/`)
  if (!e.includes('*')) return false
  return globMatch(e, path)
}

/** The sandbox's write-deny list names every project file that holds the agent's settings, hooks and tool servers. */
function denyWriteCovers(i: FactInputs): PlainFact[] {
  const r = stringsAt(i, ['sandbox', 'filesystem', 'denyWrite'])
  if (!r.complete) return []
  const files = configFilesOf('claude-code', 'project').map((c) => c.path).filter((p) => !p.endsWith('/'))
  const all = files.every((f) => r.items.some((e) => covers(e, f, i.projectRoot)))
  return [{ kind: 'fact', key: 'sandbox.denywrite-covers-control-files', value: all ? 'true' : 'false' }]
}

/** A vendor setting passed on under its own name. */
function vendorSetting(key: string, path: readonly string[], unset: string | null): FactProducer {
  return (i) => {
    const s = settingAt(i, path, bool)
    if (s.state === 'value') return [{ kind: 'setting', key, value: s.value ? 'true' : 'false' }]
    if (s.state === 'unset' && unset !== null) return [{ kind: 'setting', key, value: unset }]
    return []
  }
}

export const SANDBOX_PRODUCERS: readonly FactProducer[] = [
  excludedClass, allowedDomain, unixSockets, denyWriteCovers,
  // Read by the Free shell check and the served rows alike. No fact when no file sets it (the vendor default is off).
  vendorSetting('sandbox.enabled', ['sandbox', 'enabled'], null),
  vendorSetting('autoMode.classifyAllShell', ['autoMode', 'classifyAllShell'], null),
  // Unset is the vendor default (off): read as followed.
  vendorSetting('sandbox.enableWeakerNestedSandbox', ['sandbox', 'enableWeakerNestedSandbox'], 'false'),
]
