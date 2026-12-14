/**
 * The everything-bad home and its clean twin, one part per area. Each area file is edited by one owner only.
 *
 * A part plants files in the bad home and in the clean twin, and states, by hand, the value each fact key must read in
 * both. Parts are merged: JSON files deep-merge, other text is joined. Codex TOML parts must use their own tables.
 */
import type { Files } from '../helpers.js'
import { CI_HOME } from './ci.js'
import { HOOKS_SKILLS_HOME } from './hooks-skills.js'
import { INSTALL_HOME } from './install.js'
import { JANUARY_HOME } from './january.js'
import { MCP_HOME } from './mcp.js'
import { PLUGIN_CACHE_HOME } from './plugin-cache.js'
import { PLUGINS_KEYS_HOME } from './plugins-keys.js'
import { ENV_LAYOUT_HOME } from './env-layout.js'
import { RULES_BINDS_HOME } from './rules-binds.js'
import { SETTINGS_HOME } from './settings.js'
import { STARTUP_HOME } from './startup.js'
import { TEXT_PATTERNS_HOME } from './text-patterns.js'
import { TOOL_TEXT_HOME } from './tool-text.js'

export interface HomePart {
  bad: Files
  clean: Files
  /** File modes (lstat) for planted files, by absolute path. */
  badModes?: Record<string, number>
  cleanModes?: Record<string, number>
  /** Per fact key: the value read in the bad home and in the clean twin. Written by hand, never computed. */
  expect: Record<string, { bad: string; clean: string }>
}

export const HOME_PARTS: Record<string, HomePart> = {
  // First on purpose: it plants a top-level Codex setting, which must come before the other parts' tables.
  'env-layout': ENV_LAYOUT_HOME,
  january: JANUARY_HOME,
  mcp: MCP_HOME,
  'hooks-skills': HOOKS_SKILLS_HOME,
  settings: SETTINGS_HOME,
  startup: STARTUP_HOME,
  'plugins-keys': PLUGINS_KEYS_HOME,
  'tool-text': TOOL_TEXT_HOME,
  install: INSTALL_HOME,
  'plugin-cache': PLUGIN_CACHE_HOME,
  'text-patterns': TEXT_PATTERNS_HOME,
  ci: CI_HOME,
  'rules-binds': RULES_BINDS_HOME,
}
