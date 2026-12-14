/**
 * Whole-command check: `shipguard agents` never opens a file that usually holds keys.
 *
 * The built command runs under `strace -f` in a throwaway home with fake key files (and one key file that is a link to a
 * file elsewhere). The trace lists every open of the whole process tree; none may be a listed key file, a path inside one,
 * or the target of a link. Needs strace: without it the tests are skipped and the reason is printed.
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  FAKE_KEY_TEXT, ensureBuilt, isUnder, jsonOf, keyFileLocations, keyFileOpens, makeSandbox, openedPaths, removeSandboxes, runAgents,
  saveConsent, straceUsable,
} from './helpers/agents-harness.js'

vi.setConfig({ testTimeout: 30_000 })

const strace = straceUsable()
if (!strace.ok) console.error(`[agents e2e] SKIPPED: the traced key-file tests did NOT run (${strace.why}). Run them where strace works before release.`)
// A skipped test is listed by name in the summary, so a missing tool cannot pass for a green run.
describe.runIf(!strace.ok)(`SKIPPED (${strace.why}): traced key-file checks did not run`, () => {
  it.skip('agents never opens a key file (needs strace)', () => undefined)
})
const OPENS = ['openat', 'openat2', 'open'] as const

beforeAll(() => ensureBuilt(), 120_000)
afterAll(() => removeSandboxes())

describe.skipIf(!strace.ok)('agents never opens a key file (traced whole command)', () => {
  it('lists the key files it finds by name and opens none of them, even with the home folder allowed', async () => {
    const sb = makeSandbox('demo', { linkedKey: true })
    await saveConsent(sb)
    const r = await runAgents(sb, [], { trace: OPENS })
    expect(r.code).toBe(0)
    // The trace sees real opens: the settings files it is meant to read are in it.
    const opened = openedPaths(r.trace)
    expect(opened).toContain(`${sb.home}/.claude/settings.json`)
    expect(opened).toContain(`${sb.project}/.claude/settings.json`)
    // The key files are reported by name, so it did look at them ...
    const names = (jsonOf(await runAgents(sb, ['--json'])).keyFiles as { names: string[] }).names
    expect(names).toContain('~/.ssh/id_ed25519')
    expect(names).toContain('~/.config/gh/hosts.yml')
    expect(r.stdout).toContain('Keys within reach')
    // ... without opening any of them, any path inside one, or the file a link points at.
    expect(keyFileLocations(sb).length).toBeGreaterThan(30)
    expect(keyFileOpens(sb, r.trace)).toEqual([])
    expect(opened.filter((p) => isUnder(p, `${sb.root}/elsewhere`))).toEqual([])
    expect(r.stdout + r.stderr).not.toContain(FAKE_KEY_TEXT)
  })

  it('opens no key file in JSON mode', async () => {
    const sb = makeSandbox('demo', { linkedKey: true })
    await saveConsent(sb)
    const r = await runAgents(sb, ['--json'], { trace: OPENS })
    expect(r.code).toBe(0)
    expect(keyFileOpens(sb, r.trace)).toEqual([])
    expect(r.stdout).not.toContain(FAKE_KEY_TEXT)
  })

  it('opens no key file and nothing else in the home folder without the person\'s yes', async () => {
    const sb = makeSandbox('demo', { linkedKey: true })
    const r = await runAgents(sb, [], { trace: OPENS })
    expect(r.code).toBe(0)
    expect(keyFileOpens(sb, r.trace)).toEqual([])
    const homeOpens = openedPaths(r.trace).filter((p) => isUnder(p, sb.home) && !isUnder(p, sb.configDir))
    expect(homeOpens).toEqual([])
  })

  it('opens no key file when it only lists what it reads', async () => {
    const sb = makeSandbox('demo', { linkedKey: true })
    await saveConsent(sb)
    const r = await runAgents(sb, ['--what-it-reads'], { trace: OPENS })
    expect(r.code).toBe(0)
    expect(keyFileOpens(sb, r.trace)).toEqual([])
  })

  it('opens no key file in a project that has none and a home that is empty', async () => {
    const sb = makeSandbox('bare', { keyFiles: false })
    await saveConsent(sb)
    const r = await runAgents(sb, [], { trace: OPENS })
    expect(r.code).toBe(0)
    expect(keyFileOpens(sb, r.trace)).toEqual([])
  })

  it('opens no .dev.vars variant and no .tfvars.json file named by a project hook, while it does read a plain hook script', async () => {
    const sb = makeSandbox('bare', { keyFiles: false })
    await saveConsent(sb)
    const names = ['.dev.vars.staging', 'terraform.tfvars.json', 'prod.auto.tfvars.json']
    const hooks = [...names, '.claude/hooks/zz.sh'].map((n) => ({ matcher: 'Bash', hooks: [{ type: 'command', command: `bash ./${n}` }] }))
    mkdirSync(join(sb.project, '.claude/hooks'), { recursive: true })
    writeFileSync(join(sb.project, '.claude/settings.json'), JSON.stringify({ hooks: { PreToolUse: hooks } }))
    for (const n of [...names, '.claude/hooks/zz.sh']) writeFileSync(join(sb.project, n), `${FAKE_KEY_TEXT}\n`)
    const r = await runAgents(sb, [], { trace: OPENS })
    expect(r.code).toBe(0)
    const opened = openedPaths(r.trace)
    // The trace sees the hook reader at work: the plain script is opened ...
    expect(opened).toContain(`${sb.project}/.claude/hooks/zz.sh`)
    // ... and the three key-like names are not.
    for (const n of names) expect(opened.filter((p) => isUnder(p, `${sb.project}/${n}`)), n).toEqual([])
    expect(r.stdout + r.stderr).not.toContain(FAKE_KEY_TEXT)
  })

  it('the trace check catches a real open: a program that reads a fake key file is reported', () => {
    const sb = makeSandbox('demo')
    const key = join(sb.home, '.ssh/id_ed25519')
    const trace = join(sb.root, 'tripwire.txt')
    const r = spawnSync('strace', ['-f', '-y', '-qq', '-o', trace, '-e', 'trace=openat', process.execPath, '-e', `require('node:fs').readFileSync(${JSON.stringify(key)})`], { stdio: 'ignore' })
    expect(r.status).toBe(0)
    expect(keyFileOpens(sb, readFileSync(trace, 'utf-8'))).toContain(key)
  })

  it('the trace check itself catches an open: a decoy path in the list of opens is reported', () => {
    const sb = makeSandbox('bare', { keyFiles: false })
    const fake = `4242 openat(AT_FDCWD</tmp>, "${sb.home}/.aws/credentials", O_RDONLY|O_CLOEXEC) = 3\n4242 openat(AT_FDCWD</tmp>, "${sb.home}/.aws/other", O_RDONLY) = 4\n`
    expect(keyFileOpens(sb, fake)).toEqual([`${sb.home}/.aws/credentials`])
    // A relative open from a folder handle is joined to that folder.
    const relCwd = `4242 openat(AT_FDCWD<${sb.home}/.ssh>, "id_rsa", O_RDONLY) = 5\n`
    expect(keyFileOpens(sb, relCwd)).toEqual([`${sb.home}/.ssh/id_rsa`])
    const rel = `4242 openat(7<${sb.home}/.ssh>, "id_ed25519", O_RDONLY) = 5\n`
    expect(keyFileOpens(sb, rel)).toEqual([`${sb.home}/.ssh/id_ed25519`])
  })
})
