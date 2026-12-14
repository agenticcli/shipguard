import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanName, NAME_CAP, NO_NAME, ODD_NAME, SECRET_NAME } from '../../../src/modules/session-history/names.js'
import { readSessions, summarizeWeek, compareWeeks, readCodexSessions } from '../../../src/modules/session-history/index.js'
import { SINCE, UNTIL, at, call, projectFile, removeTemp, result, subagentFile, tempRoot, writeSession } from './helpers.js'

// Made-up key shapes, built from parts like the repo's other fixtures.
const FAKE_TOKEN = ['ghp', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'].join('_')
const FAKE_DASHED = ['sk', 'fixture', 'A1b2C3d4E5f6G7h8I9j0K1l2'].join('-')
const FAKE_RUN = 'q1w2e3r4t5y6u7i8o9p0a1s2'

let root = ''
beforeEach(() => {
  root = tempRoot()
})
afterEach(() => removeTemp(root))

describe('names: every name goes through one step', () => {
  it('replaces a secret-looking name with a fixed word', () => {
    expect(cleanName(FAKE_TOKEN)).toBe(SECRET_NAME)
    expect(cleanName(FAKE_DASHED)).toBe(SECRET_NAME)
    expect(cleanName(FAKE_RUN)).toBe(SECRET_NAME)
    expect(cleanName(`tool_${FAKE_RUN}`)).toBe(SECRET_NAME)
  })

  it('keeps ordinary names, including a hook script name and a plugin server name', () => {
    for (const ok of ['Bash', 'WebFetch', 'mcp_server-1', 'plugin_figma_figma', 'kill-guard.sh', 'code-review', 'PreToolUse']) {
      expect(cleanName(ok)).toBe(ok)
    }
  })

  it('replaces text, paths, links, control characters and non-strings with a fixed word', () => {
    expect(cleanName('open the file /work/someone/x.ts')).toBe(ODD_NAME)
    expect(cleanName('/work/someone/x.ts')).toBe(ODD_NAME)
    expect(cleanName('https://example.org/x')).toBe(NO_NAME)
    expect(cleanName('a\u001b[31mb')).toBe(ODD_NAME)
    expect(cleanName('')).toBe(NO_NAME)
    expect(cleanName(42)).toBe(NO_NAME)
    expect(cleanName(null)).toBe(NO_NAME)
    expect(cleanName('x'.repeat(10_000))).toBe(ODD_NAME)
  })

  it('caps the length', () => {
    const long = 'a'.repeat(NAME_CAP + 20)
    expect(cleanName(long).length).toBeLessThanOrEqual(NAME_CAP)
  })

  it('a name that looks like a secret never reaches the output, in a tool, a server, a tool-server tool or a sub-agent type', async () => {
    writeSession(projectFile(root), [
      call(at(8), 'a', FAKE_TOKEN),
      call(at(8, '10:01:00'), 'b', `mcp__${FAKE_DASHED}__${FAKE_RUN}`),
      call(at(8, '10:02:00'), 'c', 'Agent', { subagent_type: FAKE_RUN }),
      result(at(8, '10:02:01'), 'a', `PreToolUse:${FAKE_TOKEN} hook error: [bash ${FAKE_RUN}.sh]: x`, true),
    ])
    const out = JSON.stringify(await readSessions({ roots: [root], since: SINCE, until: UNTIL }))
    for (const secret of [FAKE_TOKEN, FAKE_DASHED, FAKE_RUN]) expect(out).not.toContain(secret)
    expect(out).toContain(SECRET_NAME)
  })
})

describe('output holds no text from the session files', () => {
  it('keeps no message text, tool input, tool output, prompt, path or result body', async () => {
    const SENTINEL = 'SENTINEL_TEXT_9f3'
    writeSession(projectFile(root), [
      { type: 'user', timestamp: at(8), message: { role: 'user', content: `prompt ${SENTINEL} /work/someone/project/secret.ts` }, cwd: `/work/someone/${SENTINEL}` },
      call(at(8, '10:00:01'), 'a', 'Bash', { command: `cat /work/someone/${SENTINEL}.env`, description: SENTINEL }),
      result(at(8, '10:00:02'), 'a', `PreToolUse:Bash hook error: [bash /work/someone/hooks/path-guard.sh --flag ${SENTINEL}]: ${SENTINEL} body`, true),
      call(at(8, '10:00:03'), 'b', 'Agent', { subagent_type: 'reviewer', prompt: `review ${SENTINEL}`, description: SENTINEL }),
      call(at(8, '10:00:04'), 'c', 'mcp__docs__search', { query: SENTINEL }),
      result(at(8, '10:00:05'), 'c', `error body ${SENTINEL} /work/someone/x`, true),
      { type: 'assistant', timestamp: at(8, '10:00:06'), message: { id: 'm', content: [{ type: 'text', text: `answer ${SENTINEL}` }] } },
      { type: 'system', subtype: 'stop_hook_summary', timestamp: at(8, '10:00:07'), hookInfos: [{ command: `bash /work/someone/hooks/stop-guard.sh ${SENTINEL}` }], hookErrors: [SENTINEL], failedHookErrorIndexes: [0] },
    ])
    writeSession(subagentFile(root), [call(at(8, '10:01:00'), 's', 'Read', { file_path: `/work/someone/${SENTINEL}` })])
    writeFileSync(subagentFile(root).replace('.jsonl', '.meta.json'), JSON.stringify({ agentType: 'reviewer', description: SENTINEL, model: 'm' }))
    const read = await readSessions({ roots: [root], since: SINCE, until: UNTIL })
    const summary = summarizeWeek(read.sessions, { serversConfigured: ['docs'], hooksConfigured: ['path-guard.sh'], toolsAllowedWithoutAsking: [`Bash(echo ${SENTINEL}:*)`], subagentFiles: ['reviewer.md'] })
    const everything = JSON.stringify([read, summary, compareWeeks(summary, summary)])
    expect(everything).not.toContain(SENTINEL)
    expect(everything).not.toContain('/work/')
    expect(everything).not.toContain('someone')
    expect(everything).not.toContain('folder-slug')
    // The hook script is named by its file name only.
    expect(read.sessions[0]!.hookDenials).toEqual([{ event: 'PreToolUse', tool: 'Bash', guard: 'path-guard.sh', count: 1 }])
    expect(read.sessions[0]!.hookErrors).toEqual([{ event: 'Stop', guard: 'stop-guard.sh', count: 1 }])
  })

  it('a session record has only the allowed keys', async () => {
    writeSession(projectFile(root), [call(at(8), 'a', 'Bash')])
    const { sessions } = await readSessions({ roots: [root], since: SINCE, until: UNTIL })
    expect(Object.keys(sessions[0]!).sort()).toEqual(
      ['agentType', 'days', 'errorResults', 'firstAt', 'hookDenials', 'hookErrors', 'kind', 'lastAt', 'mcp', 'permissionRefusals', 'sessionKey', 'skipsPermissionChecks', 'subagentStarts', 'toolCalls', 'tools'],
    )
    expect(sessions[0]!.sessionKey).toMatch(/^[0-9a-f]{12}$/)
  })

  it('a name from the setup goes through the same step', () => {
    const s = summarizeWeek([], { serversConfigured: [FAKE_TOKEN, 'docs'], hooksConfigured: [], toolsAllowedWithoutAsking: [], subagentFiles: [] })
    expect(JSON.stringify(s)).not.toContain(FAKE_TOKEN)
  })
})

describe('the module reads and computes only', () => {
  const dir = join(dirname(fileURLToPath(import.meta.url)), '../../../src/modules/session-history')
  const sources = readdirSync(dir).filter((f) => f.endsWith('.ts') && statSync(join(dir, f)).isFile())

  it('has no call that writes a file, starts a process or reaches the network', () => {
    expect(sources.length).toBeGreaterThan(4)
    const forbidden = /writeFile|appendFile|createWriteStream|mkdir|rmSync|unlink|rename\(|child_process|spawn|execSync|execFile|fetch\(|node:http|node:https|node:net|XMLHttpRequest|process\.env|homedir|os\.homedir/
    for (const file of sources) {
      const text = readFileSync(join(dir, file), 'utf8')
      expect(forbidden.test(text), `${file} holds a forbidden call`).toBe(false)
    }
  })

  it('does not guess a folder: no home folder name appears', () => {
    for (const file of sources) {
      const text = readFileSync(join(dir, file), 'utf8')
      expect(/\.claude|\.codex/.test(text.replace(/^\s*(\/\*\*|\*|\/\/).*$/gm, '')), `${file} names an agent folder in code`).toBe(false)
    }
  })

  it('the Codex reader is a typed stub that says it is not read yet', () => {
    const r = readCodexSessions()
    expect(r.status).toBe('not-read-yet')
    expect(r.reason).toMatch(/^Codex session history: not checked \(/)
    expect(r.reason).not.toMatch(/[–—]/)
  })
})
