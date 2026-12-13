/**
 * agent-inventory/classify.ts: which repo paths are agent settings, skills, plugins or MCP files, and how many MCP
 * servers a file declares. Pure: strings in, numbers out, no fs.
 *
 * Counting rules (the "hand count" the plan's test compares with):
 *  - settings: `.claude/settings.json`, `.claude/settings.local.json`, `.codex/config.toml`, `.cursor/hooks.json`, `.cursor/cli.json` at the repo root
 *  - skills: `<root>/<name>/SKILL.md` for root in `.claude/skills`, `.codex/skills`, `.cursor/skills`, `.agents/skills`
 *    (repo root), and `<plugin>/skills/<name>/SKILL.md` inside a plugin
 *  - plugins: every `.claude-plugin/plugin.json` and `.cursor-plugin/plugin.json`, at any depth
 *  - MCP files: `.mcp.json`, `.cursor/mcp.json`, `.vscode/mcp.json` at the repo root, and `<plugin>/.mcp.json` inside a plugin
 *  - instruction files: `CLAUDE.md`, `CLAUDE.local.md` and `AGENTS.md` at the repo root or in a sub-folder (the tools load them from sub-folders too; a path with a
 *    test, fixture or node_modules folder does not count), `.cursorrules`, `.cursor/rules/<file>.md|.mdc` and `.claude/agents/<name>.md` at the repo root. Counted, never parsed.
 *  - MCP servers: the keys of `mcpServers` (`servers` in `.vscode/mcp.json`) of an MCP file, plus the `[mcp_servers.<name>]`
 *    tables of `.codex/config.toml`. A file that does not parse is counted as a file and as `unparsed`, never as zero servers.
 * Names chosen by the repo (a skill folder called `docs` or `test`) change nothing: only the fixed anchors above count.
 */

export type ItemKind = 'settings-json' | 'settings-toml' | 'skill-md' | 'plugin-json' | 'mcp-json' | 'instruction-md' | 'plugin-hooks'

export interface RepoItem {
  rel: string
  kind: ItemKind
}

const ROOT_SETTINGS: Readonly<Record<string, ItemKind>> = {
  '.claude/settings.json': 'settings-json',
  '.claude/settings.local.json': 'settings-json',
  '.codex/config.toml': 'settings-toml',
  '.cursor/hooks.json': 'settings-json',
  '.cursor/cli.json': 'settings-json',
}
const ROOT_MCP: readonly string[] = ['.mcp.json', '.cursor/mcp.json', '.vscode/mcp.json']
const SKILL_ROOTS: readonly string[] = ['.claude/skills', '.codex/skills', '.cursor/skills', '.agents/skills']
const PLUGIN_SUFFIXES: readonly string[] = ['.claude-plugin/plugin.json', '.cursor-plugin/plugin.json']

const INSTRUCTION_NAMES: readonly string[] = ['CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md']
/** A folder with one of these names holds samples or test data, not the project's own agent setup. */
const NOT_THE_PROJECTS_OWN: ReadonlySet<string> = new Set(['node_modules', 'fixtures', '__fixtures__', 'testdata', 'test', 'tests', '__tests__'])

/** Is this path an instruction file (see the counting rules above)? */
function isInstructionFile(rel: string): boolean {
  const parts = rel.split('/')
  const name = parts[parts.length - 1]
  if (INSTRUCTION_NAMES.includes(name)) return !parts.slice(0, -1).some((p) => NOT_THE_PROJECTS_OWN.has(p))
  if (rel === '.cursorrules') return true
  if (parts.length === 3 && parts[0] === '.cursor' && parts[1] === 'rules') return /\.(md|mdc)$/.test(name)
  if (parts.length === 3 && parts[0] === '.claude' && parts[1] === 'agents') return name.endsWith('.md')
  return false
}

/** The plugin folders in a path list: `''` for the repo root, else `dir/`. */
function pluginDirs(rels: readonly string[]): Set<string> {
  const dirs = new Set<string>()
  for (const rel of rels) {
    for (const suffix of PLUGIN_SUFFIXES) {
      if (rel === suffix) dirs.add('')
      else if (rel.endsWith('/' + suffix)) dirs.add(rel.slice(0, rel.length - suffix.length))
    }
  }
  return dirs
}

/** Every counted item among `rels` (repo-relative, `/` separated), sorted by path, each path once. */
export function classifyRepoPaths(rels: readonly string[]): RepoItem[] {
  const plugins = pluginDirs(rels)
  const out = new Map<string, ItemKind>()
  for (const rel of rels) {
    if (typeof rel !== 'string' || rel.length === 0) continue
    if (isInstructionFile(rel)) out.set(rel, 'instruction-md')
    else if (ROOT_SETTINGS[rel]) out.set(rel, ROOT_SETTINGS[rel])
    else if (ROOT_MCP.includes(rel)) out.set(rel, 'mcp-json')
    else if (PLUGIN_SUFFIXES.some((s) => rel === s || rel.endsWith('/' + s))) out.set(rel, 'plugin-json')
    else if (rel.endsWith('/SKILL.md')) {
      const parts = rel.split('/')
      const underRoot = SKILL_ROOTS.some((root) => rel.startsWith(root + '/') && parts.length === root.split('/').length + 2)
      const underPlugin = parts.length >= 3 && parts[parts.length - 3] === 'skills' && plugins.has(parts.slice(0, -3).join('/') + (parts.length > 3 ? '/' : ''))
      if (underRoot || underPlugin) out.set(rel, 'skill-md')
    } else if (rel === 'hooks/hooks.json' || rel.endsWith('/hooks/hooks.json')) {
      // Read for the change alert (facts.ts), never counted.
      if (plugins.has(rel.slice(0, rel.length - 'hooks/hooks.json'.length))) out.set(rel, 'plugin-hooks')
    } else if (rel === '.mcp.json' || rel.endsWith('/.mcp.json')) {
      if (plugins.has(rel.slice(0, rel.length - '.mcp.json'.length))) out.set(rel, 'mcp-json')
    }
  }
  return [...out.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([rel, kind]) => ({ rel, kind }))
}

export interface ServerCount {
  servers: number
  /** The file could not be read as the format it should be (bad JSON, `mcpServers` not an object). */
  unparsed: boolean
}

const TOML_SERVER_TABLE = /^[ \t]*\[[ \t]*mcp_servers[ \t]*\.[ \t]*("[^"\n]{0,200}"|'[^'\n]{0,200}'|[A-Za-z0-9_-]{1,200})[ \t]*\][ \t]*(?:#.*)?$/gm

export interface ServerList {
  /** The server names the file declares, in file order (a name is repo-chosen text: clean it before it is printed). */
  names: string[]
  unparsed: boolean
}

/** MCP servers a file declares, by name (see the counting rules above). Pure and bounded by the file size cap. */
export function listServers(kind: ItemKind, rel: string, text: string): ServerList {
  if (kind === 'settings-toml') {
    const names = new Set<string>()
    // Deduped on the raw table name so the count stays what it was; the quotes of a quoted name are dropped for display.
    for (const m of text.matchAll(TOML_SERVER_TABLE)) names.add(m[1])
    return { names: [...names].map((n) => n.replace(/^(["'])(.*)\1$/, '$2')), unparsed: false }
  }
  if (kind !== 'mcp-json') return { names: [], unparsed: false }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { names: [], unparsed: true }
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return { names: [], unparsed: true }
  const obj = parsed as Record<string, unknown>
  const key = rel === '.vscode/mcp.json' ? 'servers' : 'mcpServers'
  if (!Object.prototype.hasOwnProperty.call(obj, key)) return { names: [], unparsed: false }
  const servers = obj[key]
  if (typeof servers !== 'object' || servers === null || Array.isArray(servers)) return { names: [], unparsed: true }
  return { names: Object.keys(servers), unparsed: false }
}

/** MCP servers a file declares (see the counting rules above). Pure and bounded by the file size cap. */
export function countServers(kind: ItemKind, rel: string, text: string): ServerCount {
  const { names, unparsed } = listServers(kind, rel, text)
  return { servers: names.length, unparsed }
}
