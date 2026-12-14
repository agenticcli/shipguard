/**
 * `shipguard agents`: "runs programs without asking" for Codex.
 * On a supported hardened setup (approval on-request, read-only or workspace-write sandbox) a program runs inside the sandbox,
 * and what leaves it still asks. That must never read "not followed". Only a setup that runs programs with no question and no
 * sandbox does. A setting the tool cannot judge reads "not checked", never a finding.
 * Official reference (read 2026-12-14): https://developers.openai.com/codex/agent-approvals-security ("Common sandbox and approval
 * combinations"; with on-request, commands the sandbox allows run without approval, and actions outside the sandbox can require approval).
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { makeSandbox, removeSandboxes, saveConsent, type Sandbox } from './helpers/agents-harness.js'
import { runInProcess } from './helpers/agents-inproc.js'

afterAll(() => removeSandboxes())

interface Row { id: string; status: string; reason?: string }

async function runRow(codexToml: string, rules?: string): Promise<Row> {
  const sb: Sandbox = makeSandbox('bare')
  mkdirSync(join(sb.home, '.codex', 'rules'), { recursive: true })
  if (rules !== undefined) writeFileSync(join(sb.home, '.codex', 'rules', 'default.rules'), rules)
  writeFileSync(join(sb.home, '.codex', 'config.toml'), `${codexToml}\n[projects."${sb.project}"]\ntrust_level = "trusted"\n`)
  await saveConsent(sb)
  const out = await runInProcess(sb, { json: true })
  const report = (out.json as { report: { dimensions: Array<{ rows?: Row[]; checks?: Row[] }> } }).report
  const rows = report.dimensions.flatMap((d) => d.rows ?? d.checks ?? [])
  return rows.find((r) => r.id === 'permissions.cell.runPrograms')!
}

describe('Codex: the run-programs row', () => {
  it('good: on-request with a read-only sandbox is followed', async () => {
    expect((await runRow('approval_policy = "on-request"\nsandbox_mode = "read-only"')).status).toBe('followed')
  })
  it('good: on-request with a workspace-write sandbox is followed', async () => {
    expect((await runRow('approval_policy = "on-request"\nsandbox_mode = "workspace-write"')).status).toBe('followed')
  })
  it('bad: full access with no sandbox runs programs with no question and is not followed', async () => {
    expect((await runRow('approval_policy = "on-request"\nsandbox_mode = "danger-full-access"')).status).toBe('not-followed')
  })
  it('bad: never asks with no sandbox is not followed', async () => {
    expect((await runRow('approval_policy = "never"\nsandbox_mode = "danger-full-access"')).status).toBe('not-followed')
  })
  it('bad: a saved always-allow command rule runs outside the sandbox with no question, even on a hardened mode: not followed', async () => {
    const row = await runRow('approval_policy = "on-request"\nsandbox_mode = "read-only"', 'prefix_rule(pattern = ["git", "push"], decision = "allow")\n')
    expect(row.status).toBe('not-followed')
  })
  it('cannot judge: an approval word this tool does not know is not checked, never a finding', async () => {
    const row = await runRow('approval_policy = "made-up-word"\nsandbox_mode = "read-only"')
    expect(row.status).toBe('not-checked')
    expect(row.reason ?? '').not.toBe('')
  })
})
