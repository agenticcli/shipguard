/**
 * python-manifest.ts: reads the Python dependency manifests of a project folder by string matching (no TOML
 * parser, no AST, no new dependency). Files: requirements*.txt, pyproject.toml ([project] dependencies and
 * [tool.poetry.dependencies]), Pipfile ([packages]), setup.py (install_requires list literal). Local and read-only;
 * a malformed file adds nothing and warns once, it never throws.
 */
import { join } from 'node:path'
import { isRealFile, listDir, readManifest, warnOnce } from './manifest-read.js'

export interface PythonManifests {
  /** At least one Python manifest file exists in the folder. */
  present: boolean
  /** Normalised (lower-case, `-` for `_` and `.`) dependency names found. */
  deps: Set<string>
}

const MAX_REQUIREMENTS_FILES = 10
const MAX_DEPS = 5000

const normalise = (name: string): string => name.toLowerCase().replace(/[-_.]+/g, '-')

/** Package name at the start of a requirement string ("fastapi[all]>=0.1; python_version>'3'" -> "fastapi"). */
function requirementName(spec: string): string | null {
  const m = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(spec)
  return m ? normalise(m[1]) : null
}

/** Quoted strings of a list literal that starts right after `[` at `from`; stops at the matching `]` outside quotes. */
function listStrings(text: string, from: number): string[] {
  const out: string[] = []
  let i = from
  while (i < text.length && out.length < MAX_DEPS) {
    const c = text[i]
    if (c === ']') break
    if (c === '#') { while (i < text.length && text[i] !== '\n') i++; continue }
    if (c === '"' || c === "'") {
      const end = text.indexOf(c, i + 1)
      if (end < 0) break
      out.push(text.slice(i + 1, end))
      i = end + 1
      continue
    }
    i++
  }
  return out
}

/** Body text of each `[section]` header of a TOML-like file, keyed by the header text. */
function sections(text: string): Map<string, string> {
  const map = new Map<string, string>()
  let name = ''
  let body: string[] = []
  const flush = () => { map.set(name, (map.get(name) ?? '') + body.join('\n')) }
  for (const line of text.split('\n')) {
    const h = /^\s*\[([^\][]+)\]\s*(#.*)?$/.exec(line)
    if (h) { flush(); name = h[1].trim(); body = [] } else body.push(line)
  }
  flush()
  return map
}

/** Keys of `name = value` lines in a section body (Pipfile packages, poetry dependencies). */
function keyNames(body: string): string[] {
  const out: string[] = []
  for (const line of body.split('\n')) {
    const m = /^\s*"?([A-Za-z0-9][A-Za-z0-9._-]*)"?\s*=/.exec(line)
    if (m) out.push(normalise(m[1]))
  }
  return out
}

function fromRequirementsTxt(text: string): string[] {
  const out: string[] = []
  for (const raw of text.split('\n')) {
    const line = raw.replace(/(^|\s)#.*$/, '').trim()
    if (line === '' || line.startsWith('-')) continue
    const name = requirementName(line)
    if (name) out.push(name)
  }
  return out
}

function fromPyproject(text: string): string[] {
  const secs = sections(text)
  const out: string[] = []
  const project = secs.get('project') ?? ''
  const m = /(^|\n)\s*dependencies\s*=\s*\[/.exec(project)
  if (m) for (const s of listStrings(project, m.index + m[0].length)) { const n = requirementName(s); if (n) out.push(n) }
  for (const k of keyNames(secs.get('tool.poetry.dependencies') ?? '')) if (k !== 'python') out.push(k)
  return out
}

function fromPipfile(text: string): string[] {
  return keyNames(sections(text).get('packages') ?? '')
}

function fromSetupPy(text: string): string[] {
  const m = /install_requires\s*=\s*\[/.exec(text)
  if (!m) return []
  const out: string[] = []
  for (const s of listStrings(text, m.index + m[0].length)) { const n = requirementName(s); if (n) out.push(n) }
  return out
}

function parse(rel: string, text: string, parser: (t: string) => string[], deps: Set<string>): void {
  try {
    for (const d of parser(text)) deps.add(d)
  } catch (err) {
    warnOnce(`Could not read ${rel}: ${err instanceof Error ? err.message : String(err)}`)
  }
}

/** The Python manifests directly in `dir` (depth 1; never follows a symlink). */
export function readPythonManifests(dir: string): PythonManifests {
  const deps = new Set<string>()
  let present = false
  const requirements = listDir(dir, '')
    .filter((n) => /^requirements[A-Za-z0-9._-]*\.txt$/.test(n) && isRealFile(join(dir, n)))
    .slice(0, MAX_REQUIREMENTS_FILES)
  if (requirements.length > 0) present = true
  for (const rel of requirements) {
    const text = readManifest(dir, rel)
    if (text !== null) parse(rel, text, fromRequirementsTxt, deps)
  }
  const fixed: Array<[string, (t: string) => string[]]> = [
    ['pyproject.toml', fromPyproject], ['Pipfile', fromPipfile], ['setup.py', fromSetupPy],
  ]
  for (const [rel, parser] of fixed) {
    if (!isRealFile(join(dir, rel))) continue
    present = true
    const text = readManifest(dir, rel)
    if (text !== null) parse(rel, text, parser, deps)
  }
  return { present, deps }
}
