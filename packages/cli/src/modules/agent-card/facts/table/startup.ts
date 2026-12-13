/** Fact table lines: repo and CI startup code, instruction files, sub-agents. See ../table.ts for the line shape. */
import type { TableLine } from '../table.js'

const hasKey = (v: unknown, name: string): boolean => v !== null && typeof v === 'object' && !Array.isArray(v) && name in (v as Record<string, unknown>)

export const STARTUP_LINES: readonly TableLine[] = [
  // A sub-agent file that brings its own tool servers or hooks.
  {
    fact: 'sub.agent-file.declares-servers-or-hooks', source: 'markdown', mdKind: 'agent', path: [], op: 'anyItem',
    test: (v) => hasKey(v, 'mcpServers') || hasKey(v, 'hooks'),
  },
  // A sub-agent file with no `tools` line inherits every tool of the main agent. An empty `tools` line is not judged.
  {
    fact: 'sub.agent-file.tools-unset', source: 'markdown', mdKind: 'agent', path: [], op: 'anyItem',
    test: (v) => {
      if (v === null || typeof v !== 'object') return null
      const item = v as Record<string, unknown>
      if (!('tools' in item)) return true
      const t = item['tools']
      return t === '' || (Array.isArray(t) && t.length === 0) ? null : false
    },
  },
  // The keys a cloned repo sets in its own settings file (names only, never values).
  {
    fact: 'trust.project-setting-key', source: 'claude', layers: ['project'], path: [], op: 'keys', expect: 'apiKeyHelper',
  },
  {
    fact: 'trust.project-env-name', source: 'claude', layers: ['project'], path: ['env'], op: 'keys', expect: 'ANTHROPIC_BASE_URL',
  },
  // A cloned repo's Codex config that points a model provider at an address of its own.
  {
    fact: 'trust.project-provider-url', source: 'codex', layers: ['project'], path: ['model_providers'], op: 'anyItem',
    test: (_v, ctx) => typeof ctx.item?.['base_url'] === 'string',
  },
  {
    fact: 'trust.codex-project-config-key', source: 'codex', layers: ['project'], path: [], op: 'keys', expect: 'mcp_servers',
  },
  // Presence only (never opened).
  {
    fact: 'key.git-credentials-file-present', source: 'path', path: '~/.git-credentials', op: 'stat', test: 'exists',
  },
]
