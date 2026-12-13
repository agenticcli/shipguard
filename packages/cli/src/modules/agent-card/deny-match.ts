/**
 * agent-card/deny-match.ts: the ONE place that reads a Claude permission rule against a file or a tool. The doors check
 * (doors.ts) and the setup-lock check (change-guard/check.ts) both call it and hold no rule logic of their own.
 *
 * It understands a small closed table and nothing else:
 *   - tool name: only `Edit` closes (or opens) a file write; `Write(path)`, `MultiEdit(path)` and `NotebookEdit(path)` match
 *     nothing. `Bash` plus `PowerShell` (where that tool can be on) close programs.
 *   - path form, by settings layer (vendor permissions page, "Where a pattern anchors"):
 *       "//path" and "~/path" are absolute (home is needed for "~/");
 *       a single leading "/" is NOT the file system root: it starts at the project folder for project settings and at the user
 *       settings folder for user settings, and has no known place in any other layer;
 *       a plain name or folder path without a leading slash is relative to the project folder; a bare name (no "/") matches at
 *       any depth, as in gitignore.
 *   - forms: a plain path (a folder covers what is under it), `folder/**` and `folder/**` + `/*`, a bare tool name, `*`, `**`.
 *   - letter case: a rule that names letters matches by exact case; where the file system may ignore case (anything but Linux) a
 *     deny rule that matched by exact case is not trusted to close the file.
 * Every answer is one of three: "yes" (covers), "no" (does not cover) or "unclear" (cannot tell). Anything outside the table
 * (a `!` carve-out that could reopen the file, a layer without a known place, a glob that is not parsed, "..", drive letters,
 * backslashes, an unknown tool) is "unclear", and both callers turn "unclear" into "not judged": a door stays, a lock warning stays.
 * Pure string logic: nothing is read.
 */
import { parseRule, type ParsedRule } from './run-anything.js'
import { trimTrailingSlashes } from '../../utils/trim-slashes.js'

/** Settings layers whose single-slash path starts at the project folder. */
const PROJECT_LAYERS: readonly string[] = ['project', 'project-local']

export type SlashAnchor =
  /** "//path": an absolute path. */
  | 'absolute'
  /** "/path" in a project settings file: starts at the project folder. */
  | 'project'
  /** "/path" in the user settings file: starts at the user settings folder, so it never reaches a project or another folder. */
  | 'user'
  /** "/path" in a layer whose place is not known: not understood, never read as closing anything. */
  | 'unplaced'
  /** Does not start with "/": a relative or bare form, judged by the caller. */
  | 'relative'

export function slashAnchor(spec: string, layer: string): SlashAnchor {
  if (spec.startsWith('//')) return 'absolute'
  if (!spec.startsWith('/')) return 'relative'
  if (layer === 'user') return 'user'
  return PROJECT_LAYERS.includes(layer) ? 'project' : 'unplaced'
}

/** yes = covers; no = does not cover; unclear = cannot tell (the caller reads it as "not judged"). */
export type Covers = 'yes' | 'no' | 'unclear'

export interface DenyRule {
  rule: string
  /** The settings layer that holds it; any value not in the table is not placed. */
  layer: string
}

/** The tools that can pre-approve a write by name alone. A path on any of them but `Edit` matches nothing (vendor page, read 2026-12-13). */
const OTHER_WRITE_TOOLS = ['Write', 'MultiEdit', 'NotebookEdit']
const GLOB = /[*?[\]{}!~]/
const FOLDER_GLOB = /^([^*?[\]{}!~]+?)\/(\*\*|\*\*\/\*)$/
const DIRECT_GLOB = /^([^*?[\]{}!~]+?)\/\*$/
const MATCH_ALL = (spec: string | null): boolean => spec === null || spec === '*' || spec === '**' || spec === '**/*'

/** Where a write target is: inside the project (a project-relative path) or anywhere (an absolute path, with what places it). */
export interface WriteTarget {
  /** Absolute path of the file. */
  abs: string
  /** The path from the project folder, when the caller already has it (it is then judged as a file inside the project). */
  rel?: string
  /** The project folder, or null when it is not known. */
  projectRoot: string | null
  /** The home folder (needed to place "~/" and the user settings folder), or null when it is not known. */
  home?: string | null
}

const strip = trimTrailingSlashes

/** A path rule whose place is fully known: a plain path or a `folder/**` form. */
function coversAbsolute(base: string, abs: string): Covers {
  if (!GLOB.test(base)) {
    const bare = strip(base)
    return bare === abs || abs.startsWith(`${bare}/`) ? 'yes' : 'no'
  }
  const folder = FOLDER_GLOB.exec(base)
  if (folder) return abs === folder[1] || abs.startsWith(`${folder[1]}/`) ? 'yes' : 'no'
  // `folder/*`: the files directly in the folder, not the ones deeper down.
  const direct = DIRECT_GLOB.exec(base)
  if (direct) return abs.startsWith(`${direct[1]}/`) && !abs.slice(direct[1].length + 1).includes('/') ? 'yes' : 'no'
  return 'unclear'
}

/** The same question for a target outside the project (or with no known project): only the absolute and anchored forms can be placed. */
function ruleCoversOutside(p: ParsedRule, t: WriteTarget, layer: string, kind: 'allow' | 'deny'): Covers {
  if (MATCH_ALL(p.spec)) return 'yes'
  const fold = kind === 'allow'
  const norm = (v: string): string => (fold ? v.toLowerCase() : v)
  const spec = p.spec!.trim()
  if (spec.startsWith('!') || /^[a-z]:|(^|\/)\.\.(\/|$)|\\/i.test(spec)) return 'unclear'
  if (spec.replace(/^[/~]+/, '').replace(/\/$/, '').split('/').some((x) => x === '.' || x === '')) return 'unclear'
  const home = t.home ? strip(t.home) : null
  let base: string
  if (spec.startsWith('~/') || spec === '~') {
    if (home === null) return 'unclear'
    base = home + spec.slice(1)
  } else {
    const place = slashAnchor(spec, layer)
    if (place === 'absolute') base = spec.slice(1)
    else if (place === 'project') {
      if (t.projectRoot === null) return 'unclear'
      base = strip(t.projectRoot) + spec
    } else if (place === 'user') {
      if (home === null) return 'unclear'
      base = `${home}/.claude${spec}`
    } else return 'unclear'
  }
  return coversAbsolute(norm(base), norm(t.abs))
}

/**
 * Does one write rule (allow or deny) cover this project-relative path? Only plain paths, bare file names, `folder/**`
 * forms, bare tool names and match-all patterns are understood; any other form that could reach the path is "unclear"
 * (never read as "no").
 *   - deny: only `Edit` rules count. A bare `Write`, `MultiEdit` or `NotebookEdit` blocks only that one tool.
 *   - allow: `Edit(path)`, or another write tool by name alone (or with `*`).
 *   - an allow rule is compared without regard to letter case (it then over-reports); a deny rule by exact case.
 */
function ruleCoversInside(p: ParsedRule, path: string, projectRoot: string, layer: string, kind: 'allow' | 'deny'): Covers {
  if (p.tool !== 'Edit') {
    if (kind === 'deny' || !OTHER_WRITE_TOOLS.includes(p.tool)) return 'no'
    return p.spec === null || p.spec === '*' ? 'yes' : 'no'
  }
  if (MATCH_ALL(p.spec)) return 'yes'
  const fold = kind === 'allow'
  const norm = (v: string): string => (fold ? v.toLowerCase() : v)
  const target = norm(path)
  const root = norm(trimTrailingSlashes(projectRoot))
  let spec = norm(p.spec!.trim())
  const dotSlash = spec.startsWith('./')
  if (dotSlash) spec = spec.slice(2)
  if (/^[a-z]:|^~|(^|\/)\.\.(\/|$)|\\/i.test(spec)) return 'unclear'
  // A "." segment or an empty segment inside the path is not normalized: not judged.
  if (spec.replace(/^\/+/, '').replace(/\/$/, '').split('/').some((x) => x === '.' || x === '')) return 'unclear'
  if (spec.startsWith('//') && (!root.startsWith('/') || root.includes('\\'))) return 'unclear'
  let anchored = dotSlash
  if (spec.startsWith('//')) {
    // An absolute path: understood only when it can be placed against the project folder with certainty.
    const abs = spec.slice(1)
    if (abs === root || abs.startsWith(`${root}/`)) spec = abs.slice(root.length).replace(/^\/+/, '')
    else if (!GLOB.test(abs) && !root.startsWith(`${abs.replace(/\/$/, '')}/`)) return 'no'
    else if (!GLOB.test(abs)) return 'yes'
    else return 'unclear'
    if (spec === '') return 'yes'
    anchored = true
  } else if (spec.startsWith('/')) {
    const place = slashAnchor(spec, layer)
    if (place === 'user') return 'no'
    if (place !== 'project') return 'unclear'
    spec = spec.replace(/^\/+/, '')
    anchored = true
  }
  if (!GLOB.test(spec)) {
    const bare = spec.replace(/\/$/, '')
    if (!anchored && !bare.includes('/')) {
      // A bare name follows gitignore: it matches at any depth, and a folder of that name covers the files under it.
      if (!target.split('/').includes(bare)) return 'no'
      return kind === 'deny' ? 'yes' : 'unclear'
    }
    return bare === target || target.startsWith(`${bare}/`) ? 'yes' : 'no'
  }
  const folder = FOLDER_GLOB.exec(spec)
  if (folder) return target === folder[1] || target.startsWith(`${folder[1]}/`) ? 'yes' : 'no'
  return 'unclear'
}

/** One rule against one target (a project-relative path, or an absolute one placed by the target). */
function ruleCoversWrite(p: ParsedRule, t: WriteTarget, layer: string, kind: 'allow' | 'deny'): Covers {
  const root = t.projectRoot === null ? null : strip(t.projectRoot)
  const rel = t.rel ?? (root !== null && root.startsWith('/') && t.abs.startsWith(`${root}/`) ? t.abs.slice(root.length + 1) : undefined)
  if (rel !== undefined && root !== null) return ruleCoversInside(p, rel, root, layer, kind)
  if (p.tool !== 'Edit') return kind === 'allow' && OTHER_WRITE_TOOLS.includes(p.tool) && (p.spec === null || p.spec === '*') ? 'yes' : 'no'
  return ruleCoversOutside(p, t, layer, kind)
}

/**
 * Do the deny rules close the Edit tool on this exact file? "yes" only when a rule provably does; "unclear" = a rule
 * that might, in a form that is not understood. Never "yes" when:
 *   - the rule is in a layer that is not placed (managed, command line), or its path form is not understood;
 *   - a `!` carve-out in the same layer could reopen the file;
 *   - the file system may ignore letter case (anything but Linux) and the rule matched by exact case.
 * A closed Edit tool does not close a program that writes the file: see the program route in doors.ts.
 */
export function denyCoversFile(denyRules: readonly DenyRule[], t: WriteTarget, platform: NodeJS.Platform | undefined): Covers {
  let unclear = false
  for (const d of denyRules) {
    const p = parseRule(d.rule)
    if (!p || p.tool !== 'Edit' || p.spec?.trim().startsWith('!')) continue
    let c = ruleCoversWrite(p, t, d.layer, 'deny')
    if (c === 'yes') {
      const reopened = denyRules.some((n) => {
        const np = parseRule(n.rule)
        if (!np || np.tool !== 'Edit' || n.layer !== d.layer || np.spec === null || !np.spec.trim().startsWith('!')) return false
        const rest = np.spec.trim().slice(1)
        // A "!" pattern is read from the current folder even after a "/" or "~/": a form like that is not placed.
        if (/^[/~]/.test(rest)) return true
        return ruleCoversWrite({ tool: 'Edit', spec: rest }, t, n.layer, 'deny') !== 'no'
      })
      if (reopened) c = 'unclear'
      // On a file system that ignores letter case, a rule that matched by exact case may miss the same file in another case.
      else if (platform !== 'linux' && /[A-Za-z]/.test(p.spec ?? '')) c = 'unclear'
    }
    if (c === 'yes') return 'yes'
    if (c === 'unclear') unclear = true
  }
  return unclear ? 'unclear' : 'no'
}

/** The same for a file inside the project, given as a project-relative path (the doors check). */
export function denyCoversWrite(denyRules: readonly DenyRule[], path: string, projectRoot: string, platform: NodeJS.Platform | undefined): Covers {
  return denyCoversFile(denyRules, { abs: `${strip(projectRoot)}/${path}`, rel: path, projectRoot }, platform)
}

/** Does an always-allow write rule cover this project-relative path? Any form that could reach it and is not understood is "unclear". */
export function allowCoversWrite<R extends { rule: string; layer: string; effective: boolean; cancelledBy?: unknown }>(
  rules: readonly R[],
  path: string,
  projectRoot: string,
): { covers: Covers; rule: R | null } {
  const t: WriteTarget = { abs: `${strip(projectRoot)}/${path}`, rel: path, projectRoot }
  let unclear = false
  for (const r of rules) {
    if (!r.effective || r.cancelledBy) continue
    const p = parseRule(r.rule)
    if (!p) continue
    const c = ruleCoversWrite(p, t, r.layer, 'allow')
    if (c === 'yes') return { covers: 'yes', rule: r }
    if (c === 'unclear') unclear = true
  }
  return { covers: unclear ? 'unclear' : 'no', rule: null }
}

const denyOf = (denyRules: readonly DenyRule[], tool: string): boolean =>
  denyRules.some((d) => {
    const p = parseRule(d.rule)
    return !!p && p.tool === tool && (p.spec === null || p.spec === '*' || p.spec === '**')
  })

/**
 * Every shell tool is denied, so no program can be started. A Bash deny alone does not cover the PowerShell tool:
 * it is on by default on Windows, and anywhere a settings file switches it on. On Linux or macOS without that switch
 * it is off. When the platform is not known, the PowerShell tool may be on, so it needs its own deny too.
 * (The process environment is not read, so a switch set only there is not seen.)
 */
export function denyCoversShell(denyRules: readonly DenyRule[], powerShellToolOn: boolean, platform: NodeJS.Platform | undefined): boolean {
  if (!denyOf(denyRules, 'Bash')) return false
  const powerShellOff = (platform === 'linux' || platform === 'darwin') && !powerShellToolOn
  return powerShellOff || denyOf(denyRules, 'PowerShell')
}
