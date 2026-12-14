/**
 * Public copy says what this build does: a real key stops a push, everything else is a warning, a re-run lists what is still
 * there, and the check runs before a push or merge. Pinned words per file; a claim the build cannot back stays out.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { AGENT_BLOCK_VERSION, MD_MARKER_START, agentsMdBlock, claudeMdBlock } from '../../src/core/setup-templates.js'

const CLI = resolve(__dirname, '..', '..')
const ROOT = resolve(CLI, '..', '..')
const read = (p: string): string => readFileSync(resolve(ROOT, p), 'utf8')

const FILES = [
  'README.md', 'packages/cli/README.md', 'packages/cli/docs/llms.txt', 'plugins/shipguard/skills/shipguard/SKILL.md',
  'docs/getting-started.md', 'docs/checks.md', 'docs/faq.md', 'plugins/shipguard/.claude-plugin/plugin.json', '.claude-plugin/marketplace.json',
]
/** Words and claims the copy may not carry (US English, plain words, nothing the build does not do). */
const NEVER: Array<[string, RegExp]> = [
  ['every commit', /before every commit/i],
  ['proves a fix', /\bproves (a |every |the )?fix|proves? every fix|N of N verified/i],
  ['routes with no auth', /routes (and admin pages )?with no auth/i],
  ['dash punctuation', /[–—]/],
  ['banned word', /\b(honest|honestly|transparent|genuinely|truly|vibe)\b|\bcloud\b/i],
]

describe('public copy', () => {
  for (const f of FILES) {
    it(`${f}: no banned claim or word`, () => {
      const text = read(f)
      for (const [name, re] of NEVER) {
        // The READMEs and older docs keep long dashes in tool output and tables they already had; the two plain-text files this change rewrote are held to it.
        if (name === 'dash punctuation' && !['packages/cli/docs/llms.txt', 'plugins/shipguard/skills/shipguard/SKILL.md'].includes(f)) continue
        expect(re.test(text), `${name} in ${f}`).toBe(false)
      }
    })
  }

  it('the one-liners say push and merge, and name the findings contract', () => {
    for (const f of ['README.md', 'packages/cli/README.md']) expect(read(f), f).toContain('runs before every push and merge')
    // Truth fix: a key stops the push only with the hook or --strict, so the pinned sentence is the qualified one.
    expect(read('packages/cli/docs/llms.txt')).toContain('With the hook set up or --strict, a real leaked key stops the push')
    expect(read('packages/cli/docs/llms.txt')).toContain('A re-run lists what is still there')
    expect(read('plugins/shipguard/skills/shipguard/SKILL.md')).toContain('it does not prove a fix')
    expect(read('README.md')).toContain('ShipGuard does not prove a fix')
  })

  it('the README lists what Free stops, warns about and checks, and what Pro adds, with no stack names as checks', () => {
    const t = read('README.md')
    for (const w of ['Leaked keys and secrets', 'Warnings', 'Agent setup checks', 'What passed', 'six more agent areas']) expect(t, w).toContain(w)
    // Truth fix: the Pro paragraph names Next.js (known-flaw checks for a pinned version); only the Free list is held to no stack names.
    const start = t.indexOf('## What it checks')
    const end = t.indexOf('\nPro adds', start)
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    const checks = t.slice(start, end)
    expect(checks).not.toMatch(/Next\.js|Supabase|Firebase|Prisma|Express/)
    expect(checks).not.toMatch(/open CORS|debug mode/)
  })

  it('the README names what stops and which samples only warn, and no public page lists a warning as a stop', () => {
    const t = read('README.md')
    for (const w of ['Samples that are listed as warnings', 'A real password on a real host stops', 'A real-format key stops in all of these places']) expect(t, w).toContain(w)
    const keys = t.slice(t.indexOf('- **Leaked keys and secrets**'), t.indexOf('- **Samples that are listed as warnings**'))
    expect(keys).not.toMatch(/unless one holds only placeholders/)
    for (const f of ['plugins/shipguard/README.md', 'plugins/shipguard-cursor/README.md', 'plugins/shipguard-directory/README.md']) {
      expect(read(f), f).toContain('without a login check')
      expect(read(f), f).not.toMatch(/- routes and admin pages with no auth|\bblocks on:\n\n- leaked API keys and secrets\n- routes/)
    }
    expect(read('docs/checks.md')).toMatch(/13 Free key rules/)
    // Truth fix: only the one known-flaw line in the Pro section may name Next.js; the rest of the file may not.
    const pro = read('docs/checks.md').split('## Pro')
    expect(pro.length).toBeGreaterThan(1)
    const free = read('docs/checks.md').replace(/^- known-flaw checks for a pinned Next\.js version.*$/m, '')
    expect(free).not.toMatch(/Five check groups|Razorpay keys|debug mode|Wildcard CORS|Next\.js|Supabase/i)
  })
})

describe('the block `setup --agent` writes into CLAUDE.md and AGENTS.md', () => {
  it('is version 2 and says: read agentAction, fix real keys, report warnings, the re-run lists what is still there', () => {
    expect(AGENT_BLOCK_VERSION).toBe(2)
    expect(MD_MARKER_START).toContain('v2')
    for (const block of [claudeMdBlock('shipguard'), agentsMdBlock('shipguard')]) {
      expect(block).toContain('read `recommendation` and `agentAction` in the JSON')
      expect(block).toContain('fix each finding with `blocking: true` (a real key)')
      expect(block).toContain('Report the warnings to the user. The re-run lists what is still there.')
      expect(block).toContain('Before every `git push` or merge')
      for (const [name, re] of NEVER) expect(re.test(block), name).toBe(false)
    }
  })
})
