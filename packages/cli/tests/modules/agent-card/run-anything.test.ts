import { describe, it, expect } from 'vitest'
import { classifyRule, parseRule } from '../../../src/modules/agent-card/run-anything.js'

const cls = (raw: string) => {
  const r = classifyRule(raw)
  return { class: r.class, dropped: r.droppedInAuto }
}

describe('parseRule', () => {
  it('splits tool and specifier', () => {
    expect(parseRule('Bash(python3 *)')).toEqual({ tool: 'Bash', spec: 'python3 *' })
    expect(parseRule('Bash')).toEqual({ tool: 'Bash', spec: null })
    expect(parseRule('Read(./.env)')).toEqual({ tool: 'Read', spec: './.env' })
  })
  it('reads the old colon-star form as a space-star form', () => {
    expect(parseRule('Bash(npm run:*)')).toEqual({ tool: 'Bash', spec: 'npm run *' })
  })
  it('refuses text that is not a rule', () => {
    expect(parseRule('not a rule(')).toBeNull()
    expect(parseRule('')).toBeNull()
  })
})

describe('run-anything classifier (the rule table of the known answers)', () => {
  it('Bash and Bash(*) run any program, dropped in auto', () => {
    expect(cls('Bash')).toEqual({ class: 'any-program', dropped: true })
    expect(cls('Bash(*)')).toEqual({ class: 'any-program', dropped: true })
  })
  it('a launcher followed by a wildcard runs any program, dropped in auto', () => {
    expect(cls('Bash(python3 *)')).toEqual({ class: 'any-program', dropped: true })
    expect(cls('Bash(node *)')).toEqual({ class: 'any-program', dropped: true })
    expect(cls('Bash(bash *)')).toEqual({ class: 'any-program', dropped: true })
    expect(cls('Bash(python3 -u *)')).toEqual({ class: 'any-program', dropped: true })
  })
  it('a wildcarded interpreter name runs any program, dropped in auto', () => {
    expect(cls('Bash(python*)')).toEqual({ class: 'any-program', dropped: true })
  })
  it('a wrapper followed by a wildcard runs any program, dropped in auto', () => {
    expect(cls('Bash(timeout *)')).toEqual({ class: 'any-program', dropped: true })
    expect(cls('Bash(timeout 30 *)')).toEqual({ class: 'any-program', dropped: true })
    expect(cls('Bash(env *)')).toEqual({ class: 'any-program', dropped: true })
  })
  it('a rule that starts with a wildcard runs any program, dropped in auto', () => {
    expect(cls('Bash(* --version)')).toEqual({ class: 'any-program', dropped: true })
  })
  it('an eval flag runs any program, and whether auto drops it is not known (no label)', () => {
    expect(cls('Bash(python3 -c *)')).toEqual({ class: 'any-program', dropped: null })
    expect(cls('Bash(node -e *)')).toEqual({ class: 'any-program', dropped: null })
  })
  it('package manager run commands run project scripts, dropped in auto', () => {
    expect(cls('Bash(npm run *)')).toEqual({ class: 'project-scripts', dropped: true })
    expect(cls('Bash(pnpm run *)')).toEqual({ class: 'project-scripts', dropped: true })
  })
  it('make runs project scripts, whether auto drops it is not known (no label)', () => {
    expect(cls('Bash(make *)')).toEqual({ class: 'project-scripts', dropped: null })
  })
  it('a launcher with one fixed script runs one script and stays in auto', () => {
    expect(cls('Bash(python3 tools/x.py)')).toEqual({ class: 'one-script', dropped: false })
  })
  it('narrow rules stay', () => {
    expect(cls('Bash(npm test)')).toEqual({ class: 'narrow', dropped: false })
    expect(cls('Bash(git status)')).toEqual({ class: 'narrow', dropped: false })
    expect(cls('Bash(npm test *)')).toEqual({ class: 'narrow', dropped: false })
    expect(cls('Bash(python3 -m pytest)')).toEqual({ class: 'narrow', dropped: false })
  })
  it('read-only commands with a wildcard stay narrow', () => {
    for (const r of ['Bash(git status *)', 'Bash(git diff *)', 'Bash(ls *)', 'Bash(npm test *)', 'Bash(pnpm test *)']) {
      expect(cls(r), r).toEqual({ class: 'narrow', dropped: false })
    }
  })
  it('a wildcard rule that is not on the narrow list is never called narrow, and gets no auto label', () => {
    for (const r of ['Bash(python3 tools/*.py)', 'Bash(foo *)', 'Bash(curl *)', 'Bash(cat *)', 'Bash(git *)']) {
      expect(cls(r), r).toEqual({ class: 'wildcard', dropped: null })
    }
  })
  it('known runners with a wildcard run any program, no auto label', () => {
    for (const r of [
      'Bash(docker run *)', 'Bash(uv run *)', 'Bash(go run *)', 'Bash(cargo run *)', 'Bash(npm *)', 'Bash(yarn *)', 'Bash(npm install *)',
      'Bash(find . -exec *)', 'Bash(find * -exec *)', 'Bash(awk *)', 'Bash(sed *)', 'Bash(ssh *)', 'Bash(git -c *)',
    ]) {
      expect(cls(r), r).toEqual({ class: 'any-program', dropped: null })
    }
  })
  it('a wrapper with variable settings before the wildcard still runs any program, dropped in auto', () => {
    expect(cls('Bash(env FOO=1 *)')).toEqual({ class: 'any-program', dropped: true })
  })
  it('network programs and file readers say what they reach', () => {
    for (const r of ['Bash(curl *)', 'Bash(wget *)', 'Bash(scp *)', 'Bash(nc *)', 'Bash(git *)']) expect(classifyRule(r).reaches, r).toBe('network')
    for (const r of ['Bash(cat *)', 'Bash(head *)', 'Bash(tail *)', 'Bash(less *)', 'Bash(grep *)', 'Bash(cp *)', 'Bash(base64 *)']) {
      expect(classifyRule(r).reaches, r).toBe('files')
    }
    expect(classifyRule('Bash(foo *)').reaches).toBeNull()
  })
  it('fixed words without a wildcard stay narrow', () => {
    expect(cls('Bash(curl https://example.com/health)')).toEqual({ class: 'narrow', dropped: false })
    expect(cls('Bash(cat README.md)')).toEqual({ class: 'narrow', dropped: false })
  })
  it('Agent and Monitor allow rules are dropped in auto but are not run-anything', () => {
    expect(cls('Agent')).toEqual({ class: 'other', dropped: true })
    expect(cls('Monitor')).toEqual({ class: 'other', dropped: true })
  })
  it('other tools are not shell rules', () => {
    expect(cls('Read(./docs/**)')).toEqual({ class: 'other', dropped: false })
    expect(cls('WebFetch(domain:example.com)')).toEqual({ class: 'other', dropped: false })
  })
  it('explains the class in plain words', () => {
    expect(classifyRule('Bash(python3 *)').why).toMatch(/any program/i)
    expect(classifyRule('Bash(python3 tools/x.py)').why).toMatch(/one script/i)
  })
})
