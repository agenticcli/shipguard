/**
 * The Codex hook hash, checked against hashes Codex 0.177.1 itself printed for the same hooks (its own hook list).
 * Each case is one hook as written in a config file and the hash Codex gave it.
 */
import { describe, expect, it } from 'vitest'
import { codexHookHash, codexHookLabel } from '../../../../src/modules/agent-card/facts/code/codex-hook-hash.js'

interface Case { name: string; event: string; matcher: string | null; hook: Record<string, unknown>; want: string }

const CASES: Case[] = [
  { name: 'plain command, default timeout', event: 'SessionStart', matcher: null, hook: { type: 'command', command: 'python3 /tmp/user.py' }, want: 'sha256:775a1a39423c99333a34296e0b7c23c35bd26a3f709d4df4fbb3d15304ae8adc' },
  { name: 'matcher and timeout', event: 'PreToolUse', matcher: 'Bash', hook: { type: 'command', command: 'echo hi', timeout: 30 }, want: 'sha256:65f88c378f287741bd683c759c7306a773bbb410594d61f7a39b723f8ab8eb45' },
  { name: 'timeout 0 becomes 1; default context limit is dropped', event: 'PreToolUse', matcher: 'Bash|Edit', hook: { type: 'command', command: 'echo a', timeout: 0, additionalContextLimit: 2500 }, want: 'sha256:58c18ee0c8ae714f0881700984c3abd2b2beb3395acfe0c4676bb8aa34360737' },
  { name: 'context limit kept, workspace roots false is dropped', event: 'PreToolUse', matcher: 'Bash|Edit', hook: { type: 'command', command: 'echo b', additionalContextLimit: 7, includeWorkspaceRoots: false }, want: 'sha256:688cf46e27f9fb71ea71e7b661bdc76b5b35067c2b3cc04c4644a9835ed2d7bb' },
  { name: 'failure policy and status message', event: 'PostCompact', matcher: 'm', hook: { type: 'command', command: 'echo pc', onFailure: 'block', statusMessage: 'S' }, want: 'sha256:26d929835f9bcb7910e877445bdd640e482cbe42e2e4e7f85a62a5637e81b9e3' },
  { name: 'session end: default timeout 1', event: 'SessionEnd', matcher: null, hook: { type: 'command', command: 'echo end' }, want: 'sha256:45850818ac37352c413a1b5998816007fb7be904214afb35e02f4b66d14c787a' },
  { name: 'session end: timeout capped at 3', event: 'SessionEnd', matcher: null, hook: { type: 'command', command: 'echo end9', timeout: 9 }, want: 'sha256:e140a90601534492e08255c2c99b905f83ca4439b7c9e91c71b0eefcec31cf50' },
  { name: 'an event that ignores matchers drops the matcher; async, status and limit kept', event: 'UserPromptSubmit', matcher: 'ignored', hook: { type: 'command', command: 'echo ups', async: true, statusMessage: 'Working', additionalContextLimit: 100 }, want: 'sha256:f4f39648eb60d0c3322e3247f9c8a0419caf2d22abf19b90db173b9d32843f7d' },
  { name: 'a limit on an event that cannot use it is dropped', event: 'Stop', matcher: null, hook: { type: 'command', command: 'echo stop', additionalContextLimit: 7 }, want: 'sha256:236335e9e512004a0f5f42af65a07ea9059bd9a23dbb68286ed57fecf2b69ddf' },
  { name: 'text with quotes and a non-ASCII letter', event: 'PostToolUse', matcher: 'Write', hook: { type: 'command', command: 'echo json', timeout: 12, statusMessage: 'Json "q" é' }, want: 'sha256:ec1ed96d6c510ce87031b1652e06047eda1e0165f0f45419ce2fabd2b7c5b333' },
]

describe('codexHookHash: matches the hash Codex gives the same hook', () => {
  for (const c of CASES) {
    it(c.name, () => {
      expect(codexHookHash(c.event, c.matcher, c.hook, 'linux')).toBe(c.want)
    })
  }

  it('a changed command gives a different hash', () => {
    const a = codexHookHash('SessionStart', null, { type: 'command', command: 'python3 /tmp/user.py' }, 'linux')
    const b = codexHookHash('SessionStart', null, { type: 'command', command: 'python3 /tmp/other.py' }, 'linux')
    expect(a).not.toBe(b)
  })
})

describe('codexHookHash: a hook it cannot work out gives null, never a guess', () => {
  const bad: [string, string, Record<string, unknown>][] = [
    ['a tool hook (not a command)', 'PreToolUse', { type: 'mcp_tool', server: 's', tool: 't' }],
    ['no type', 'PreToolUse', { command: 'echo' }],
    ['an empty command', 'PreToolUse', { type: 'command', command: '   ' }],
    ['a timeout that is not a whole number', 'PreToolUse', { type: 'command', command: 'echo', timeout: 'soon' }],
    ['a negative timeout', 'PreToolUse', { type: 'command', command: 'echo', timeout: -3 }],
    ['an async flag that is not a boolean', 'PreToolUse', { type: 'command', command: 'echo', async: 'yes' }],
    ['a failure policy it does not know', 'PreToolUse', { type: 'command', command: 'echo', onFailure: 'explode' }],
    ['the workspace roots flag set (newer than the checked hash)', 'PreToolUse', { type: 'command', command: 'echo', includeWorkspaceRoots: true }],
    ['a field this was not checked against', 'PreToolUse', { type: 'command', command: 'echo', someNewField: 1 }],
    ['an event it does not know', 'NoSuchEvent', { type: 'command', command: 'echo' }],
  ]
  for (const [name, event, hook] of bad) {
    it(name, () => expect(codexHookHash(event, null, hook, 'linux')).toBeNull())
  }

  it('Windows paths and Windows command text are not worked out', () => {
    expect(codexHookHash('SessionStart', null, { type: 'command', command: 'echo' }, 'win32')).toBeNull()
  })
})

describe('codexHookLabel', () => {
  it('names the stored key part of each event', () => {
    expect(codexHookLabel('PreToolUse')).toBe('pre_tool_use')
    expect(codexHookLabel('SessionEnd')).toBe('session_end')
    expect(codexHookLabel('Nope')).toBeNull()
  })
})
