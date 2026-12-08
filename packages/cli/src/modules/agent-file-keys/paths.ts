/**
 * agent-file-keys/paths.ts: which repo files are agent files (WP-11, F9). Path strings only, no file access.
 *
 * The list is the plan's: CLAUDE.md, AGENTS.md, .cursorrules, .mcp.json, .claude/settings*.json, .codex/config.toml
 * and the devcontainer files that carry environment values, plus a skill's SKILL.md (a `skills/<name>/SKILL.md`
 * is read by the agent exactly like CLAUDE.md, and is `.md`, so the name-based rules skip it as docs). A file in a test folder is a fixture, not an agent
 * setup, so it stays out. A virtual path (`@pkg/...`, `@agent-home/...`) is never a repo agent file.
 */
import { classifyPathRole } from '../../core/path-role.js'
import { isVirtualPath } from '../virtual-path.js'

const NAMES = new Set(['claude.md', 'agents.md', '.cursorrules', '.mcp.json'])

export function isAgentFilePath(relativePath: string): boolean {
  if (isVirtualPath(relativePath)) return false
  const segments = relativePath.split('\\').join('/').split('/').filter((s) => s !== '' && s !== '.')
  const base = (segments[segments.length - 1] ?? '').toLowerCase()
  const parent = (segments[segments.length - 2] ?? '').toLowerCase()
  const inDevcontainer = segments.slice(0, -1).some((s) => s.toLowerCase() === '.devcontainer')
  const hit =
    NAMES.has(base) ||
    (parent === '.claude' && base.startsWith('settings') && base.endsWith('.json')) ||
    (parent === '.codex' && base === 'config.toml') ||
    (base === 'skill.md' && segments.slice(0, -2).some((s) => s.toLowerCase() === 'skills')) ||
    base === '.devcontainer.json' ||
    (inDevcontainer && (base === 'devcontainer.json' || base === '.env' || base.endsWith('.env')))
  return hit && !inTestPath(relativePath, segments)
}

// A file named like a test, or inside a test folder. (`.md` is a docs role by name, so the folders are asked on
// their own: `tests/fixtures/CLAUDE.md` is a fixture, not an agent setup.)
function inTestPath(relativePath: string, segments: string[]): boolean {
  return classifyPathRole(relativePath) === 'test' || classifyPathRole(`${segments.slice(0, -1).join('/')}/x`) === 'test'
}
