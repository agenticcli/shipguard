/**
 * agent-card/deny-match.ts: where a leading "/" in a Claude permission path starts. Shared by the doors (doors.ts) and the
 * setup lock (change-guard/check.ts), so both read a path rule the same way.
 *
 * Vendor rule (permissions page, "Where a pattern anchors"):
 *   - "//path" and "~/path" are absolute;
 *   - a single leading "/" is NOT the file system root: it starts at the project folder for project settings, and at the user
 *     settings folder for user settings;
 *   - any other layer (managed, command line, or one that is not known) has no place that is known.
 * Pure string logic: nothing is read.
 */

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
