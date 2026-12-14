/**
 * The whole fact table: one file per area, joined here. Each area file is edited by one owner only; this file changes
 * only when an area file is added.
 */
import type { TableLine } from '../table.js'
import { HOOKS_SKILLS_LINES } from './hooks-skills.js'
import { MCP_LINES } from './mcp.js'
import { MORE_SETTINGS_LINES } from './more-settings.js'
import { PLUGINS_KEYS_LINES } from './plugins-keys.js'
import { SETTINGS_LINES } from './settings.js'
import { STARTUP_LINES } from './startup.js'

export const TABLE: readonly TableLine[] = [...MCP_LINES, ...HOOKS_SKILLS_LINES, ...SETTINGS_LINES, ...STARTUP_LINES, ...PLUGINS_KEYS_LINES, ...MORE_SETTINGS_LINES]
