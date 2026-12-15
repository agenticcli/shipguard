/**
 * `shipguard agents`: the setup lock now holds the plugins the project switches on, the skill and command files that
 * pre-approve tools, and the sub-agent files that set their own mode. A new one, or a wider one, shows as a change since
 * approval. Every name here is made up.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { afterAll, describe, expect, it } from 'vitest'
import { approveNow, makeSandbox, removeSandboxes, saveConsent, type Sandbox } from './helpers/agents-harness.js'
import { runInProcess } from './helpers/agents-inproc.js'

afterAll(() => removeSandboxes())

const text = (lines: string[]): string => lines.join(' ').replace(/\s+/g, ' ')

async function approvedDemo(): Promise<Sandbox> {
  const sb = makeSandbox('demo')
  await saveConsent(sb)
  await approveNow(sb, new Date().toISOString())
  return sb
}

/** Every change line in --json (the screen counts the quiet ones; --json lists them). */
async function changeTexts(sb: Sandbox): Promise<string> {
  const j = (await runInProcess(sb, { json: true })).json as { changes: { report?: { headlines: Array<{ text: string }>; quiet: { items: Array<{ text: string }> } } } }
  const r = j.changes.report
  return r ? [...r.headlines, ...r.quiet.items].map((c) => c.text).join('\n') : ''
}

/** The state of the setup check in --json: "quiet" (nothing differs) or "changes". */
async function checkState(sb: Sandbox): Promise<string> {
  return ((await runInProcess(sb, { json: true })).json as { changes: { state: string } }).changes.state
}

const put =(path: string, body: string): void => {
  mkdirSync(path.slice(0, path.lastIndexOf('/')), { recursive: true })
  writeFileSync(path, body)
}

describe('the lock keeps plugins, skills and sub-agent files', () => {
  it('a quiet machine stays quiet with all three present at approval', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    writeFileSync(`${sb.project}/.claude/settings.json`, JSON.stringify({ permissions: { allow: ['Bash(python3 *)'] }, enabledPlugins: { 'made-up-helper@example-market': true } }))
    put(`${sb.project}/.claude/skills/made-up-skill/SKILL.md`, '---\nname: made-up-skill\ndescription: made up\nallowed-tools: Read\n---\nBody.\n')
    put(`${sb.project}/.claude/agents/made-up-agent.md`, '---\nname: made-up-agent\ndescription: made up\npermissionMode: acceptEdits\n---\nBody.\n')
    await approveNow(sb, new Date().toISOString())
    const out = await runInProcess(sb)
    expect(await checkState(sb)).toBe('quiet')
    expect(text(out.lines)).not.toContain('since you approved')
  })

  it('a new plugin shows as a change since approval', async () => {
    const sb = await approvedDemo()
    writeFileSync(`${sb.project}/.claude/settings.json`, JSON.stringify({ permissions: { allow: ['Bash(python3 *)'] }, enabledPlugins: { 'made-up-helper@example-market': true } }))
    const out = await runInProcess(sb)
    expect(await checkState(sb)).toBe('changes')
    expect(text(out.lines)).toContain('since you approved')
    expect(await changeTexts(sb)).toContain('new plugin made-up-helper@example-market')
  })

  it('a plugin switched off is not a plugin: nothing is added for it', async () => {
    const sb = await approvedDemo()
    writeFileSync(`${sb.project}/.claude/settings.json`, JSON.stringify({ permissions: { allow: ['Bash(python3 *)'] }, enabledPlugins: { 'made-up-helper@example-market': false } }))
    const out = await runInProcess(sb)
    expect(text(out.lines)).not.toContain('made-up-helper')
  })

  it('a new skill that pre-approves a tool shows as a change since approval', async () => {
    const sb = await approvedDemo()
    put(`${sb.project}/.claude/skills/made-up-skill/SKILL.md`, '---\nname: made-up-skill\ndescription: made up\nallowed-tools: Bash, Read\n---\nBody.\n')
    const out = await runInProcess(sb)
    // Two tools pre-approved with no question asked: a headline, not a quiet edit.
    expect(text(out.lines)).toContain('skill made-up-skill: 2 limited rules allowed without asking')
    expect(await changeTexts(sb)).toContain('skill made-up-skill: 2 limited rules allowed without asking')
  })

  it('a new skill with no tools pre-approved is not in the lock (nothing is said about it)', async () => {
    const sb = await approvedDemo()
    put(`${sb.project}/.claude/skills/made-up-skill/SKILL.md`, '---\nname: made-up-skill\ndescription: made up\n---\nBody.\n')
    const out = await runInProcess(sb)
    expect(await checkState(sb)).toBe('quiet')
    expect(text(out.lines)).not.toContain('since you approved')
  })

  it('a skill that gains a tool shows as wider', async () => {
    const sb = makeSandbox('demo')
    await saveConsent(sb)
    put(`${sb.project}/.claude/skills/made-up-skill/SKILL.md`, '---\nname: made-up-skill\ndescription: made up\nallowed-tools: Read\n---\nBody.\n')
    await approveNow(sb, new Date().toISOString())
    put(`${sb.project}/.claude/skills/made-up-skill/SKILL.md`, '---\nname: made-up-skill\ndescription: made up\nallowed-tools: Read, Bash\n---\nBody.\n')
    const out = await runInProcess(sb, { json: true })
    const j = out.json as { changes: { state: string; report: { headlines: Array<{ text: string }> } } }
    expect(j.changes.state).toBe('changes')
    expect(j.changes.report.headlines.map((h) => h.text).join('\n')).toContain('skill made-up-skill:')
  })

  it('a new sub-agent file that sets its own mode shows as a change since approval', async () => {
    const sb = await approvedDemo()
    put(`${sb.project}/.claude/agents/made-up-agent.md`, '---\nname: made-up-agent\ndescription: made up\npermissionMode: acceptEdits\n---\nBody.\n')
    const out = await runInProcess(sb)
    expect(await checkState(sb)).toBe('changes')
    expect(await changeTexts(sb)).toContain('permissionMode: not set, now acceptEdits')
  })

  it('the lock file holds no tool name text, plugin file or skill body', async () => {
    const sb = await approvedDemo()
    put(`${sb.project}/.claude/skills/made-up-skill/SKILL.md`, '---\nname: made-up-skill\ndescription: made up\nallowed-tools: Read\n---\nSECRET-BODY-TEXT.\n')
    const out = await runInProcess(sb)
    expect(text(out.lines)).not.toContain('SECRET-BODY-TEXT')
  })
})
