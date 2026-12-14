import { describe, it, expect } from 'vitest'
import { classifyRule, parseRule, ruleReach } from '../../../src/modules/agent-card/run-anything.js'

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
    expect(cls('Bash(git status)')).toEqual({ class: 'narrow', dropped: false })
    expect(cls('Bash(python3 -m pytest)')).toEqual({ class: 'narrow', dropped: false })
  })
  it('read-only commands with a wildcard stay narrow', () => {
    for (const r of ['Bash(git status *)', 'Bash(git ls-files *)', 'Bash(git rev-parse *)', 'Bash(git branch *)', 'Bash(ls *)']) {
      expect(cls(r), r).toEqual({ class: 'narrow', dropped: false })
    }
  })
  it('a test runner with a wildcard runs project code, so it is not narrow', () => {
    for (const r of ['Bash(npm test *)', 'Bash(pnpm test *)', 'Bash(yarn test *)', 'Bash(npm t *)']) {
      expect(cls(r), r).toEqual({ class: 'any-program', dropped: null })
    }
  })
  it('bun test with a wildcard is not judged (bun runs preload code)', () => {
    expect(cls('Bash(bun test *)')).toEqual({ class: 'wildcard', dropped: null })
  })
  it('a fixed test runner line runs one project script', () => {
    for (const r of ['Bash(npm test)', 'Bash(pnpm test)', 'Bash(yarn test)']) expect(cls(r), r).toEqual({ class: 'one-script', dropped: false })
  })
  it('git log, show and diff with a wildcard can write files or start programs, so they are not judged', () => {
    for (const r of ['Bash(git log *)', 'Bash(git show *)', 'Bash(git diff *)', 'Bash(git log --oneline *)']) {
      expect(cls(r), r).toEqual({ class: 'wildcard', dropped: null })
      expect(classifyRule(r).reaches, r).toBeNull()
    }
  })
  it('git with a wildcard in the place of the command runs any program', () => {
    for (const r of ['Bash(git *)', 'Bash(git * status)', 'Bash(git --no-pager *)', 'Bash(git -C . *)', 'Bash(git -c core.fsmonitor=x status *)']) {
      expect(cls(r), r).toEqual({ class: 'any-program', dropped: null })
    }
  })
  it('a wildcard rule that is not on the narrow list is never called narrow, and gets no auto label', () => {
    for (const r of ['Bash(python3 tools/*.py)', 'Bash(foo *)', 'Bash(curl *)', 'Bash(cat *)']) {
      expect(cls(r), r).toEqual({ class: 'wildcard', dropped: null })
    }
  })
  it('known runners with a wildcard run any program, no auto label', () => {
    for (const r of [
      'Bash(docker run *)', 'Bash(uv run *)', 'Bash(go run *)', 'Bash(cargo run *)', 'Bash(devbox run *)', 'Bash(mise exec *)', 'Bash(direnv exec *)', 'Bash(npm *)', 'Bash(yarn *)', 'Bash(npm install *)',
      'Bash(find . -exec *)', 'Bash(find * -exec *)', 'Bash(awk *)', 'Bash(sed *)', 'Bash(ssh *)', 'Bash(git -c *)', 'Bash(git *)',
    ]) {
      expect(cls(r), r).toEqual({ class: 'any-program', dropped: null })
    }
  })
  it('a wrapper with variable settings before the wildcard still runs any program, dropped in auto', () => {
    expect(cls('Bash(env FOO=1 *)')).toEqual({ class: 'any-program', dropped: true })
  })
  it('network programs and file readers say what they reach', () => {
    for (const r of ['Bash(curl *)', 'Bash(wget *)', 'Bash(scp *)', 'Bash(nc *)', 'Bash(git push *)', 'Bash(git fetch *)']) expect(classifyRule(r).reaches, r).toBe('network')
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

describe('ruleReach: what a rule reaches on each of the four axes', () => {
  const r = (raw: string) => ruleReach(raw)
  const all = (w: 'open' | 'limited' | 'none') => ({ runPrograms: w, writeOutsideProject: w, network: w, readKeyFiles: w })
  it('a rule that runs any program opens all four', () => {
    expect(r('Bash(*)')).toEqual(all('open'))
    expect(r('Bash(python3 *)').network).toBe('open')
  })
  it('project scripts open running programs, and what they do beyond that is up to the script', () => {
    expect(r('Bash(npm run *)')).toEqual({ runPrograms: 'open', writeOutsideProject: 'limited', network: 'limited', readKeyFiles: 'limited' })
  })
  it('a network program with a wildcard opens the network and touches the rest in a limited way', () => {
    expect(r('Bash(curl *)')).toEqual({ runPrograms: 'limited', writeOutsideProject: 'limited', network: 'open', readKeyFiles: 'limited' })
    expect(r('Bash(git push *)').network).toBe('open')
  })
  it('a fixed network command still reaches the network, in a limited way, so a new one is never missed', () => {
    expect(r('Bash(curl https://example.com/health)').network).toBe('limited')
    expect(r('Bash(git push origin main)').network).toBe('limited')
    expect(r('Bash(git push origin main)').runPrograms).toBe('none')
  })
  it('a file reader with a wildcard opens reading and nothing else', () => {
    expect(r('Bash(cat *)')).toEqual({ runPrograms: 'none', writeOutsideProject: 'none', network: 'none', readKeyFiles: 'open' })
    expect(r('Bash(cat notes.txt)').readKeyFiles).toBe('limited')
  })
  it('one script is limited on every axis; a command that only looks touches none', () => {
    expect(r('Bash(./scripts/build.sh)')).toEqual(all('limited'))
    expect(r('Bash(git status)')).toEqual(all('none'))
    expect(r('Bash(ls *)')).toEqual(all('none'))
  })
  it('fixed words of a program the check does not know are limited on every axis', () => {
    for (const rule of ['Bash(ssh host)', 'Bash(make build)', 'Bash(python3 -m pytest)', 'Bash(npm install)', 'Bash(docker run img)']) expect(r(rule), rule).toEqual(all('limited'))
  })
  it('a wildcard the check does not know is limited on every axis', () => {
    expect(r('Bash(mytool *)')).toEqual(all('limited'))
  })
  it('other tools: a bare web or write tool opens its axis; a narrowed one is limited; a tool server is limited on three', () => {
    expect(r('WebFetch').network).toBe('open')
    expect(r('WebFetch(domain:example.com)').network).toBe('limited')
    expect(r('Edit(//etc/**)').writeOutsideProject).toBe('limited')
    expect(r('Write').writeOutsideProject).toBe('open')
    expect(r('Edit(src/**)').writeOutsideProject).toBe('none')
    expect(r('mcp__docs__search')).toEqual({ runPrograms: 'none', writeOutsideProject: 'limited', network: 'limited', readKeyFiles: 'limited' })
  })
  it('text that is not a rule reaches nothing it can name', () => {
    expect(r('nonsense (')).toEqual(all('none'))
  })
})
