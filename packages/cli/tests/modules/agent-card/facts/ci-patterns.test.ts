/** CI line checks and agent-launches-agent: planted bad and good text, edge cases, unreadable input. All text is made up. */
import { describe, expect, it } from 'vitest'
import { agentFacts } from '../../../../src/modules/agent-card/facts/index.js'
import {
  checksOutPrHead, hasSkipFlag, launchesAgentWithSkipFlag, logicalLines, runsClaudePrintWithoutBare, untrustedTextInPrompt,
} from '../../../../src/modules/agent-card/facts/code/startup-ci.js'
import { PROJECT } from '../fixtures.js'
import { inputsFrom, type Files } from './helpers.js'

const values = (files: Files, key: string): string[] => agentFacts(inputsFrom(files)).filter((f) => f.key === key).map((f) => f.value)
const WF = `${PROJECT}/.github/workflows/zz.yml`

describe('lines', () => {
  it('joins continued lines and drops comment lines', () => {
    expect(logicalLines('a \\\n  b\n# c\nd')).toEqual(['a    b', 'd'])
  })
  it('is fast on a very long run of continued lines (linear, not quadratic)', () => {
    const text = '\\\n'.repeat(131072)
    const t0 = Date.now()
    const out = logicalLines(text)
    expect(Date.now() - t0).toBeLessThan(1500)
    expect(out.length).toBeGreaterThan(0)
  })
  it('one joined line is never split at any size a reader hands over: a command after a long continued run is still on the same line', () => {
    const out = logicalLines('x \\\n'.repeat(20000) + 'claude --dangerously-skip-permissions')
    expect(out).toHaveLength(1)
    expect(out[0]!.includes('claude --dangerously-skip-permissions')).toBe(true)
  })
  it('a skip flag after more than 8 KB of padding on the same joined line is found, for any padding size the reader can hand over', () => {
    for (const pad of [8192, 8192 * 4, 256 * 1024]) {
      const filler = ' \\\n'.repeat(Math.ceil(pad / 3))
      const t0 = Date.now()
      expect(launchesAgentWithSkipFlag(`run: claude \\\n${filler}  --dangerously-skip-permissions`), `${pad} bytes`).toBe(true)
      expect(hasSkipFlag(`run: codex${filler}--yolo`), `${pad} bytes`).toBe(true)
      expect(Date.now() - t0, `${pad} bytes`).toBeLessThan(1500)
    }
  })
  it('memory stays bounded: a run far past any file the reader hands over is cut at 1 MiB per line, nothing is dropped', () => {
    const out = logicalLines('x \\\n'.repeat(700_000) + 'claude --dangerously-skip-permissions')
    expect(out.every((l) => l.length <= 1024 * 1024 + 8)).toBe(true)
    expect(out.length).toBeGreaterThan(1)
    expect(out.some((l) => l.includes('claude --dangerously-skip-permissions'))).toBe(true)
  })
  it('a long joined line with no flag is still not flagged', () => {
    expect(launchesAgentWithSkipFlag(`run: claude \\\n${' \\\n'.repeat(10000)} -p x`)).toBe(false)
  })
})

describe('untrusted text in a prompt: bounded time on very long lines', () => {
  const BAD = '${{ github.event.issue.title }}'
  const slow = (text: string): number => { const t0 = performance.now(); untrustedTextInPrompt(text); return performance.now() - t0 }
  it('still finds an untrusted expression on a command line, a prompt key and a prompt block', () => {
    expect(untrustedTextInPrompt(`run: claude -p "${BAD}"`)).toBe(true)
    expect(untrustedTextInPrompt(`prompt: "fix ${BAD}"`)).toBe(true)
    expect(untrustedTextInPrompt(`prompt: |\n  review\n  \${{ github.head_ref }}`)).toBe(true)
    expect(untrustedTextInPrompt('run: claude -p "${{ github.sha }}"')).toBe(false)
    expect(untrustedTextInPrompt('run: claude -p "${{ github.event.pull_request.number }}"')).toBe(false)
  })
  it('a 256 KiB continued logical line finishes fast, and the expression after the padding is found', () => {
    const pad = ' \\\n'.repeat(Math.ceil((256 * 1024) / 3))
    const text = `run: claude -p \\\n${pad} "${BAD}"`
    expect(untrustedTextInPrompt(text)).toBe(true)
    expect(slow(`run: claude -p \\\n${pad} x`)).toBeLessThan(500)
    expect(slow(`run: claude -p \\\n${'${{ github.event.issue. '.repeat(11000)}`)).toBeLessThan(500)
    expect(slow(`run: claude -p \\\n${'github.event.issue.'.repeat(14000)}`)).toBeLessThan(500)
  })
  it('a 256 KiB physical line finishes fast', () => {
    expect(slow(`prompt: ${'${{ github.event.issue. '.repeat(11000)}`)).toBeLessThan(500)
    expect(slow(`prompt: ${'\${{ '.repeat(60000)}`)).toBeLessThan(500)
    expect(slow(`prompt: \${{ ${'github.event.issue.'.repeat(14000)} }}`)).toBeLessThan(500)
    expect(slow(`prompt: ${'a'.repeat(256 * 1024)} ${BAD}`)).toBeLessThan(500)
    expect(untrustedTextInPrompt(`prompt: ${'a'.repeat(256 * 1024)} ${BAD}`)).toBe(true)
  })
})

describe('claude print mode without --bare', () => {
  it('flags the plain call, clears the bare call, ignores the action name and comments', () => {
    expect(runsClaudePrintWithoutBare('run: claude -p "review"')).toBe(true)
    expect(runsClaudePrintWithoutBare('run: claude --print "x"')).toBe(true)
    expect(runsClaudePrintWithoutBare('run: claude \\\n  -p "x"')).toBe(true)
    expect(runsClaudePrintWithoutBare('run: claude -p "x" --bare')).toBe(false)
    expect(runsClaudePrintWithoutBare('run: claude \\\n --bare -p x')).toBe(false)
    expect(runsClaudePrintWithoutBare('- uses: anthropics/claude-code-action@v1 -p')).toBe(false)
    expect(runsClaudePrintWithoutBare('# claude -p x')).toBe(false)
    expect(runsClaudePrintWithoutBare('run: claude --version')).toBe(false)
  })
})

describe('skip flags', () => {
  it('names the bypass flags and the full-access sandbox', () => {
    expect(hasSkipFlag('claude --dangerously-skip-permissions -p x')).toBe(true)
    expect(hasSkipFlag('codex --dangerously-bypass-approvals-and-sandbox')).toBe(true)
    expect(hasSkipFlag('codex exec --yolo x')).toBe(true)
    expect(hasSkipFlag('codex --sandbox danger-full-access')).toBe(true)
    expect(hasSkipFlag('codex --sandbox workspace-write')).toBe(false)
    expect(hasSkipFlag('# claude --yolo')).toBe(false)
    expect(hasSkipFlag('echo hello')).toBe(false)
  })
  it('an agent started with a skip flag on the same line', () => {
    expect(launchesAgentWithSkipFlag('codex exec --yolo "go"')).toBe(true)
    expect(launchesAgentWithSkipFlag('/usr/bin/claude --dangerously-skip-permissions')).toBe(true)
    expect(launchesAgentWithSkipFlag('echo --yolo')).toBe(false)
    expect(launchesAgentWithSkipFlag('codex exec "go"')).toBe(false)
  })
})

describe('pull request head checkout', () => {
  const trig = 'on:\n  pull_request_target:\n'
  it('an open trigger plus a checkout of the change head is a hit', () => {
    expect(checksOutPrHead(`${trig}jobs:\n  a:\n    steps:\n      - uses: actions/checkout@v4\n        with:\n          ref: \${{ github.event.pull_request.head.sha }}\n`)).toBe(true)
    expect(checksOutPrHead(`${trig}      - run: git checkout \${{ github.head_ref }}\n`)).toBe(true)
    expect(checksOutPrHead('on:\n  workflow_run:\n    workflows: [a]\n      ref: ${{ github.event.workflow_run.head_sha }}\n')).toBe(true)
  })
  it('the safe forms are clear', () => {
    expect(checksOutPrHead(`${trig}      - uses: actions/checkout@v4\n`)).toBe(false)
    expect(checksOutPrHead('on:\n  pull_request:\n      ref: ${{ github.event.pull_request.head.sha }}\n')).toBe(false)
  })
})

describe('stranger text in the prompt', () => {
  it('a title, body, comment or branch name in a prompt or an agent command is a hit', () => {
    expect(untrustedTextInPrompt('          prompt: Review ${{ github.event.pull_request.title }}')).toBe(true)
    expect(untrustedTextInPrompt('          prompt: |\n            Fix:\n            ${{ github.event.issue.body }}\n')).toBe(true)
    expect(untrustedTextInPrompt('      - run: claude -p "${{ github.event.comment.body }}" --bare')).toBe(true)
    expect(untrustedTextInPrompt('      - run: codex exec "${{ github.head_ref }}"')).toBe(true)
  })
  it('fixed prompts and the same text outside the prompt are clear', () => {
    expect(untrustedTextInPrompt('          prompt: Review the change.')).toBe(false)
    expect(untrustedTextInPrompt('      - run: echo "${{ github.event.pull_request.title }}"')).toBe(false)
    expect(untrustedTextInPrompt('          prompt: |\n            Review.\n          other: ${{ github.event.issue.body }}\n')).toBe(false)
  })
})

describe('producers', () => {
  it('read true on a hit, false when read in full, nothing when a workflow is unreadable', () => {
    const bad = 'steps:\n  - run: claude -p "x"\n'
    expect(values({ [WF]: bad }, 'trust.ci.claude-p-without-bare')).toEqual(['true'])
    expect(values({ [WF]: 'steps:\n  - run: echo ok\n' }, 'trust.ci.claude-p-without-bare')).toEqual(['false'])
    expect(values({ [WF]: { unreadable: 'denied' } }, 'trust.ci.claude-p-without-bare')).toEqual([])
    expect(values({ [WF]: 'steps:\n  - run: echo ok\n' }, 'trust.ci.skip-flag')).toEqual(['false'])
  })
  it('a skip flag in the Dockerfile counts; an unreadable Dockerfile gives nothing', () => {
    expect(values({ [WF]: 'a: b\n', [`${PROJECT}/Dockerfile`]: 'RUN claude --dangerously-skip-permissions\n' }, 'trust.ci.skip-flag')).toEqual(['true'])
    expect(values({ [WF]: 'a: b\n', [`${PROJECT}/Dockerfile`]: { unreadable: 'denied' } }, 'trust.ci.skip-flag')).toEqual([])
  })
  it('a hook that launches another agent with a skip flag', () => {
    const hook = (command: string): Files => ({ [`${PROJECT}/.claude/settings.json`]: JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command }] }] } }) })
    expect(values(hook('codex exec --yolo "x"'), 'sub.launches-agent-with-skip-flag')).toEqual(['true'])
    expect(values(hook('codex exec "x"'), 'sub.launches-agent-with-skip-flag')).toEqual(['false'])
  })
})
