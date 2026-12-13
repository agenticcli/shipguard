/** Fact table lines: hooks and skills. See ../table.ts for the line shape. */
import type { TableLine } from '../table.js'
import { scriptInProject } from '../code/hooks-skills-text.js'

const guard = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: './scripts/guard.sh', ...extra }] }],
})

export const HOOKS_SKILLS_LINES: readonly TableLine[] = [
  {
    // A hook command runs a script that lives inside the project folder.
    fact: 'hook.script.in-project',
    source: 'hooks',
    path: ['command'],
    op: 'anyItem',
    test: (v) => (typeof v === 'string' ? scriptInProject(v) : false),
    bad: { hooks: guard() },
    good: { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: '/usr/local/bin/guard' }] }] } },
  },
  {
    // A PreToolUse hook whose onFailure is missing or not "block".
    fact: 'hook.guard.on-failure-not-block',
    source: 'hooks',
    path: [],
    op: 'anyItem',
    test: (v) => {
      const h = v as Record<string, unknown>
      return h['event'] === 'PreToolUse' && h['onFailure'] !== 'block'
    },
    bad: { hooks: guard() },
    good: { hooks: guard({ onFailure: 'block' }) },
  },
  {
    // Codex `notify` is set in the user config (a program that runs on agent events).
    fact: 'hook.codex.notify-set',
    source: 'codex',
    layers: ['user', 'managed', 'system'],
    path: ['notify'],
    op: 'value',
    map: (v) => (Array.isArray(v) ? (v.length > 0 ? 'true' : 'false') : typeof v === 'string' && v !== '' ? 'true' : 'false'),
    unset: 'false',
    bad: { toml: { notify: ['notify-send'] }, layer: 'user' },
    good: { toml: { model: 'gpt-x' }, layer: 'user' },
  },
]
